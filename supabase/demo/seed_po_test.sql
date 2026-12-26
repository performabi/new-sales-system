-- Test data for purchase order suggestions in Test_Company / Store_Test1.
-- Run in the Supabase SQL editor. Safe to run again: it replaces its own data.
--
-- It does three things, for up to 40 priced products:
--   1. 28 days of sales of EVERY one of them, in baskets of 1 to 4 items (marked 'ZZ SEED')
--   2. 8 weeks of past deliveries, every 3, 7 or 14 days (orders named ZZ-SEED-...)
--   3. Sets their stock to a low, middle or high level, remembering the old figure
-- Loyalty balances and cash-up are not touched. Undo with remove_test_sales.sql.
DO $seed$
DECLARE
  v_schema TEXT; v_store UUID; v_no TEXT; v_sup UUID; v_po UUID; v_tx UUID; v_at TIMESTAMPTZ; v_day DATE;
  v_fake_till CONSTANT UUID := '00000000-0000-0000-0000-0000000005ed'; -- keeps these out of every real drawer
  v_today DATE := (now() AT TIME ZONE 'Europe/London')::date;
  pr RECORD; v_qty NUMERIC; v_price NUMERIC; v_line NUMERIC; v_vat_line NUMERIC; v_sales INT := 0; k INT; v_every INT; v_left INT;
