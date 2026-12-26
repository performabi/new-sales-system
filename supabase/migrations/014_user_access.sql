-- 014: one table that shows who belongs to which company.
-- The database fills it from the staff lists and the platform team, and keeps it up to date.
-- Forgot Password sends an email only to someone who has a row here with can_sign_in = true.
-- Do not edit the rows by hand: change the user in the app instead.
-- Run after 013. Safe to run twice. If 013 is ever run again, run this again after it.
BEGIN;

CREATE TABLE IF NOT EXISTS public.user_access (
  user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id   UUID REFERENCES public.tenants(tenant_id) ON DELETE CASCADE,  -- empty for the Performa BI team
  email       TEXT NOT NULL,
  full_name   TEXT,
  company     TEXT NOT NULL,
  role        TEXT,
  can_sign_in BOOLEAN NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_access_one_per_company ON public.user_access (user_id, coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS user_access_email ON public.user_access (lower(email));
-- Only the server may read it. No policies means no browser can, signed in or not.
ALTER TABLE public.user_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_access FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.user_access TO service_role;

-- Rebuilds the rows for one person, or for everybody when p_user is empty
CREATE OR REPLACE FUNCTION public.sync_user_access(p_user UUID DEFAULT NULL) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE t RECORD;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('user_access'));  -- two changes at once must not collide
  DELETE FROM user_access WHERE p_user IS NULL OR user_id = p_user;
  INSERT INTO user_access (user_id, tenant_id, email, full_name, company, role, can_sign_in)
    SELECT a.id, NULL, a.email, s.full_name, 'Performa BI team', s.role, coalesce(s.is_active, false)
      FROM super_users s JOIN auth.users a ON a.id = s.super_user_id
     WHERE a.email IS NOT NULL AND (p_user IS NULL OR a.id = p_user);
  FOR t IN SELECT tenant_id, name, schema_name, is_active FROM tenants LOOP
    CONTINUE WHEN to_regclass(format('%I.users', t.schema_name)) IS NULL;
    EXECUTE format('INSERT INTO public.user_access (user_id, tenant_id, email, full_name, company, role, can_sign_in)
                    SELECT a.id, $1, a.email, x.full_name, $2, x.role, coalesce(x.is_active, false) AND $3
                      FROM %I.users x JOIN auth.users a ON a.id = x.user_id
                     WHERE a.email IS NOT NULL AND ($4::uuid IS NULL OR a.id = $4)', t.schema_name)
      USING t.tenant_id, t.name, coalesce(t.is_active, false), p_user;
  END LOOP;
END $fn$;

-- A person was added, changed or removed in a staff list or the platform team
CREATE OR REPLACE FUNCTION public.user_access_person_changed() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE k TEXT := TG_ARGV[0];
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM sync_user_access((to_jsonb(OLD) ->> k)::uuid); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM sync_user_access((to_jsonb(NEW) ->> k)::uuid); END IF;
  RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION public.user_access_watch(p_schema TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
BEGIN
  IF to_regclass(format('%I.users', p_schema)) IS NULL THEN RETURN; END IF;
  EXECUTE format('DROP TRIGGER IF EXISTS trg_user_access ON %I.users', p_schema);
  EXECUTE format('CREATE TRIGGER trg_user_access AFTER INSERT OR DELETE OR UPDATE OF user_id, full_name, role, is_active ON %I.users
                  FOR EACH ROW EXECUTE FUNCTION public.user_access_person_changed(''user_id'')', p_schema);
END $fn$;

-- A new company is watched from the start; a renamed or suspended one is refreshed
CREATE OR REPLACE FUNCTION public.user_access_company_changed() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN PERFORM user_access_watch(NEW.schema_name); END IF;
  PERFORM sync_user_access(NULL);
  RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION public.user_access_email_changed() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$ BEGIN PERFORM sync_user_access(NEW.id); RETURN NULL; END $fn$;

DROP TRIGGER IF EXISTS trg_user_access ON public.super_users;
CREATE TRIGGER trg_user_access AFTER INSERT OR DELETE OR UPDATE OF super_user_id, full_name, role, is_active ON public.super_users
  FOR EACH ROW EXECUTE FUNCTION public.user_access_person_changed('super_user_id');
-- Named to run after the triggers from 012 and 013, once the company's tables exist
DROP TRIGGER IF EXISTS trg_tenant_created_014 ON public.tenants;
CREATE TRIGGER trg_tenant_created_014 AFTER INSERT OR UPDATE OF name, is_active, schema_name ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.user_access_company_changed();
DROP TRIGGER IF EXISTS trg_user_access_email ON auth.users;
CREATE TRIGGER trg_user_access_email AFTER UPDATE OF email ON auth.users
  FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION public.user_access_email_changed();

SELECT public.user_access_watch(schema_name) FROM public.tenants;
SELECT public.sync_user_access();

-- The check made before any password email
CREATE OR REPLACE FUNCTION public.find_login(p_email TEXT) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE v_id UUID; v_mail TEXT;
BEGIN
  SELECT id, email INTO v_id, v_mail FROM auth.users WHERE lower(email) = lower(trim(p_email)) LIMIT 1;
  IF v_id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('id', v_id, 'email', v_mail,
    'active', EXISTS (SELECT 1 FROM user_access WHERE user_id = v_id AND can_sign_in));
END $fn$;

DO $$
DECLARE f REGPROCEDURE;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('sync_user_access', 'user_access_person_changed', 'user_access_watch', 'user_access_company_changed', 'user_access_email_changed', 'find_login') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.find_login(TEXT) TO service_role;
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';
