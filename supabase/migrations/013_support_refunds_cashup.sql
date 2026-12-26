-- =====================================================================
-- 013_support_refunds_cashup.sql
-- Run ONCE in the Supabase SQL editor, after 012 (safe to run again).
-- If 012 is ever run again, run this file again straight after it.
--
--  1. Platform: support access, admin history, error log, plan trials
--  2. Every company: refunds, cash-up, batches, allergens, 30 store prices
--  3. Sales functions: label prices, refunds, end-of-day cash-up
--  4. New companies become reachable without a dashboard step
--  5. Demo data for companies marked as a demo
--  6. Sign-in and forgotten passwords: only people who are registered and active
--  7. Goods in as one step, and fast sales totals
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. PLATFORM (server access only)
-- ---------------------------------------------------------------------
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS legal_name TEXT;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS contact_email TEXT;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.plans ADD COLUMN IF NOT EXISTS trial_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE public.pos_devices ADD COLUMN IF NOT EXISTS problem_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.admin_audit (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id   UUID,
  actor_name TEXT NOT NULL,
  tenant_id  UUID REFERENCES public.tenants(tenant_id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  detail     TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON public.admin_audit(at DESC);

CREATE TABLE IF NOT EXISTS public.support_sessions (
  session_id    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  super_user_id UUID NOT NULL REFERENCES public.super_users(super_user_id) ON DELETE CASCADE,
  tenant_id     UUID NOT NULL REFERENCES public.tenants(tenant_id) ON DELETE CASCADE,
  schema_name   TEXT NOT NULL,
  reason        TEXT NOT NULL,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  ended_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_support_sessions ON public.support_sessions(super_user_id, schema_name, expires_at);

CREATE TABLE IF NOT EXISTS public.server_errors (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  day         DATE NOT NULL DEFAULT current_date,
  schema_name TEXT NOT NULL DEFAULT '',
  route       TEXT NOT NULL,
  message     TEXT NOT NULL,
  times       INTEGER NOT NULL DEFAULT 1,
  last_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (day, schema_name, route, message)
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['admin_audit', 'support_sessions', 'server_errors', 'platform_settings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
  END LOOP;
END $$;
REVOKE ALL ON public.super_users FROM authenticated;
REVOKE SELECT (super_user_id, email, full_name, role, is_active, created_at) ON public.super_users FROM authenticated;
-- The history can be added to, never rewritten
REVOKE UPDATE, DELETE ON public.admin_audit FROM service_role;

-- Returns true the first time today that this error is seen
CREATE OR REPLACE FUNCTION public.log_server_error(p_schema TEXT, p_route TEXT, p_message TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE n INT;
BEGIN
  DELETE FROM server_errors WHERE day < current_date - 60;
  INSERT INTO server_errors (schema_name, route, message) VALUES (coalesce(p_schema, ''), left(p_route, 120), left(p_message, 500))
    ON CONFLICT (day, schema_name, route, message) DO UPDATE SET times = server_errors.times + 1, last_at = now()
    RETURNING times INTO n;
  RETURN n = 1;
END $fn$;

-- ---------------------------------------------------------------------
-- 2. EVERY COMPANY (existing and future)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upgrade_tenant_schema_013(p_schema TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE i INT; t TEXT;
BEGIN
  IF p_schema !~ '^tenant_[0-9a-z_]+$' OR to_regnamespace(p_schema) IS NULL THEN
    RAISE EXCEPTION 'Not a tenant schema: %', p_schema;
  END IF;

  -- Own prices for up to 30 stores, and the 14 allergens
  FOR i IN 10..30 LOOP
    EXECUTE format('ALTER TABLE %I.plu ADD COLUMN IF NOT EXISTS %I NUMERIC(12,2)', p_schema, 'store_' || lpad(i::text, 3, '0'));
  END LOOP;
  EXECUTE format('ALTER TABLE %I.plu ADD COLUMN IF NOT EXISTS allergens TEXT[] NOT NULL DEFAULT ''{}''', p_schema);

  -- End-of-day cash-up. One row each time a drawer is counted.
  EXECUTE format('CREATE TABLE IF NOT EXISTS %1$I.cash_ups (
      cash_up_id    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      store_id      UUID NOT NULL REFERENCES %1$I.stores(store_id) ON DELETE CASCADE,
      device_id     UUID,
      till_name     TEXT,
      opened_at     TIMESTAMPTZ NOT NULL,
      closed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      float_start   NUMERIC(12,2) NOT NULL DEFAULT 0,
      expected_cash NUMERIC(12,2) NOT NULL,
      counted_cash  NUMERIC(12,2) NOT NULL,
      difference    NUMERIC(12,2) NOT NULL,
      float_left    NUMERIC(12,2) NOT NULL DEFAULT 0,
      figures       JSONB NOT NULL,
      note          TEXT,
      closed_by     UUID,
      closed_by_name TEXT
    )', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS cash_ups_store_closed ON %I.cash_ups(store_id, closed_at DESC)', p_schema);
  EXECUTE format('CREATE TABLE IF NOT EXISTS %1$I.cash_movements (
      movement_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      store_id    UUID NOT NULL REFERENCES %1$I.stores(store_id) ON DELETE CASCADE,
      device_id   UUID,
      amount      NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
      reason      TEXT NOT NULL,
      by_user     UUID,
      by_name     TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      cash_up_id  UUID REFERENCES %1$I.cash_ups(cash_up_id) ON DELETE SET NULL
    )', p_schema);

  -- Refunds are their own rows with negative amounts, linked to the sale
  EXECUTE format('ALTER TABLE %1$I.sales_transactions ADD COLUMN IF NOT EXISTS refund_of UUID REFERENCES %1$I.sales_transactions(transaction_id) ON DELETE CASCADE', p_schema);
  EXECUTE format('ALTER TABLE %1$I.sales_transactions ADD COLUMN IF NOT EXISTS cash_up_id UUID REFERENCES %1$I.cash_ups(cash_up_id) ON DELETE SET NULL', p_schema);
  EXECUTE format('ALTER TABLE %1$I.sales_transactions ADD COLUMN IF NOT EXISTS void_cash_up_id UUID REFERENCES %1$I.cash_ups(cash_up_id) ON DELETE SET NULL', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS sales_refund_of ON %I.sales_transactions(refund_of) WHERE refund_of IS NOT NULL', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS sales_not_cashed_up ON %I.sales_transactions(store_id, created_at) WHERE cash_up_id IS NULL', p_schema);
  EXECUTE format('ALTER TABLE %1$I.sale_items ADD COLUMN IF NOT EXISTS refund_item_id UUID REFERENCES %1$I.sale_items(sale_item_id) ON DELETE CASCADE', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS sale_items_refund ON %I.sale_items(refund_item_id) WHERE refund_item_id IS NOT NULL', p_schema);
  EXECUTE format('ALTER TABLE %I.sale_items DROP CONSTRAINT IF EXISTS sale_items_quantity_check', p_schema);
  EXECUTE format('ALTER TABLE %I.sale_items ADD CONSTRAINT sale_items_quantity_check CHECK (quantity > 0 OR (quantity < 0 AND refund_item_id IS NOT NULL))', p_schema);

  -- Traceability: which batch came in, from whom, and when it must be used
  EXECUTE format('CREATE TABLE IF NOT EXISTS %1$I.batches (
      batch_id    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      store_id    UUID NOT NULL REFERENCES %1$I.stores(store_id) ON DELETE CASCADE,
      plu_id      UUID NOT NULL REFERENCES %1$I.plu(plu_id) ON DELETE CASCADE,
      supplier_id UUID REFERENCES %1$I.suppliers(supplier_id) ON DELETE SET NULL,
      po_id       UUID REFERENCES %1$I.purchase_orders(po_id) ON DELETE SET NULL,
      batch_code  TEXT NOT NULL,
      use_by      DATE,
      quantity    NUMERIC(12,3) NOT NULL CHECK (quantity > 0),
      received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      status      TEXT NOT NULL DEFAULT ''open'' CHECK (status IN (''open'', ''finished'', ''withdrawn'')),
      closed_at   TIMESTAMPTZ,
      note        TEXT,
      created_by  TEXT
    )', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS batches_open ON %I.batches(store_id, use_by) WHERE status = ''open''', p_schema);

  -- Speed: all-store date ranges, product and customer history, order lines
  EXECUTE format('CREATE INDEX IF NOT EXISTS sales_created_at ON %I.sales_transactions(created_at)', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS sales_card ON %I.sales_transactions(loyalty_card_id) WHERE loyalty_card_id IS NOT NULL', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS sale_items_plu ON %I.sale_items(plu_id)', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS po_items_po ON %I.purchase_order_items(po_id)', p_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS timesheets_clock_in ON %I.staff_timesheets(clock_in)', p_schema);

  -- Browsers never touch company tables. Every read and write goes through the
  -- server API, which checks who is asking. RLS stays on underneath as a second lock.
  FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = to_regnamespace(p_schema) AND c.relkind = 'r' LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', p_schema, t);
  END LOOP;
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM anon', p_schema);
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM authenticated', p_schema);
  -- A column-level grant survives the line above, so take that back as well
  EXECUTE format('REVOKE SELECT (user_id, username, email, full_name, role, is_active, requires_password_change, assigned_store_id, created_at, created_by) ON %I.users FROM authenticated', p_schema);
  EXECUTE format('REVOKE USAGE ON SCHEMA %I FROM authenticated', p_schema);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO service_role', p_schema);
END $fn$;

CREATE OR REPLACE FUNCTION public.on_tenant_created_013() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$ BEGIN PERFORM public.upgrade_tenant_schema_013(NEW.schema_name); RETURN NEW; END; $fn$;
-- Named to run after trg_tenant_created from 012
DROP TRIGGER IF EXISTS trg_tenant_created_013 ON public.tenants;
CREATE TRIGGER trg_tenant_created_013 AFTER INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.on_tenant_created_013();

DO $$
DECLARE s TEXT;
BEGIN
  FOR s IN SELECT schema_name FROM public.tenants LOOP
    IF to_regnamespace(s) IS NULL THEN RAISE NOTICE 'skipped %, its schema no longer exists', s; CONTINUE; END IF;
    PERFORM public.upgrade_tenant_schema_013(s);
    RAISE NOTICE 'upgraded %', s;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 3. SALES
-- ---------------------------------------------------------------------
-- A scale label carries its own price. It may differ from weight x price by
-- the rounding of one gram and one penny, and the customer pays the label.
CREATE OR REPLACE FUNCTION public.sale_line_total(p_qty NUMERIC, p_price NUMERIC, p_label NUMERIC) RETURNS NUMERIC
LANGUAGE plpgsql IMMUTABLE
AS $fn$
BEGIN
  IF p_label IS NULL THEN RETURN round(p_qty * p_price, 2); END IF;
  IF p_label < 0 OR abs(p_label - p_qty * p_price) > p_price * 0.001 + 0.01 THEN RAISE EXCEPTION 'The label price does not match the weight'; END IF;
  RETURN round(p_label, 2);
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
    v_sub := v_sub + public.sale_line_total(v_qty, v_price, (it->>'line_total')::numeric);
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
    v_line := public.sale_line_total(v_qty, v_price, (it->>'line_total')::numeric);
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
  IF tx.refund_of IS NOT NULL THEN RAISE EXCEPTION 'A refund cannot be voided'; END IF;
  IF EXISTS (SELECT 1 FROM sales_transactions r WHERE r.refund_of = p_tx) THEN RAISE EXCEPTION 'Part of this sale has been refunded, so it can no longer be voided'; END IF;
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
      IF k = 'headoffice_price' OR k ~ '^store_0[0-9]{2}$' THEN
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

-- p: transaction_id, client_sale_id, store_id, staff_user_id, device_id, by_name,
--    payment_method, reason, items: [{sale_item_id, quantity, restock}]
CREATE OR REPLACE FUNCTION public.refund_sale(p_schema TEXT, p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  v_client UUID := (p->>'client_sale_id')::uuid;
  v_store  UUID := (p->>'store_id')::uuid;
  v_method TEXT := coalesce(p->>'payment_method', 'cash');
  v_reason TEXT := nullif(trim(p->>'reason'), '');
  v_staff  UUID := (p->>'staff_user_id')::uuid;
  tx RECORD; li RECORD; it JSONB;
  v_old UUID; v_new UUID; v_id UUID;
  v_sub NUMERIC; v_run NUMERIC; v_share NUMERIC; v_net NUMERIC;
  v_qty NUMERIC; v_done NUMERIC; v_a NUMERIC; v_b NUMERIC;
  v_amount NUMERIC; v_disc NUMERIC; v_vat NUMERIC;
  v_tot NUMERIC := 0; v_tdisc NUMERIC := 0; v_tvat NUMERIC := 0; v_earned NUMERIC := 0;
  v_back NUMERIC; v_prev NUMERIC; v_n INT := 0;
BEGIN
  IF v_client IS NULL THEN RAISE EXCEPTION 'client_sale_id required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  PERFORM set_config('search_path', quote_ident(p_schema) || ', pg_temp', true);
  PERFORM pg_advisory_xact_lock(hashtextextended(v_client::text, 0));
  SELECT transaction_id INTO v_old FROM sales_transactions WHERE client_sale_id = v_client;
  IF FOUND THEN RETURN jsonb_build_object('duplicate', true, 'transaction', public.sale_json(p_schema, v_old)); END IF;

  IF v_method NOT IN ('cash', 'card', 'contactless', 'transfer', 'bank_transfer') THEN RAISE EXCEPTION 'Unknown payment method'; END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'Give a reason for the refund'; END IF;
  IF jsonb_typeof(p->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'items') = 0 THEN RAISE EXCEPTION 'Choose what to refund'; END IF;
  IF (SELECT count(*) <> count(DISTINCT value->>'sale_item_id') FROM jsonb_array_elements(p->'items')) THEN RAISE EXCEPTION 'An item is listed twice'; END IF;

  -- The lock makes two refunds of the same sale wait for each other
  SELECT * INTO tx FROM sales_transactions WHERE transaction_id = (p->>'transaction_id')::uuid AND (v_store IS NULL OR store_id = v_store) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found in this store'; END IF;
  IF tx.status = 'void' THEN RAISE EXCEPTION 'This sale was voided'; END IF;
  IF tx.refund_of IS NOT NULL THEN RAISE EXCEPTION 'This is already a refund'; END IF;
  IF v_staff IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users WHERE user_id = v_staff) THEN v_staff := NULL; END IF;

  INSERT INTO sales_transactions (store_id, staff_user_id, payment_method, payment_note, loyalty_card_id, cashback_percent, status,
      client_sale_id, device_id, created_at, synced_at, refund_of)
    VALUES (tx.store_id, v_staff, v_method, v_reason, tx.loyalty_card_id, tx.cashback_percent, 'completed',
      v_client, (p->>'device_id')::uuid, now(), now(), tx.transaction_id)
    RETURNING transaction_id INTO v_new;

  -- Money is worked out cumulatively, so refunding a sale bit by bit always
  -- adds up to exactly what was paid.
  SELECT coalesce(sum(total_price), 0) INTO v_sub FROM sale_items WHERE transaction_id = tx.transaction_id;
  v_run := 0;
  FOR li IN SELECT * FROM sale_items WHERE transaction_id = tx.transaction_id ORDER BY plu_id NULLS LAST, sale_item_id LOOP
    v_share := CASE WHEN v_sub = 0 THEN 0 ELSE round(tx.discount_amount * (v_run + li.total_price) / v_sub, 2) - round(tx.discount_amount * v_run / v_sub, 2) END;
    v_run := v_run + li.total_price;
    SELECT value INTO it FROM jsonb_array_elements(p->'items') WHERE (value->>'sale_item_id')::uuid = li.sale_item_id;
    IF NOT FOUND THEN CONTINUE; END IF;
    v_qty := round((it->>'quantity')::numeric, 3);
    SELECT coalesce(-sum(quantity), 0) INTO v_done FROM sale_items WHERE refund_item_id = li.sale_item_id;
    IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'Enter how much of % to refund', li.plu_name; END IF;
    IF v_done + v_qty > li.quantity THEN RAISE EXCEPTION 'Only % of % is left to refund', li.quantity - v_done, li.plu_name; END IF;
    v_a := v_done / li.quantity; v_b := (v_done + v_qty) / li.quantity;
    v_amount := round(li.total_price * v_b, 2) - round(li.total_price * v_a, 2);
    v_disc := round(v_share * v_b, 2) - round(v_share * v_a, 2);
    v_vat := round(coalesce(li.vat_amount, 0) * v_b, 2) - round(coalesce(li.vat_amount, 0) * v_a, 2);
    v_tot := v_tot + v_amount; v_tdisc := v_tdisc + v_disc; v_tvat := v_tvat + v_vat; v_n := v_n + 1;

    v_id := li.plu_id;
    IF v_id IS NOT NULL AND coalesce((it->>'restock')::boolean, false) THEN
      UPDATE inventory SET stock_quantity = stock_quantity + v_qty WHERE store_id = tx.store_id AND plu_id = v_id;
      v_prev := -v_qty;
    ELSE v_prev := 0; END IF;
    INSERT INTO sale_items (transaction_id, plu_id, plu_name, quantity, unit_price, total_price, vat_class, vat_rate, vat_amount, stock_deducted, refund_item_id)
      VALUES (v_new, v_id, li.plu_name, -v_qty, li.unit_price, -v_amount, li.vat_class, li.vat_rate, -v_vat, v_prev, li.sale_item_id);
  END LOOP;
  IF v_n <> jsonb_array_length(p->'items') THEN RAISE EXCEPTION 'An item is not part of this sale'; END IF;

  -- Cashback the customer spent comes back to the card; cashback earned on the goods is taken off
  v_back := v_tot - v_tdisc;
  IF tx.loyalty_card_id IS NOT NULL THEN
    SELECT coalesce(-sum(total_amount), 0) INTO v_prev FROM sales_transactions WHERE refund_of = tx.transaction_id AND transaction_id <> v_new;
    IF tx.total_amount > 0 THEN
      v_earned := round(coalesce(tx.cashback_earned, 0) * (v_prev + v_back) / tx.total_amount, 2) - round(coalesce(tx.cashback_earned, 0) * v_prev / tx.total_amount, 2);
    END IF;
    UPDATE loyalty_cards SET cashback_balance = greatest(0, cashback_balance + v_tdisc - v_earned) WHERE card_id = tx.loyalty_card_id;
  END IF;
  UPDATE sales_transactions SET total_amount = -v_back, discount_amount = -v_tdisc, vat_total = -v_tvat, cashback_earned = -v_earned WHERE transaction_id = v_new;
  INSERT INTO logbook (entity, entity_label, field, old_value, new_value, username, action)
    VALUES ('Sale', upper(left(coalesce(tx.client_sale_id, tx.transaction_id)::text, 8)), 'refund', tx.total_amount::text, format('%s refunded by %s: %s', v_back, v_method, v_reason), coalesce(p->>'by_name', 'system'), 'edit');
  RETURN jsonb_build_object('duplicate', false, 'transaction', public.sale_json(p_schema, v_new));
END $fn$;

-- What should be in this drawer? A till is a store plus a device (none = browser till).
-- A sale belongs to the first cash-up made after it reaches the server, so an
-- offline sale that arrives late is counted next time and never lost.
CREATE OR REPLACE FUNCTION public.cash_up_figures(p_schema TEXT, p_store UUID, p_device UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE v_first TIMESTAMPTZ; v_last RECORD; r JSONB; v_void NUMERIC; v_moves JSONB; v_movesum NUMERIC; v_float NUMERIC;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  PERFORM set_config('search_path', quote_ident(p_schema) || ', pg_temp', true);
  SELECT min(opened_at) INTO v_first FROM cash_ups WHERE store_id = p_store AND device_id IS NOT DISTINCT FROM p_device;
  v_first := coalesce(v_first, date_trunc('day', now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London');
  SELECT closed_at, float_left INTO v_last FROM cash_ups WHERE store_id = p_store AND device_id IS NOT DISTINCT FROM p_device ORDER BY closed_at DESC LIMIT 1;
  v_float := v_last.float_left;

  SELECT jsonb_build_object(
      'sales_count',  count(*) FILTER (WHERE status <> 'void' AND refund_of IS NULL),
      'refund_count', count(*) FILTER (WHERE refund_of IS NOT NULL),
      'void_count',   count(*) FILTER (WHERE status = 'void'),
      'refunds',      coalesce(sum(total_amount) FILTER (WHERE refund_of IS NOT NULL), 0),
      'net_sales',    coalesce(sum(total_amount) FILTER (WHERE status <> 'void'), 0),
      'vat',          coalesce(sum(vat_total) FILTER (WHERE status <> 'void'), 0),
      'cashback_used', coalesce(sum(discount_amount) FILTER (WHERE status <> 'void'), 0),
      'cash',         coalesce(sum(total_amount) FILTER (WHERE status <> 'void' AND payment_method = 'cash'), 0),
      'card',         coalesce(sum(total_amount) FILTER (WHERE status <> 'void' AND payment_method IN ('card', 'contactless')), 0),
      'transfer',     coalesce(sum(total_amount) FILTER (WHERE status <> 'void' AND payment_method IN ('transfer', 'bank_transfer')), 0))
    INTO r FROM sales_transactions
    WHERE store_id = p_store AND device_id IS NOT DISTINCT FROM p_device AND cash_up_id IS NULL AND created_at >= v_first;

  -- Sales from an earlier day that were voided since: their cash left the drawer now
  SELECT coalesce(sum(total_amount), 0) INTO v_void FROM sales_transactions
    WHERE store_id = p_store AND device_id IS NOT DISTINCT FROM p_device AND cash_up_id IS NOT NULL
      AND status = 'void' AND void_cash_up_id IS NULL AND payment_method = 'cash' AND voided_at >= v_first;

  SELECT coalesce(jsonb_agg(jsonb_build_object('amount', amount, 'reason', reason, 'by', by_name, 'at', created_at) ORDER BY created_at), '[]'), coalesce(sum(amount), 0)
    INTO v_moves, v_movesum FROM cash_movements WHERE store_id = p_store AND device_id IS NOT DISTINCT FROM p_device AND cash_up_id IS NULL;

  RETURN r || jsonb_build_object('since', coalesce(v_last.closed_at, v_first), 'first', v_first, 'first_time', v_last.closed_at IS NULL,
    'float_start', coalesce(v_float, 0), 'late_voids', v_void, 'movements', v_moves, 'movement_total', v_movesum,
    'expected_cash', coalesce(v_float, 0) + (r->>'cash')::numeric - v_void + v_movesum);
END $fn$;

CREATE OR REPLACE FUNCTION public.close_cash_up(p_schema TEXT, p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  v_store UUID := (p->>'store_id')::uuid; v_device UUID := (p->>'device_id')::uuid;
  v_counted NUMERIC := round((p->>'counted_cash')::numeric, 2); v_left NUMERIC := round(coalesce((p->>'float_left')::numeric, 0), 2);
  f JSONB; v_float NUMERIC; v_expected NUMERIC; v_row JSONB; v_id UUID;
BEGIN
  IF v_counted IS NULL OR v_counted < 0 THEN RAISE EXCEPTION 'Enter the cash counted'; END IF;
  IF v_left < 0 OR v_left > v_counted THEN RAISE EXCEPTION 'The float left cannot be more than the cash counted'; END IF;
  -- Sales wait for a moment, so none can slip between counting and closing
  EXECUTE format('LOCK TABLE %I.sales_transactions, %I.cash_movements IN SHARE ROW EXCLUSIVE MODE', p_schema, p_schema);
  f := public.cash_up_figures(p_schema, v_store, v_device);
  PERFORM set_config('search_path', quote_ident(p_schema) || ', pg_temp', true);
  v_float := CASE WHEN (f->>'first_time')::boolean THEN round(coalesce((p->>'float_start')::numeric, 0), 2) ELSE (f->>'float_start')::numeric END;
  v_expected := (f->>'expected_cash')::numeric + CASE WHEN (f->>'first_time')::boolean THEN v_float ELSE 0 END;
  IF p ? 'expected_cash' AND round((p->>'expected_cash')::numeric, 2) <> v_expected THEN
    RAISE EXCEPTION 'Sales have changed since you started counting. Check the figures and try again.';
  END IF;
  INSERT INTO cash_ups (store_id, device_id, till_name, opened_at, float_start, expected_cash, counted_cash, difference, float_left, figures, note, closed_by, closed_by_name)
    VALUES (v_store, v_device, nullif(p->>'till_name', ''), (f->>'since')::timestamptz, v_float, v_expected, v_counted, v_counted - v_expected, v_left,
      f || jsonb_build_object('float_start', v_float, 'expected_cash', v_expected, 'count', coalesce(p->'count', '{}')), nullif(trim(p->>'note'), ''), (p->>'closed_by')::uuid, p->>'closed_by_name')
    RETURNING cash_up_id INTO v_id;
  UPDATE sales_transactions SET void_cash_up_id = v_id WHERE store_id = v_store AND device_id IS NOT DISTINCT FROM v_device
    AND status = 'void' AND void_cash_up_id IS NULL AND (cash_up_id IS NULL OR voided_at >= (f->>'first')::timestamptz);
  UPDATE sales_transactions SET cash_up_id = v_id WHERE store_id = v_store AND device_id IS NOT DISTINCT FROM v_device
    AND cash_up_id IS NULL AND created_at >= (f->>'first')::timestamptz;
  UPDATE cash_movements SET cash_up_id = v_id WHERE store_id = v_store AND device_id IS NOT DISTINCT FROM v_device AND cash_up_id IS NULL;
  SELECT to_jsonb(c) INTO v_row FROM cash_ups c WHERE cash_up_id = v_id;
  RETURN v_row;
END $fn$;

-- ---------------------------------------------------------------------
-- 4. NEW COMPANIES
-- The data API only serves schemas on its list. Supabase documents this role
-- setting for changing the list with SQL. Once used, it replaces the
-- "Exposed schemas" box in the dashboard. To go back to the dashboard list:
--   ALTER ROLE authenticator RESET pgrst.db_schemas; NOTIFY pgrst, 'reload config';
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.expose_company_schemas() RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE v TEXT; v_now TEXT;
BEGIN
  -- Keep anything already on the list, then add public and every company
  SELECT substr(c, length('pgrst.db_schemas=') + 1) INTO v_now FROM pg_roles, unnest(rolconfig) c WHERE rolname = 'authenticator' AND c LIKE 'pgrst.db_schemas=%';
  SELECT string_agg(DISTINCT n, ', ') INTO v FROM (
    SELECT trim(x) AS n FROM unnest(string_to_array(coalesce(v_now, ''), ',')) x
    UNION SELECT 'public' UNION SELECT 'graphql_public'
    UNION SELECT schema_name FROM public.tenants) s
   WHERE to_regnamespace(n) IS NOT NULL;
  -- public stays first: it is the default for requests that name no schema
  v := 'public' || coalesce((SELECT string_agg(', ' || trim(x), '' ORDER BY trim(x)) FROM unnest(string_to_array(v, ',')) x WHERE trim(x) <> 'public'), '');
  EXECUTE format('ALTER ROLE authenticator SET pgrst.db_schemas = %L', v);
  NOTIFY pgrst, 'reload config';
  NOTIFY pgrst, 'reload schema';
  RETURN v;
END $fn$;

-- ---------------------------------------------------------------------
-- 5. DEMO DATA. Only for companies marked as a demo.
--    Replaces ALL sales, cash-ups, orders, batches and shifts of that company.
--    Products, stores, staff and loyalty cards are kept. p_days = 0 only clears.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.seed_demo(p_schema TEXT, p_days INT DEFAULT 30) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  st RECORD; d DATE; v_today DATE := (now() AT TIME ZONE 'Europe/London')::date; v_open TIMESTAMPTZ; v_until TIMESTAMPTZ;
  n INT; i INT; j INT; k INT; v_tx UUID; v_at TIMESTAMPTZ; v_card UUID; v_staff UUID; v_staffs UUID[]; v_cards UUID[]; v_plus UUID[];
  pr RECORD; v_qty NUMERIC; v_price NUMERIC; v_line NUMERIC; v_tot NUMERIC; v_vat NUMERIC; v_l NUMERIC; v_m TEXT; v_sup UUID; v_po UUID; v_cu UUID; v_cash NUMERIC; v_diff NUMERIC; v_sales INT := 0; v_max INT; v_num TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema AND is_demo) THEN RAISE EXCEPTION 'This company is not marked as a demo'; END IF;
  PERFORM set_config('search_path', quote_ident(p_schema) || ', pg_temp', true);
  PERFORM setseed(0.42);
  DELETE FROM sales_transactions WHERE true; DELETE FROM cash_movements WHERE true; DELETE FROM cash_ups WHERE true;
  DELETE FROM batches WHERE true; DELETE FROM purchase_orders WHERE true; DELETE FROM staff_timesheets WHERE true;
  IF p_days <= 0 THEN RETURN jsonb_build_object('sales', 0); END IF;

  IF NOT EXISTS (SELECT 1 FROM stores WHERE is_active) THEN
    SELECT lpad((coalesce(max(store_number::int), 0) + 1)::text, 3, '0') INTO v_num FROM stores WHERE store_number ~ '^[0-9]+$';
    INSERT INTO stores (name, address, postcode, vat_number, store_number) VALUES ('High Street', '12 High Street', 'LS1 4AB', 'GB000000000', v_num);
  END IF;
  INSERT INTO plu_categories (name) SELECT c FROM unnest(ARRAY['Beef', 'Lamb', 'Pork', 'Poultry', 'Sausages and Burgers', 'Pies and Deli']) c
    WHERE NOT EXISTS (SELECT 1 FROM plu_categories x WHERE lower(x.name) = lower(c));

  CREATE TEMP TABLE demo_goods (no INT, name TEXT, cat TEXT, price NUMERIC, kg BOOLEAN, vat TEXT, ean TEXT, allergens TEXT[], pop INT) ON COMMIT DROP;
  INSERT INTO demo_goods VALUES
    (1,'Ribeye Steak','Beef',28.99,true,'zero_rated',NULL,'{}',5),(2,'Sirloin Steak','Beef',25.50,true,'zero_rated',NULL,'{}',5),
    (3,'Fillet Steak','Beef',42.00,true,'zero_rated',NULL,'{}',2),(4,'Beef Mince 5% Fat','Beef',10.99,true,'zero_rated',NULL,'{}',10),
    (5,'Diced Braising Steak','Beef',12.49,true,'zero_rated',NULL,'{}',6),(6,'Topside Joint','Beef',14.99,true,'zero_rated',NULL,'{}',4),
    (7,'Lamb Chops','Lamb',18.75,true,'zero_rated',NULL,'{}',4),(8,'Leg of Lamb','Lamb',15.99,true,'zero_rated',NULL,'{}',3),
    (9,'Lamb Mince','Lamb',12.50,true,'zero_rated',NULL,'{}',3),(10,'Pork Belly Slices','Pork',8.49,true,'zero_rated',NULL,'{}',5),
    (11,'Pork Loin Chops','Pork',8.99,true,'zero_rated',NULL,'{}',5),(12,'Gammon Joint','Pork',9.25,true,'zero_rated',NULL,'{}',3),
    (13,'Back Bacon','Pork',11.50,true,'zero_rated',NULL,'{}',8),(14,'Chicken Breast Fillets','Poultry',9.99,true,'zero_rated',NULL,'{}',11),
    (15,'Whole Chicken','Poultry',5.25,true,'zero_rated',NULL,'{}',5),(16,'Chicken Thighs','Poultry',6.49,true,'zero_rated',NULL,'{}',5),
    (17,'Pork Sausages, pack of 6','Sausages and Burgers',4.50,false,'zero_rated','2900000000179','{gluten,sulphites}',9),
    (18,'Pork and Leek Sausages, pack of 6','Sausages and Burgers',4.95,false,'zero_rated','2900000000186','{gluten,sulphites}',5),
    (19,'Beef Burgers, pack of 4','Sausages and Burgers',5.50,false,'zero_rated','2900000000193','{gluten,sulphites}',6),
    (20,'Black Pudding','Sausages and Burgers',2.75,false,'zero_rated','2900000000209','{gluten}',3),
    (21,'Hot Steak Pie','Pies and Deli',4.20,false,'standard','2900000000216','{gluten,milk,egg}',7),
    (22,'Pork Pie','Pies and Deli',2.95,false,'zero_rated','2900000000223','{gluten,egg}',7),
    (23,'Scotch Egg','Pies and Deli',2.40,false,'zero_rated','2900000000230','{gluten,egg}',5),
    (24,'Beef Dripping','Pies and Deli',1.95,false,'zero_rated','2900000000247','{}',2);
  SELECT coalesce(max(plu_number::int), 0) INTO v_max FROM plu WHERE plu_number ~ '^[0-9]{1,8}$';
  INSERT INTO plu (plu_number, name, category_id, headoffice_price, uses_scale, vat_class, ean, allergens)
    SELECT lpad((v_max + row_number() OVER (ORDER BY g.no))::text, 3, '0'), g.name, (SELECT category_id FROM plu_categories c WHERE lower(c.name) = lower(g.cat) LIMIT 1), g.price, g.kg, g.vat, g.ean, g.allergens
      FROM demo_goods g WHERE NOT EXISTS (SELECT 1 FROM plu p WHERE lower(p.name) = lower(g.name));
  SELECT array_agg(p.plu_id ORDER BY g.no, r) INTO v_plus FROM demo_goods g JOIN plu p ON lower(p.name) = lower(g.name), generate_series(1, g.pop) r;

  INSERT INTO suppliers (name, contact_email, phone, payment_terms) SELECT 'Dales Farm Meats (demo)', 'orders@example.com', '01132 000000', 'Net 30'
    WHERE NOT EXISTS (SELECT 1 FROM suppliers WHERE name = 'Dales Farm Meats (demo)');
  SELECT supplier_id INTO v_sup FROM suppliers WHERE name = 'Dales Farm Meats (demo)' LIMIT 1;
  INSERT INTO supplier_products (supplier_id, plu_id, cost_price, is_preferred, lead_time_days)
    SELECT v_sup, p.plu_id, round(g.price * 0.64, 2), true, 3 FROM demo_goods g JOIN plu p ON lower(p.name) = lower(g.name)
    WHERE NOT EXISTS (SELECT 1 FROM supplier_products x WHERE x.supplier_id = v_sup AND x.plu_id = p.plu_id);
  INSERT INTO loyalty_cards (card_number, customer_name, phone, email, postcode, cashback_balance)
    SELECT 'LC-DEMO-' || lpad(x.i::text, 4, '0'), x.n, '07700 9000' || lpad(x.i::text, 2, '0'), 'demo' || x.i || '@example.com', 'LS1 4AB', round((3 + random() * 12)::numeric, 2)
      FROM unnest(ARRAY['Anna Demo', 'Ben Demo', 'Carla Demo', 'Dev Demo', 'Ella Demo', 'Frank Demo', 'Grace Demo', 'Harry Demo']) WITH ORDINALITY x(n, i)
    ON CONFLICT (card_number) DO NOTHING;
  SELECT array_agg(card_id) INTO v_cards FROM loyalty_cards WHERE card_number LIKE 'LC-DEMO-%';

  FOR st IN SELECT * FROM stores WHERE is_active ORDER BY store_number LIMIT 3 LOOP
    SELECT array_agg(user_id) INTO v_staffs FROM users WHERE is_active AND (assigned_store_id = st.store_id OR role <> 'user');
    FOR k IN 0..p_days LOOP
      d := v_today - (p_days - k);
      CONTINUE WHEN extract(isodow FROM d) = 7 AND d <> v_today; -- closed on Sundays, unless the demo is today
      v_open := (d + time '08:00') AT TIME ZONE 'Europe/London';
      v_until := least((d + time '17:30') AT TIME ZONE 'Europe/London', now());
      -- Showing it before opening time? Move today's sales to the last few hours.
      IF d = v_today AND v_until < v_open + interval '2 hours' THEN v_open := date_trunc('day', now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London'; v_until := now(); END IF;

      -- A delivery each Monday (and on the first day), enough for the week
      IF extract(isodow FROM d) = 1 OR k = 0 THEN
        INSERT INTO purchase_orders (po_number, supplier_id, store_id, status, created_at, received_at, delivered_date, expected_delivery_date)
          VALUES (format('DEMO-%s-%s', coalesce(st.store_number, left(st.store_id::text, 4)), to_char(d, 'YYMMDD')), v_sup, st.store_id, 'received', v_open - interval '2 days', v_open - interval '1 hour', d, d) RETURNING po_id INTO v_po;
        INSERT INTO purchase_order_items (po_id, plu_id, quantity_ordered, quantity_received, cost_price_at_order)
          SELECT v_po, p.plu_id, x.q, x.q, round(g.price * 0.64, 2) FROM demo_goods g JOIN plu p ON lower(p.name) = lower(g.name), LATERAL (SELECT (CASE WHEN g.kg THEN 6 ELSE 9 END * g.pop)::numeric AS q) x;
        UPDATE purchase_orders SET total_cost = (SELECT sum(quantity_ordered * cost_price_at_order) FROM purchase_order_items WHERE po_id = v_po) WHERE po_id = v_po;
        INSERT INTO batches (store_id, plu_id, supplier_id, po_id, batch_code, use_by, quantity, received_at, status, closed_at, created_by)
          SELECT st.store_id, p.plu_id, v_sup, v_po, format('DF%s-%s', to_char(d, 'YYMMDD'), lpad(g.no::text, 2, '0')), d + 5 + g.no % 6, 6 * g.pop, v_open - interval '1 hour',
                 CASE WHEN d < v_today - 6 THEN 'finished' ELSE 'open' END, CASE WHEN d < v_today - 6 THEN v_open + interval '6 days' END, 'Demo'
            FROM demo_goods g JOIN plu p ON lower(p.name) = lower(g.name) WHERE g.kg;
      END IF;

      n := (18 + random() * 10 + CASE extract(isodow FROM d) WHEN 5 THEN 12 WHEN 6 THEN 20 ELSE 0 END)::int;
      v_cash := 0;
      FOR i IN 1..n LOOP
        v_at := v_open + (v_until - v_open) * random();
        v_m := CASE WHEN random() < 0.3 THEN 'cash' WHEN random() < 0.75 THEN 'contactless' ELSE 'card' END;
        v_card := CASE WHEN random() < 0.35 THEN v_cards[1 + floor(random() * array_length(v_cards, 1))::int] END;
        v_staff := CASE WHEN v_staffs IS NOT NULL THEN v_staffs[1 + floor(random() * array_length(v_staffs, 1))::int] END;
        INSERT INTO sales_transactions (store_id, staff_user_id, payment_method, loyalty_card_id, client_sale_id, created_at, synced_at, status)
          VALUES (st.store_id, v_staff, v_m, v_card, gen_random_uuid(), v_at, v_at, 'completed') RETURNING transaction_id INTO v_tx;
        v_tot := 0; v_vat := 0;
        FOR pr IN SELECT p.* FROM plu p WHERE p.plu_id IN (SELECT v_plus[1 + floor(random() * array_length(v_plus, 1))::int] FROM generate_series(1, 1 + floor(random() * 3.4)::int)) LOOP
          v_qty := CASE WHEN pr.uses_scale THEN round((0.2 + random() * random() * 1.6)::numeric, 3) ELSE 1 + floor(random() * 1.5) END;
          v_price := coalesce(nullif((to_jsonb(pr)->>('store_' || coalesce(st.store_number, '')))::numeric, 0), pr.headoffice_price, 0);
          v_line := round(v_qty * v_price, 2); v_l := CASE WHEN pr.vat_class = 'standard' THEN round(v_line / 6, 2) ELSE 0 END;
          INSERT INTO sale_items (transaction_id, plu_id, plu_name, quantity, unit_price, total_price, vat_class, vat_rate, vat_amount, stock_deducted)
            VALUES (v_tx, pr.plu_id, pr.name, v_qty, v_price, v_line, pr.vat_class, CASE WHEN pr.vat_class = 'standard' THEN 20 ELSE 0 END, v_l, v_qty);
          v_tot := v_tot + v_line; v_vat := v_vat + v_l;
        END LOOP;
        UPDATE sales_transactions SET total_amount = v_tot, vat_total = v_vat, cashback_percent = 5,
            cashback_earned = CASE WHEN v_card IS NULL THEN 0 ELSE round(v_tot * 0.05, 2) END,
            cash_given = CASE WHEN v_m = 'cash' THEN ceil(v_tot / 5) * 5 END, change_due = CASE WHEN v_m = 'cash' THEN ceil(v_tot / 5) * 5 - v_tot END WHERE transaction_id = v_tx;
        IF v_m = 'cash' THEN v_cash := v_cash + v_tot; END IF;
        v_sales := v_sales + 1;
      END LOOP;

      -- Each past day was cashed up. Today is left open, ready to show.
      IF d < v_today THEN
        v_diff := CASE WHEN random() < 0.7 THEN 0 ELSE round((random() * 6 - 3.5)::numeric, 1) END;
        INSERT INTO cash_ups (store_id, opened_at, closed_at, float_start, expected_cash, counted_cash, difference, float_left, figures, closed_by_name)
          SELECT st.store_id, v_open, v_until + interval '15 minutes', 100, 100 + v_cash, 100 + v_cash + v_diff, v_diff, 100,
                 jsonb_build_object('sales_count', count(*), 'refund_count', 0, 'void_count', 0, 'refunds', 0, 'net_sales', sum(total_amount), 'vat', sum(vat_total), 'cashback_used', 0,
                   'cash', v_cash, 'card', sum(total_amount) - v_cash, 'transfer', 0, 'late_voids', 0, 'movements', '[]'::jsonb, 'movement_total', 0, 'float_start', 100, 'expected_cash', 100 + v_cash),
                 coalesce((SELECT full_name FROM users WHERE user_id = v_staff), 'Demo')
            FROM sales_transactions WHERE store_id = st.store_id AND cash_up_id IS NULL AND created_at >= v_open AND created_at <= v_until
          RETURNING cash_up_id INTO v_cu;
        UPDATE sales_transactions SET cash_up_id = v_cu WHERE store_id = st.store_id AND cash_up_id IS NULL AND created_at >= v_open AND created_at <= v_until;
        INSERT INTO staff_timesheets (store_id, user_id, clock_in, clock_out)
          SELECT st.store_id, user_id, v_open - random() * interval '20 minutes', v_until + random() * interval '20 minutes' FROM users WHERE is_active AND role = 'user' AND assigned_store_id = st.store_id LIMIT 4;
      END IF;
    END LOOP;
    INSERT INTO inventory (store_id, plu_id, name, stock_quantity, price)
      SELECT st.store_id, p.plu_id, p.name, 0, coalesce(p.headoffice_price, 0) FROM demo_goods g JOIN plu p ON lower(p.name) = lower(g.name) ON CONFLICT DO NOTHING;
    UPDATE inventory v SET stock_quantity = CASE WHEN random() < 0.12 THEN round((random() * 4)::numeric, CASE WHEN g.kg THEN 1 ELSE 0 END) ELSE round((8 + random() * 25)::numeric, CASE WHEN g.kg THEN 1 ELSE 0 END) END
      FROM demo_goods g JOIN plu p ON lower(p.name) = lower(g.name) WHERE v.store_id = st.store_id AND v.plu_id = p.plu_id;
  END LOOP;
  DROP TABLE demo_goods;
  RETURN jsonb_build_object('sales', v_sales);
END $fn$;

-- ---------------------------------------------------------------------
-- 6. WHO MAY SIGN IN
--    Decided from the company's own staff list and the platform team list.
--    Nothing here reads the login profile, because people can edit that.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_access(p_user UUID) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE t RECORD; u JSONB; v_list JSONB := '[]'; v_team JSONB;
BEGIN
  SELECT to_jsonb(s) - 'pin_hash' - 'created_by' INTO v_team FROM super_users s WHERE super_user_id = p_user AND is_active;
  FOR t IN SELECT tenant_id, name, slug, schema_name FROM tenants WHERE is_active ORDER BY name LOOP
    CONTINUE WHEN to_regnamespace(t.schema_name) IS NULL;
    EXECUTE format('SELECT to_jsonb(x) - ''pin_hash'' - ''created_by'' || jsonb_build_object(''assigned_store_name'', s.name)
                      FROM %1$I.users x LEFT JOIN %1$I.stores s ON s.store_id = x.assigned_store_id WHERE x.user_id = $1 AND x.is_active', t.schema_name) INTO u USING p_user;
    IF u IS NOT NULL THEN v_list := v_list || jsonb_build_object('schema_name', t.schema_name, 'name', t.name, 'slug', t.slug, 'profile', u); END IF;
  END LOOP;
  RETURN jsonb_build_object('team', v_team, 'companies', v_list);
END $fn$;

-- active = this email belongs to someone who can use the system today
CREATE OR REPLACE FUNCTION public.find_login(p_email TEXT) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE v_id UUID; v_mail TEXT; a JSONB;
BEGIN
  SELECT id, email INTO v_id, v_mail FROM auth.users WHERE lower(email) = lower(trim(p_email)) LIMIT 1;
  IF v_id IS NULL THEN RETURN NULL; END IF;
  a := my_access(v_id);
  RETURN jsonb_build_object('id', v_id, 'email', v_mail, 'active', jsonb_typeof(a->'team') = 'object' OR jsonb_array_length(a->'companies') > 0);
END $fn$;

-- Someone has chosen their own new password, so no company needs to ask again
CREATE OR REPLACE FUNCTION public.password_was_changed(p_user UUID) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE t RECORD;
BEGIN
  FOR t IN SELECT schema_name FROM tenants LOOP
    CONTINUE WHEN to_regnamespace(t.schema_name) IS NULL;
    EXECUTE format('UPDATE %I.users SET requires_password_change = false WHERE user_id = $1 AND requires_password_change', t.schema_name) USING p_user;
  END LOOP;
END $fn$;

-- ---------------------------------------------------------------------
-- 7. GOODS IN: all or nothing, and two people cannot receive the same goods
-- p: po_id, delivered_date, receiver_id, receiver_name, items: [{plu_id, qty_received, batch_code, use_by}]
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.receive_delivery(p_schema TEXT, p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE po RECORD; li RECORD; it JSONB; v_qty NUMERIC; v_n INT := 0; v_status TEXT; v_date DATE; v_code TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  PERFORM set_config('search_path', quote_ident(p_schema) || ', pg_temp', true);
  SELECT * INTO po FROM purchase_orders WHERE po_id = (p->>'po_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF po.status NOT IN ('ordered', 'partially_received') THEN RAISE EXCEPTION 'This order is not waiting for a delivery'; END IF;

  FOR it IN SELECT value FROM jsonb_array_elements(p->'items') ORDER BY value->>'plu_id' LOOP
    v_qty := round((it->>'qty_received')::numeric, 3);
    CONTINUE WHEN v_qty IS NULL OR v_qty <= 0;
    SELECT i.*, x.name INTO li FROM purchase_order_items i JOIN plu x USING (plu_id) WHERE i.po_id = po.po_id AND i.plu_id = (it->>'plu_id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'A product is not on this order'; END IF;
    IF v_qty > li.quantity_ordered - li.quantity_received THEN
      RAISE EXCEPTION 'Only % of % is still to come', li.quantity_ordered - li.quantity_received, li.name;
    END IF;
    UPDATE purchase_order_items SET quantity_received = quantity_received + v_qty WHERE po_item_id = li.po_item_id;
    UPDATE inventory SET stock_quantity = stock_quantity + v_qty WHERE store_id = po.store_id AND plu_id = li.plu_id;
    IF NOT FOUND THEN
      INSERT INTO inventory (store_id, plu_id, name, stock_quantity, price) VALUES (po.store_id, li.plu_id, li.name, v_qty, li.cost_price_at_order)
        ON CONFLICT (store_id, plu_id) WHERE plu_id IS NOT NULL DO UPDATE SET stock_quantity = inventory.stock_quantity + excluded.stock_quantity;
    END IF;
    v_code := nullif(left(trim(it->>'batch_code'), 80), '');
    IF v_code IS NOT NULL THEN
      INSERT INTO batches (store_id, plu_id, supplier_id, po_id, batch_code, use_by, quantity, created_by)
        VALUES (po.store_id, li.plu_id, po.supplier_id, po.po_id, v_code, nullif(it->>'use_by', '')::date, v_qty, p->>'receiver_name');
    END IF;
    v_n := v_n + 1;
  END LOOP;
  IF v_n = 0 THEN RAISE EXCEPTION 'Enter how much was received'; END IF;

  SELECT CASE WHEN bool_and(quantity_received >= quantity_ordered) THEN 'received' ELSE 'partially_received' END INTO v_status FROM purchase_order_items WHERE po_id = po.po_id;
  v_date := coalesce(nullif(p->>'delivered_date', '')::date, po.delivered_date, (now() AT TIME ZONE 'Europe/London')::date);
  UPDATE purchase_orders SET status = v_status, delivered_date = v_date, received_at = coalesce(received_at, now()),
      received_by = coalesce((SELECT user_id FROM users WHERE user_id = (p->>'receiver_id')::uuid), received_by) WHERE po_id = po.po_id;
  INSERT INTO logbook (entity, entity_label, field, old_value, new_value, username, action)
    VALUES ('Purchase Order', po.po_number, 'status', po.status, format('%s, %s products', replace(v_status, '_', ' '), v_n), coalesce(p->>'receiver_name', 'system'), 'receive');
  RETURN jsonb_build_object('status', v_status, 'delivered_date', v_date);
END $fn$;

-- ---------------------------------------------------------------------
-- 8. TOTALS worked out in the database, so a busy year loads as fast as a quiet day
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sales_totals(p_schema TEXT, p_store UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_method TEXT, p_tz TEXT) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE r JSONB;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  EXECUTE format($q$
    WITH s AS (SELECT total_amount, discount_amount, status, refund_of, review_reason, (created_at AT TIME ZONE $5)::date AS day,
                      CASE payment_method WHEN 'bank_transfer' THEN 'transfer' ELSE payment_method END AS method
                 FROM %I.sales_transactions
                WHERE ($1::uuid IS NULL OR store_id = $1) AND ($2::timestamptz IS NULL OR created_at >= $2) AND ($3::timestamptz IS NULL OR created_at <= $3)
                  AND ($4::text IS NULL OR payment_method = $4)),
         k AS (SELECT * FROM s WHERE status <> 'void')
    SELECT jsonb_build_object(
      'rows', (SELECT count(*) FROM s), 'void_count', (SELECT count(*) FROM s WHERE status = 'void'), 'review_count', (SELECT count(*) FROM k WHERE review_reason IS NOT NULL),
      'count', count(*) FILTER (WHERE refund_of IS NULL), 'refund_count', count(*) FILTER (WHERE refund_of IS NOT NULL),
      'total', coalesce(sum(total_amount), 0), 'refunds', coalesce(-sum(total_amount) FILTER (WHERE refund_of IS NOT NULL), 0), 'discounts', coalesce(sum(discount_amount), 0),
      'methods', (SELECT coalesce(jsonb_agg(m ORDER BY m->>'method'), '[]') FROM (SELECT jsonb_build_object('method', method, 'count', count(*) FILTER (WHERE refund_of IS NULL), 'revenue', sum(total_amount)) m FROM k GROUP BY method) x),
      'days', (SELECT coalesce(jsonb_agg(m ORDER BY m->>'date'), '[]') FROM (SELECT jsonb_build_object('date', day, 'revenue', sum(total_amount), 'transactions', count(*) FILTER (WHERE refund_of IS NULL), 'refunds', coalesce(-sum(total_amount) FILTER (WHERE refund_of IS NOT NULL), 0)) m FROM k GROUP BY day) x))
    FROM k $q$, p_schema) INTO r USING p_store, p_from, p_to, p_method, p_tz;
  RETURN r;
END $fn$;

CREATE OR REPLACE FUNCTION public.sales_by_product(p_schema TEXT, p_store UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE r JSONB;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  EXECUTE format($q$
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.revenue DESC, x.plu_name), '[]') FROM (
      SELECT coalesce(max(p.plu_number), '—') AS plu_number, coalesce(max(p.name), max(i.plu_name)) AS plu_name, sum(i.quantity) AS quantity, sum(i.total_price) AS revenue,
             count(DISTINCT t.transaction_id) FILTER (WHERE t.refund_of IS NULL) AS transactions, CASE WHEN sum(i.quantity) = 0 THEN 0 ELSE round(sum(i.total_price) / sum(i.quantity), 2) END AS avg_price
        FROM %1$I.sales_transactions t JOIN %1$I.sale_items i USING (transaction_id) LEFT JOIN %1$I.plu p ON p.plu_id = i.plu_id
       WHERE t.status <> 'void' AND ($1::uuid IS NULL OR t.store_id = $1) AND ($2::timestamptz IS NULL OR t.created_at >= $2) AND ($3::timestamptz IS NULL OR t.created_at <= $3)
       GROUP BY coalesce(i.plu_id::text, i.plu_name)) x $q$, p_schema) INTO r USING p_store, p_from, p_to;
  RETURN r;
END $fn$;

-- Cost of goods, oldest stock first. For each product and store, the first N units sold
-- used up the first N units delivered. So the cost of a period is the cost of everything
-- used by its end, less the cost of everything used before it started.
-- Goods refunded and put back on sale count as not used.
CREATE OR REPLACE FUNCTION public.cost_of_goods(p_schema TEXT, p_store UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE r JSONB;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE schema_name = p_schema) THEN RAISE EXCEPTION 'Unknown company'; END IF;
  EXECUTE format($q$
    WITH sold AS (
      SELECT t.store_id, i.plu_id, coalesce(i.plu_id::text, i.plu_name) AS k, max(i.plu_name) AS plu_name,
             coalesce(sum(i.quantity) FILTER (WHERE $2::timestamptz IS NULL OR t.created_at >= $2), 0) AS qty,
             coalesce(sum(i.total_price) FILTER (WHERE $2::timestamptz IS NULL OR t.created_at >= $2), 0) AS revenue,
             count(*) FILTER (WHERE $2::timestamptz IS NULL OR t.created_at >= $2) AS lines,
             sum(CASE WHEN i.quantity > 0 OR i.stock_deducted < 0 THEN i.quantity ELSE 0 END) AS used_end,
             coalesce(sum(CASE WHEN i.quantity > 0 OR i.stock_deducted < 0 THEN i.quantity ELSE 0 END) FILTER (WHERE t.created_at < $2), 0) AS used_start
        FROM %1$I.sales_transactions t JOIN %1$I.sale_items i USING (transaction_id)
       WHERE t.status <> 'void' AND ($1::uuid IS NULL OR t.store_id = $1) AND ($3::timestamptz IS NULL OR t.created_at <= $3)
       GROUP BY 1, 2, 3),
    layers AS (
      SELECT o.store_id, l.plu_id, l.quantity_received AS qty, l.cost_price_at_order AS cost,
             coalesce(sum(l.quantity_received) OVER (PARTITION BY o.store_id, l.plu_id ORDER BY coalesce(o.delivered_date, o.received_at::date), o.received_at, l.po_item_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS starts
        FROM %1$I.purchase_order_items l JOIN %1$I.purchase_orders o USING (po_id)
       WHERE o.status IN ('received', 'partially_received') AND l.quantity_received > 0 AND ($1::uuid IS NULL OR o.store_id = $1)),
    costed AS (
      SELECT s.*, coalesce(c.cost, 0) AS cogs, coalesce(c.units, 0) AS units
        FROM sold s LEFT JOIN LATERAL (
          SELECT sum(l.cost * x.n) AS cost, sum(x.n) AS units FROM layers l,
                 LATERAL (SELECT least(greatest(s.used_end - l.starts, 0), l.qty) - least(greatest(s.used_start - l.starts, 0), l.qty) AS n) x
           WHERE l.store_id = s.store_id AND l.plu_id = s.plu_id) c ON true
       WHERE s.lines > 0)
    SELECT coalesce(jsonb_agg(to_jsonb(z) ORDER BY z.revenue DESC, z.plu_name), '[]') FROM (
      SELECT coalesce(max(p.plu_number), '—') AS plu_number, coalesce(max(p.name), max(c.plu_name)) AS plu_name, sum(c.qty) AS quantity, sum(c.revenue) AS revenue,
             round(sum(c.cogs), 2) AS cogs, sum(c.revenue) - round(sum(c.cogs), 2) AS margin,
             CASE WHEN sum(c.revenue) = 0 THEN 0 ELSE round((sum(c.revenue) - sum(c.cogs)) / sum(c.revenue) * 100, 1) END AS margin_pct,
             greatest(0, sum(c.used_end - c.used_start - c.units)) AS quantity_without_cost
        FROM costed c LEFT JOIN %1$I.plu p ON p.plu_id = c.plu_id GROUP BY c.k) z $q$, p_schema) INTO r USING p_store, p_from, p_to;
  RETURN r;
END $fn$;

-- ---------------------------------------------------------------------
-- PERMISSIONS: only the server may call any of this
-- ---------------------------------------------------------------------
DO $$
DECLARE f REGPROCEDURE;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('log_server_error', 'upgrade_tenant_schema_013', 'on_tenant_created_013', 'sale_line_total', 'record_sale', 'void_sale', 'apply_due_plu_changes',
     'refund_sale', 'cash_up_figures', 'close_cash_up', 'expose_company_schemas', 'seed_demo',
     'my_access', 'find_login', 'password_was_changed', 'receive_delivery', 'sales_totals', 'sales_by_product', 'cost_of_goods') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  REVOKE ALL ON FUNCTION public.upgrade_tenant_schema_013(TEXT), public.on_tenant_created_013() FROM service_role;
END $$;

NOTIFY pgrst, 'reload schema';
