-- =====================================================================
-- 012_security_sales_tills.sql
-- Run ONCE in the Supabase SQL editor (safe to run again).
--
--  1. Closes privilege escalation on public tables and functions
--  2. Brings EVERY tenant schema (existing and future) to the same shape
--  3. Tightens tenant RLS (no cross-company reads, PIN hashes hidden)
--  4. Atomic, repeat-safe sales and voids
--  5. Scheduled price changes applied by the server
--  6. Installed tills: pairing, sync and the device catalogue
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. PUBLIC SCHEMA HARDENING
-- ---------------------------------------------------------------------

-- "super_users_insert" let ANY signed-in user add themselves as super_admin.
-- All super user changes go through the server API, so clients get no writes.
DROP POLICY IF EXISTS "super_users_insert" ON public.super_users;
DROP POLICY IF EXISTS "super_users_update" ON public.super_users;
DROP POLICY IF EXISTS "super_users_delete" ON public.super_users;
REVOKE ALL ON public.super_users FROM anon, authenticated;
GRANT SELECT (super_user_id, email, full_name, role, is_active, created_at)
  ON public.super_users TO authenticated;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.plans, public.tenants, public.tenant_subscriptions
  FROM anon, authenticated;

-- Creating a company is a server-only operation.
REVOKE ALL ON FUNCTION public.provision_tenant(TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_tenant(TEXT, TEXT, UUID) TO service_role;

-- ---------------------------------------------------------------------
-- 2 + 3. ONE UPGRADE FUNCTION FOR EVERY TENANT SCHEMA
--    provision_tenant() never gained the columns from 007-011, so new
--    companies could not record a sale. A trigger on public.tenants now
--    runs this for every new company as well.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upgrade_tenant_schema(p_schema TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  t TEXT;
BEGIN
  IF p_schema !~ '^tenant_[0-9a-z_]+$' OR to_regnamespace(p_schema) IS NULL THEN
    RAISE EXCEPTION 'Not a tenant schema: %', p_schema;
  END IF;

  -- 007 / 009: goods in
  EXECUTE format('ALTER TABLE %I.purchase_orders ADD COLUMN IF NOT EXISTS received_by UUID', p_schema);
  EXECUTE format('ALTER TABLE %I.purchase_orders ADD COLUMN IF NOT EXISTS expected_delivery_date DATE', p_schema);
  EXECUTE format('ALTER TABLE %I.purchase_orders ADD COLUMN IF NOT EXISTS delivered_date DATE', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_%s_po_delivered ON %I.purchase_orders(store_id, delivered_date)',
    replace(p_schema, 'tenant_', ''), p_schema);

  -- 008 / 011: stock keyed by product, fractional kilograms
  EXECUTE format('ALTER TABLE %I.inventory ADD COLUMN IF NOT EXISTS plu_id UUID', p_schema);
  EXECUTE format('UPDATE %1$I.inventory i SET plu_id = p.plu_id FROM %1$I.plu p
                   WHERE i.plu_id IS NULL AND (i.name = p.plu_id::text OR i.name = p.name)
                     AND NOT EXISTS (SELECT 1 FROM %1$I.inventory x WHERE x.store_id = i.store_id AND x.plu_id = p.plu_id)
                     AND i.product_id = (SELECT min(y.product_id::text)::uuid FROM %1$I.inventory y
                                          WHERE y.store_id = i.store_id AND y.plu_id IS NULL
                                            AND (y.name = p.plu_id::text OR y.name = p.name))', p_schema);
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_plu_id_fkey'
                  AND connamespace = to_regnamespace(p_schema)) THEN
    EXECUTE format('ALTER TABLE %1$I.inventory ADD CONSTRAINT inventory_plu_id_fkey
                      FOREIGN KEY (plu_id) REFERENCES %1$I.plu(plu_id)', p_schema);
  END IF;
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS inventory_store_plu ON %I.inventory(store_id, plu_id) WHERE plu_id IS NOT NULL', p_schema);
  EXECUTE format('ALTER TABLE %I.inventory ALTER COLUMN stock_quantity TYPE NUMERIC(12,3)', p_schema);
  EXECUTE format('ALTER TABLE %I.purchase_order_items ALTER COLUMN quantity_ordered TYPE NUMERIC(12,3)', p_schema);
  EXECUTE format('ALTER TABLE %I.purchase_order_items ALTER COLUMN quantity_received TYPE NUMERIC(12,3)', p_schema);

  -- 006 / 010: sales
  EXECUTE format('ALTER TABLE %I.sales_transactions ALTER COLUMN staff_user_id DROP NOT NULL', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS cashback_percent NUMERIC(5,2)', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS cashback_earned NUMERIC(10,2) NOT NULL DEFAULT 0', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS cash_given NUMERIC(12,2)', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS change_due NUMERIC(12,2)', p_schema);

  -- 012: repeat-safe sales, VAT, tills
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS client_sale_id UUID', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS device_id UUID', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS synced_at TIMESTAMPTZ', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS review_reason TEXT', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS vat_total NUMERIC(12,2)', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ', p_schema);
  EXECUTE format('ALTER TABLE %I.sales_transactions ADD COLUMN IF NOT EXISTS voided_by UUID', p_schema);
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS sales_client_sale_id ON %I.sales_transactions(client_sale_id)', p_schema);
  EXECUTE format('ALTER TABLE %I.sale_items ADD COLUMN IF NOT EXISTS vat_class TEXT', p_schema);
  EXECUTE format('ALTER TABLE %I.sale_items ADD COLUMN IF NOT EXISTS vat_rate NUMERIC(5,2)', p_schema);
  EXECUTE format('ALTER TABLE %I.sale_items ADD COLUMN IF NOT EXISTS vat_amount NUMERIC(12,2)', p_schema);
  EXECUTE format('ALTER TABLE %I.sale_items ADD COLUMN IF NOT EXISTS stock_deducted NUMERIC(12,3)', p_schema);
  EXECUTE format('ALTER TABLE %I.staff_timesheets ADD COLUMN IF NOT EXISTS client_in_id UUID', p_schema);
  EXECUTE format('ALTER TABLE %I.staff_timesheets ADD COLUMN IF NOT EXISTS client_out_id UUID', p_schema);
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS timesheet_client_in ON %I.staff_timesheets(client_in_id)', p_schema);
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS timesheet_client_out ON %I.staff_timesheets(client_out_id)', p_schema);

  -- RLS: helpers only recognise ACTIVE users of THIS company
  EXECUTE format('CREATE OR REPLACE FUNCTION %1$I.get_user_role() RETURNS VARCHAR LANGUAGE sql STABLE SECURITY DEFINER
                    SET search_path = %1$I AS $b$ SELECT role FROM users WHERE user_id = auth.uid() AND is_active $b$', p_schema);
  EXECUTE format('CREATE OR REPLACE FUNCTION %1$I.get_user_store_id() RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER
                    SET search_path = %1$I AS $b$ SELECT assigned_store_id FROM users WHERE user_id = auth.uid() AND is_active $b$', p_schema);

  FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = to_regnamespace(p_schema) AND c.relkind = 'r' LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', p_schema, t);
  END LOOP;

  -- These three were readable by any signed-in user of ANY company.
  FOREACH t IN ARRAY ARRAY['plu', 'plu_categories', 'item_sizing'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', t || '_user_read', p_schema, t);
    EXECUTE format('CREATE POLICY %I ON %I.%I FOR SELECT TO authenticated USING (%I.get_user_role() IS NOT NULL)',
      t || '_user_read', p_schema, t, p_schema);
  END LOOP;

  -- Policies that looked a user up without checking the account is still active
  FOREACH t IN ARRAY ARRAY['sales_transactions:sales', 'sale_items:sale_items', 'staff_timesheets:timesheets', 'store_checklists:checklists'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', split_part(t, ':', 2) || '_admin_full_access', p_schema, split_part(t, ':', 1));
    EXECUTE format('CREATE POLICY %1$I ON %2$I.%3$I FOR ALL TO authenticated
                      USING (%2$I.get_user_role() IN (''super_user'', ''admin''))
                      WITH CHECK (%2$I.get_user_role() IN (''super_user'', ''admin''))',
      split_part(t, ':', 2) || '_admin_full_access', p_schema, split_part(t, ':', 1));
  END LOOP;

  -- Signed-out visitors get nothing. PIN hashes are never sent to a browser.
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM anon', p_schema);
  EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM anon', p_schema);
  EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM PUBLIC, anon', p_schema);
  EXECUTE format('REVOKE USAGE ON SCHEMA %I FROM anon', p_schema);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO authenticated, service_role', p_schema);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO service_role', p_schema);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO authenticated', p_schema);
  EXECUTE format('REVOKE ALL ON %I.users FROM authenticated', p_schema);
  EXECUTE format('GRANT SELECT (user_id, username, email, full_name, role, is_active, requires_password_change,
                    assigned_store_id, created_at, created_by) ON %I.users TO authenticated', p_schema);
  -- Money and audit rows are written by the server only
  EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON %1$I.sales_transactions, %1$I.sale_items, %1$I.logbook FROM authenticated', p_schema);
  EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA %I TO authenticated, service_role', p_schema);
END;
$fn$;
REVOKE ALL ON FUNCTION public.upgrade_tenant_schema(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.on_tenant_created() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$ BEGIN PERFORM public.upgrade_tenant_schema(NEW.schema_name); RETURN NEW; END; $fn$;
REVOKE ALL ON FUNCTION public.on_tenant_created() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_tenant_created ON public.tenants;
CREATE TRIGGER trg_tenant_created AFTER INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.on_tenant_created();

DO $$
DECLARE s TEXT;
BEGIN
  FOR s IN SELECT schema_name FROM public.tenants LOOP
    IF to_regnamespace(s) IS NULL THEN RAISE NOTICE 'skipped %, its schema no longer exists', s; CONTINUE; END IF;
    PERFORM public.upgrade_tenant_schema(s);
    RAISE NOTICE 'upgraded %', s;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 6a. TILLS AND DEVICE CATALOGUE (server access only)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_devices (
  device_id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(tenant_id) ON DELETE CASCADE,
  schema_name   TEXT NOT NULL,
  store_id      UUID NOT NULL,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  app_version   TEXT,
  pending_count INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ,
  last_sync_at  TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_pos_devices_schema ON public.pos_devices(schema_name);

CREATE TABLE IF NOT EXISTS public.pos_pair_codes (
  code_hash   TEXT PRIMARY KEY,
  tenant_id   UUID NOT NULL REFERENCES public.tenants(tenant_id) ON DELETE CASCADE,
  schema_name TEXT NOT NULL,
  store_id    UUID NOT NULL,
  name        TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.device_profiles (
  profile_id  TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('scale', 'printer', 'drawer', 'scanner')),
  name        TEXT NOT NULL,
  config      JSONB NOT NULL DEFAULT '{}',
  is_active   BOOLEAN NOT NULL DEFAULT true,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.device_profiles (profile_id, kind, name, config) VALUES
  ('digi-ds782', 'scale', 'DIGI DS-781 / DS-782',
    '{"protocol":"digi","baud":9600,"dataBits":8,"parity":"none","stopBits":1,"poll":"auto"}'),
  ('scale-ascii', 'scale', 'Generic scale that sends weight with a unit (kg, g)',
    '{"protocol":"ascii","baud":9600,"dataBits":8,"parity":"none","stopBits":1,"poll":"none"}'),
  ('partner-rp630', 'printer', 'Partner RP-630', '{"language":"escpos","columns":48,"baud":115200}'),
  ('printer-escpos-80', 'printer', 'Generic ESC/POS printer, 80 mm', '{"language":"escpos","columns":48,"baud":9600}'),
  ('printer-escpos-58', 'printer', 'Generic ESC/POS printer, 58 mm', '{"language":"escpos","columns":32,"baud":9600}'),
  ('drawer-via-printer', 'drawer', 'Cash drawer plugged into the printer', '{"pin":0}'),
  ('drawer-via-printer-pin5', 'drawer', 'Cash drawer plugged into the printer (second connector)', '{"pin":1}'),
  ('scanner-keyboard', 'scanner', 'USB scanner that types like a keyboard (Honeywell and most others)', '{}')
ON CONFLICT (profile_id) DO NOTHING;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['pos_devices', 'pos_pair_codes', 'device_profiles'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 4. SALES: all or nothing, and safe to send twice
--    strict = true  : live sale, wrong prices are refused
--    strict = false : money already taken on an offline till, so the sale
--                     is always kept and anything odd goes in review_reason
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sale_json(p_schema TEXT, p_tx UUID) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE r JSONB;
BEGIN
  EXECUTE format('SELECT to_jsonb(t) || jsonb_build_object(''sale_items'',
      (SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.plu_name), ''[]'') FROM %1$I.sale_items i WHERE i.transaction_id = t.transaction_id))
    FROM %1$I.sales_transactions t WHERE t.transaction_id = $1', p_schema) INTO r USING p_tx;
  RETURN r;
END $fn$;

CREATE OR REPLACE FUNCTION public.record_sale(p_schema TEXT, p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  v_client   UUID := (p->>'client_sale_id')::uuid;
  v_strict   BOOLEAN := coalesce((p->>'strict')::boolean, true);
  v_store    UUID := (p->>'store_id')::uuid;
  v_staff    UUID := (p->>'staff_user_id')::uuid;
  v_card     UUID := nullif(p->>'loyalty_card_id', '')::uuid;
  v_method   TEXT := coalesce(p->>'payment_method', 'cash');
  v_sold     TIMESTAMPTZ := coalesce((p->>'sold_at')::timestamptz, now());
  v_cash     NUMERIC := round((p->>'cash_given')::numeric, 2);
  v_disc     NUMERIC := round(coalesce((p->>'discount_amount')::numeric, 0), 2);
  v_review   TEXT[] := '{}';
  v_storeno  TEXT;
  v_sub      NUMERIC := 0;
  v_total    NUMERIC;
  v_vat      NUMERIC := 0;
  v_left     NUMERIC;
  v_percent  NUMERIC;
  v_earned   NUMERIC := 0;
  v_balance  NUMERIC;
  v_tx       UUID;
  v_n        INT;
  v_idx      INT := 0;
  v_plu      JSONB;
  v_expected NUMERIC;
  v_qty      NUMERIC;
  v_price    NUMERIC;
  v_line     NUMERIC;
  v_share    NUMERIC;
  v_rate     NUMERIC;
  v_lvat     NUMERIC;
  v_before   NUMERIC;
  v_id       UUID;
  v_old      RECORD;
  it         JSONB;
BEGIN
  IF v_client IS NULL THEN RAISE EXCEPTION 'client_sale_id required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  PERFORM set_config('search_path', quote_ident(p_schema) || ', pg_temp', true);
  PERFORM pg_advisory_xact_lock(hashtextextended(v_client::text, 0));

  -- Already recorded? Return it unchanged.
  SELECT transaction_id, total_amount INTO v_old FROM sales_transactions WHERE client_sale_id = v_client;
  IF FOUND THEN
    RETURN jsonb_build_object('duplicate', true, 'transaction', public.sale_json(p_schema, v_old.transaction_id));
  END IF;

  IF jsonb_typeof(p->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'items') = 0 THEN RAISE EXCEPTION 'A sale needs at least one item'; END IF;
  IF v_method NOT IN ('cash', 'card', 'bank_transfer', 'contactless', 'transfer') THEN RAISE EXCEPTION 'Unknown payment method'; END IF;
  SELECT store_number INTO v_storeno FROM stores WHERE store_id = v_store;
  IF NOT FOUND THEN RAISE EXCEPTION 'Store not found in this company'; END IF;
  IF v_sold > now() + interval '5 minutes' THEN
    v_review := v_review || 'till clock was ahead'::text; v_sold := now();
  END IF;
  IF v_staff IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users WHERE user_id = v_staff) THEN
    IF v_strict THEN RAISE EXCEPTION 'Invalid staff member'; END IF;
    v_review := v_review || 'staff member no longer exists'::text; v_staff := NULL;
  END IF;

  FOR it IN SELECT value FROM jsonb_array_elements(p->'items') LOOP
    v_qty := round((it->>'quantity')::numeric, 3); v_price := round((it->>'unit_price')::numeric, 2);
    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > 100000 OR v_price IS NULL OR v_price < 0 THEN RAISE EXCEPTION 'Invalid quantity or price'; END IF;
    v_sub := v_sub + round(v_qty * v_price, 2);
  END LOOP;

  IF v_disc < 0 OR v_disc > v_sub THEN RAISE EXCEPTION 'Invalid discount'; END IF;
  IF v_disc > 0 AND v_card IS NULL THEN RAISE EXCEPTION 'Discount requires a loyalty card'; END IF;
  IF v_card IS NOT NULL THEN
    SELECT cashback_balance INTO v_balance FROM loyalty_cards WHERE card_id = v_card AND is_active FOR UPDATE;
    IF NOT FOUND THEN
      IF v_strict THEN RAISE EXCEPTION 'Loyalty card not found'; END IF;
      v_review := v_review || 'loyalty card not found'::text; v_card := NULL;
    ELSIF v_disc > v_balance THEN
      IF v_strict THEN RAISE EXCEPTION 'Cashback balance is only %', v_balance; END IF;
      v_review := v_review || 'cashback used was more than the balance'::text;
    END IF;
  END IF;

  v_total := v_sub - v_disc;
  IF p ? 'total_amount' AND round((p->>'total_amount')::numeric, 2) <> v_total THEN
    IF v_strict THEN RAISE EXCEPTION 'total_amount does not match computed total'; END IF;
    v_review := v_review || format('till total was %s', p->>'total_amount');
  END IF;
  IF v_method = 'cash' THEN
    IF v_cash IS NULL THEN RAISE EXCEPTION 'cash_given is required for cash payments'; END IF;
    IF v_cash < v_total THEN RAISE EXCEPTION 'cash_given must be at least the total due'; END IF;
  ELSE v_cash := NULL; END IF;

  SELECT coalesce((value->>'percent')::numeric, 0) INTO v_percent FROM system_settings WHERE key = 'loyalty_cashback_percent';
  v_percent := coalesce(v_percent, 0);
  IF v_card IS NOT NULL THEN v_earned := round(v_total * v_percent / 100, 2); END IF;

  INSERT INTO sales_transactions (store_id, staff_user_id, total_amount, discount_amount, payment_method, payment_note,
      loyalty_card_id, cashback_percent, cashback_earned, cash_given, change_due, status, client_sale_id, device_id, created_at, synced_at)
    VALUES (v_store, v_staff, v_total, v_disc, v_method, nullif(p->>'payment_note', ''), v_card, v_percent, v_earned,
      v_cash, v_cash - v_total, 'completed', v_client, (p->>'device_id')::uuid, v_sold, now())
    RETURNING transaction_id INTO v_tx;

  -- Lines are processed in product order so two tills never deadlock on stock
  v_n := jsonb_array_length(p->'items'); v_left := v_disc;
  FOR it IN SELECT value FROM jsonb_array_elements(p->'items') ORDER BY value->>'plu_id' LOOP
    v_idx := v_idx + 1;
    v_qty := round((it->>'quantity')::numeric, 3); v_price := round((it->>'unit_price')::numeric, 2);
    v_line := round(v_qty * v_price, 2);
    v_id := (it->>'plu_id')::uuid;
    SELECT to_jsonb(x) INTO v_plu FROM plu x WHERE plu_id = v_id;
    IF NOT FOUND THEN
      IF v_strict THEN RAISE EXCEPTION 'Unknown PLU: %', it->>'plu_name'; END IF;
      v_review := v_review || format('product no longer exists: %s', it->>'plu_name'); v_id := NULL; v_plu := NULL;
    ELSE
      v_expected := CASE WHEN coalesce((v_plu->>('store_' || coalesce(v_storeno, '')))::numeric, 0) > 0
                         THEN (v_plu->>('store_' || v_storeno))::numeric ELSE coalesce((v_plu->>'headoffice_price')::numeric, 0) END;
      IF round(v_expected, 2) <> v_price THEN
        IF v_strict THEN RAISE EXCEPTION 'Price mismatch for %: expected %', it->>'plu_name', v_expected; END IF;
        v_review := v_review || format('%s sold at %s, current price %s', it->>'plu_name', v_price, v_expected);
      END IF;
    END IF;

    -- Prices include VAT. A discount is spread across the lines.
    v_share := CASE WHEN v_idx = v_n THEN v_left WHEN v_sub = 0 THEN 0 ELSE least(v_left, round(v_disc * v_line / v_sub, 2)) END;
    v_left := v_left - v_share;
    v_rate := CASE v_plu->>'vat_class' WHEN 'standard' THEN 20 ELSE 0 END;
    v_lvat := round((v_line - v_share) * v_rate / (100 + v_rate), 2);
    v_vat := v_vat + v_lvat;

    v_before := NULL;
    IF v_id IS NOT NULL THEN
      SELECT stock_quantity INTO v_before FROM inventory WHERE store_id = v_store AND plu_id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        INSERT INTO inventory (store_id, plu_id, name, stock_quantity, price)
          VALUES (v_store, v_id, v_plu->>'name', 0, coalesce((v_plu->>'headoffice_price')::numeric, 0))
          ON CONFLICT DO NOTHING;
        SELECT stock_quantity INTO v_before FROM inventory WHERE store_id = v_store AND plu_id = v_id FOR UPDATE;
      END IF;
      UPDATE inventory SET stock_quantity = greatest(0, coalesce(v_before, 0) - v_qty) WHERE store_id = v_store AND plu_id = v_id;
    END IF;

    INSERT INTO sale_items (transaction_id, plu_id, plu_name, quantity, unit_price, total_price, vat_class, vat_rate, vat_amount, stock_deducted)
      VALUES (v_tx, v_id, coalesce(it->>'plu_name', v_plu->>'name', 'Item'), v_qty, v_price, v_line,
              v_plu->>'vat_class', v_rate, v_lvat, least(greatest(coalesce(v_before, 0), 0), v_qty));
  END LOOP;

  IF v_card IS NOT NULL THEN
    UPDATE loyalty_cards SET cashback_balance = greatest(0, cashback_balance - v_disc) + v_earned WHERE card_id = v_card;
  END IF;
  UPDATE sales_transactions SET vat_total = v_vat, review_reason = nullif(array_to_string(v_review, '; '), '') WHERE transaction_id = v_tx;

  RETURN jsonb_build_object('duplicate', false, 'transaction', public.sale_json(p_schema, v_tx));
END $fn$;

CREATE OR REPLACE FUNCTION public.void_sale(p_schema TEXT, p_tx UUID, p_by UUID, p_by_name TEXT, p_store UUID DEFAULT NULL) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE tx RECORD; li RECORD;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  PERFORM set_config('search_path', quote_ident(p_schema) || ', pg_temp', true);
  SELECT * INTO tx FROM sales_transactions WHERE transaction_id = p_tx AND (p_store IS NULL OR store_id = p_store) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF tx.status = 'void' THEN RAISE EXCEPTION 'Already voided'; END IF;
  FOR li IN SELECT * FROM sale_items WHERE transaction_id = p_tx AND plu_id IS NOT NULL ORDER BY plu_id LOOP
    UPDATE inventory SET stock_quantity = stock_quantity + coalesce(li.stock_deducted, li.quantity)
      WHERE store_id = tx.store_id AND plu_id = li.plu_id;
  END LOOP;
  IF tx.loyalty_card_id IS NOT NULL THEN
    UPDATE loyalty_cards SET cashback_balance = greatest(0, cashback_balance + tx.discount_amount - coalesce(tx.cashback_earned, 0))
      WHERE card_id = tx.loyalty_card_id;
  END IF;
  UPDATE sales_transactions SET status = 'void', voided_at = now(), voided_by = p_by WHERE transaction_id = p_tx;
  INSERT INTO logbook (entity, entity_label, field, old_value, new_value, username, action)
    VALUES ('Sale', upper(left(p_tx::text, 8)), 'status', 'completed', format('void (%s)', tx.total_amount), coalesce(p_by_name, 'system'), 'edit');
  RETURN jsonb_build_object('success', true);
END $fn$;

-- ---------------------------------------------------------------------
-- 5. SCHEDULED PRICE CHANGES
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_due_plu_changes(p_schema TEXT) RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE c RECORD; k TEXT; v_old JSONB; n INT := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  PERFORM set_config('search_path', quote_ident(p_schema) || ', pg_temp', true);
  FOR c IN SELECT * FROM plu_scheduled_changes WHERE applied_at IS NULL AND scheduled_at <= now()
           ORDER BY scheduled_at FOR UPDATE SKIP LOCKED LOOP
    SELECT to_jsonb(x) INTO v_old FROM plu x WHERE plu_id = c.plu_id;
    FOR k IN SELECT jsonb_object_keys(c.payload) LOOP
      IF k = 'headoffice_price' OR k ~ '^store_00[1-9]$' THEN
        EXECUTE format('UPDATE plu SET %I = ($1->>%L)::numeric WHERE plu_id = $2', k, k) USING c.payload, c.plu_id;
      ELSIF k IN ('name', 'vat_class') THEN
        EXECUTE format('UPDATE plu SET %I = $1->>%L WHERE plu_id = $2', k, k) USING c.payload, c.plu_id;
      ELSE CONTINUE; END IF;
      INSERT INTO logbook (entity, entity_label, field, old_value, new_value, username, action)
        VALUES ('PLU', format('%s, %s', v_old->>'plu_number', v_old->>'name'), k, coalesce(v_old->>k, ''), coalesce(c.payload->>k, ''),
                coalesce(c.created_by, 'scheduled'), 'edit');
    END LOOP;
    UPDATE plu_scheduled_changes SET applied = true, applied_at = now() WHERE id = c.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $fn$;

REVOKE ALL ON FUNCTION public.sale_json(TEXT, UUID), public.record_sale(TEXT, JSONB),
  public.void_sale(TEXT, UUID, UUID, TEXT, UUID), public.apply_due_plu_changes(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sale_json(TEXT, UUID), public.record_sale(TEXT, JSONB),
  public.void_sale(TEXT, UUID, UUID, TEXT, UUID), public.apply_due_plu_changes(TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