BEGIN
  SELECT schema_name INTO v_schema FROM public.tenants WHERE name = 'Test_Company';
  IF v_schema IS NULL THEN RAISE EXCEPTION 'Test_Company was not found'; END IF;
  PERFORM set_config('search_path', quote_ident(v_schema) || ', pg_temp', true);
  SELECT store_id, store_number INTO v_store, v_no FROM stores WHERE name = 'Store_Test1';
  IF v_store IS NULL THEN RAISE EXCEPTION 'Store_Test1 was not found'; END IF;

  -- Start clean
  DELETE FROM sales_transactions WHERE payment_note = 'ZZ SEED' AND store_id = v_store;
  DELETE FROM purchase_order_items WHERE po_id IN (SELECT po_id FROM purchase_orders WHERE po_number LIKE 'ZZ-SEED-%');
  DELETE FROM purchase_orders WHERE po_number LIKE 'ZZ-SEED-%';

  CREATE TEMP TABLE zz ON COMMIT DROP AS
    SELECT p.plu_id, p.name, p.uses_scale, p.vat_class, p.headoffice_price,
           row_number() OVER (ORDER BY p.plu_number) AS n
    FROM plu p WHERE p.headoffice_price > 0 ORDER BY p.plu_number LIMIT 40;

  SELECT supplier_id INTO v_sup FROM suppliers WHERE name = 'ZZ Test Supplier' LIMIT 1;
  IF v_sup IS NULL THEN INSERT INTO suppliers (name, contact_email) VALUES ('ZZ Test Supplier', 'zz-test@example.com') RETURNING supplier_id INTO v_sup; END IF;
  INSERT INTO supplier_products (supplier_id, plu_id, cost_price, is_preferred, lead_time_days)
    SELECT v_sup, z.plu_id, round(z.headoffice_price * 0.65, 2), true, 2 FROM zz z
    WHERE NOT EXISTS (SELECT 1 FROM supplier_products x WHERE x.plu_id = z.plu_id AND (x.is_preferred OR x.supplier_id = v_sup));

  -- 1. Sales: each product, on most days
  FOR k IN REVERSE 28..1 LOOP
    v_day := v_today - k;
    v_left := 0;
    FOR pr IN SELECT * FROM zz ORDER BY random() LOOP
      CONTINUE WHEN random() < 0.15;
      v_qty := CASE WHEN pr.uses_scale THEN round((0.4 + random() * (1 + pr.n % 4))::numeric, 3) ELSE 1 + floor(random() * (2 + pr.n % 5)) END;
      v_price := coalesce(nullif((SELECT (to_jsonb(p)->>('store_' || coalesce(v_no, '')))::numeric FROM plu p WHERE p.plu_id = pr.plu_id), 0), pr.headoffice_price);
      v_line := round(v_qty * v_price, 2);
      v_vat_line := CASE WHEN pr.vat_class = 'standard' THEN round(v_line / 6, 2) ELSE 0 END;
      IF v_left = 0 THEN -- next customer
        v_left := 1 + floor(random() * 4);
        v_at := (v_day + time '08:00' + random() * interval '9 hours') AT TIME ZONE 'Europe/London';
        INSERT INTO sales_transactions (store_id, total_amount, vat_total, payment_method, payment_note, status, client_sale_id, device_id, created_at, synced_at)
          VALUES (v_store, 0, 0, CASE WHEN random() < 0.3 THEN 'cash' ELSE 'card' END, 'ZZ SEED', 'completed', gen_random_uuid(), v_fake_till, v_at, v_at)
          RETURNING transaction_id INTO v_tx;
        v_sales := v_sales + 1;
      END IF;
      v_left := v_left - 1;
      UPDATE sales_transactions SET total_amount = total_amount + v_line, vat_total = vat_total + v_vat_line WHERE transaction_id = v_tx;
      INSERT INTO sale_items (transaction_id, plu_id, plu_name, quantity, unit_price, total_price, vat_class, vat_rate, vat_amount, stock_deducted)
        VALUES (v_tx, pr.plu_id, pr.name, v_qty, v_price, v_line, pr.vat_class, CASE WHEN pr.vat_class = 'standard' THEN 20 ELSE 0 END, v_vat_line, 0);
    END LOOP;
  END LOOP;

  -- 2. Past deliveries: a third of the products every 3 days, a third weekly, a third every 14 days
  FOR k IN REVERSE 55..1 LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM zz WHERE k % (ARRAY[3, 7, 14])[1 + zz.n % 3] = 0);
    v_day := v_today - k;
    INSERT INTO purchase_orders (po_number, supplier_id, store_id, status, delivered_date, received_at, created_at)
      VALUES ('ZZ-SEED-' || to_char(v_day, 'YYYYMMDD'), v_sup, v_store, 'received', v_day, v_day + time '07:00', v_day - 2)
      RETURNING po_id INTO v_po;
    INSERT INTO purchase_order_items (po_id, plu_id, quantity_ordered, quantity_received, cost_price_at_order)
      SELECT v_po, z.plu_id, q.qty, q.qty, round(z.headoffice_price * 0.65, 2)
      FROM zz z CROSS JOIN LATERAL (SELECT (ARRAY[3, 7, 14])[1 + z.n % 3] AS every) e
      CROSS JOIN LATERAL (SELECT (e.every * (1 + z.n % 3))::numeric AS qty) q
      WHERE k % e.every = 0;
    UPDATE purchase_orders SET total_cost = (SELECT coalesce(sum(quantity_ordered * cost_price_at_order), 0) FROM purchase_order_items WHERE po_id = v_po) WHERE po_id = v_po;
  END LOOP;

  -- 3. Stock: remember what was there, then set low, middle or high
  INSERT INTO system_settings (key, value, updated_at)
    SELECT 'zz_seed_stock', coalesce(jsonb_object_agg(z.plu_id, i.stock_quantity), '{}'::jsonb), now()
    FROM zz z LEFT JOIN inventory i ON i.plu_id = z.plu_id AND i.store_id = v_store
    ON CONFLICT (key) DO NOTHING;
  FOR pr IN SELECT * FROM zz LOOP
    v_qty := (ARRAY[0, 2, 4, 8, 60])[1 + pr.n % 5];
    UPDATE inventory SET stock_quantity = v_qty WHERE store_id = v_store AND plu_id = pr.plu_id;
    IF NOT FOUND THEN
      INSERT INTO inventory (store_id, plu_id, name, stock_quantity, price) VALUES (v_store, pr.plu_id, pr.name, v_qty, pr.headoffice_price);
    END IF;
  END LOOP;
  RAISE NOTICE '% test sales added', v_sales;
END $seed$;

SELECT 'done' AS result;
