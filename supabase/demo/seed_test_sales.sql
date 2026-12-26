-- Made-up sales for the last 30 days in Test_Company / Store_Test1, to test
-- purchase order suggestions. Run in the Supabase SQL editor.
-- It only ADDS rows. Stock, loyalty balances and cash-up are not touched.
-- Every sale is marked 'ZZ SEED'. To remove them, use remove_test_sales.sql.
DO $seed$
DECLARE
  v_schema TEXT; v_store UUID; v_no TEXT; v_sup UUID; v_tx UUID; v_at TIMESTAMPTZ; v_day DATE;
  v_fake_till CONSTANT UUID := '00000000-0000-0000-0000-0000000005ed'; -- keeps these out of every real drawer
  pr RECORD; v_qty NUMERIC; v_price NUMERIC; v_line NUMERIC; v_vat_line NUMERIC; v_tot NUMERIC; v_vat NUMERIC; v_sales INT := 0; v_n INT;
BEGIN
  SELECT schema_name INTO v_schema FROM public.tenants WHERE name = 'Test_Company';
  IF v_schema IS NULL THEN RAISE EXCEPTION 'Test_Company was not found'; END IF;
  PERFORM set_config('search_path', quote_ident(v_schema) || ', pg_temp', true);
  SELECT store_id, store_number INTO v_store, v_no FROM stores WHERE name = 'Store_Test1';
  IF v_store IS NULL THEN RAISE EXCEPTION 'Store_Test1 was not found'; END IF;
  IF EXISTS (SELECT 1 FROM sales_transactions WHERE payment_note = 'ZZ SEED') THEN RAISE EXCEPTION 'The test sales are already there'; END IF;

  -- Suggestions need a preferred supplier for each product
  SELECT supplier_id INTO v_sup FROM suppliers WHERE name = 'ZZ Test Supplier' LIMIT 1;
  IF v_sup IS NULL THEN INSERT INTO suppliers (name, contact_email) VALUES ('ZZ Test Supplier', 'zz-test@example.com') RETURNING supplier_id INTO v_sup; END IF;
  INSERT INTO supplier_products (supplier_id, plu_id, cost_price, is_preferred, lead_time_days)
    SELECT v_sup, p.plu_id, round(p.headoffice_price * 0.65, 2), true, 3 FROM plu p
    WHERE p.headoffice_price > 0 AND NOT EXISTS (SELECT 1 FROM supplier_products x WHERE x.plu_id = p.plu_id AND (x.is_preferred OR x.supplier_id = v_sup));

  FOR k IN REVERSE 30..1 LOOP
    v_day := (now() AT TIME ZONE 'Europe/London')::date - k;
    v_n := 15 + floor(random() * 10)::int + CASE extract(isodow FROM v_day) WHEN 5 THEN 8 WHEN 6 THEN 14 ELSE 0 END;
    FOR i IN 1..v_n LOOP
      v_at := (v_day + time '08:00' + random() * interval '9 hours') AT TIME ZONE 'Europe/London';
      INSERT INTO sales_transactions (store_id, payment_method, payment_note, status, client_sale_id, device_id, created_at, synced_at)
        VALUES (v_store, CASE WHEN random() < 0.3 THEN 'cash' ELSE 'card' END, 'ZZ SEED', 'completed', gen_random_uuid(), v_fake_till, v_at, v_at)
        RETURNING transaction_id INTO v_tx;
      v_tot := 0; v_vat := 0;
      FOR pr IN SELECT * FROM plu WHERE headoffice_price > 0 ORDER BY random() LIMIT 1 + floor(random() * 3)::int LOOP
        v_qty := CASE WHEN pr.uses_scale THEN round((0.2 + random() * 1.3)::numeric, 3) ELSE 1 + floor(random() * 3) END;
        v_price := coalesce(nullif((to_jsonb(pr)->>('store_' || coalesce(v_no, '')))::numeric, 0), pr.headoffice_price);
        v_line := round(v_qty * v_price, 2);
        v_vat_line := CASE WHEN pr.vat_class = 'standard' THEN round(v_line / 6, 2) ELSE 0 END;
        INSERT INTO sale_items (transaction_id, plu_id, plu_name, quantity, unit_price, total_price, vat_class, vat_rate, vat_amount, stock_deducted)
          VALUES (v_tx, pr.plu_id, pr.name, v_qty, v_price, v_line, pr.vat_class, CASE WHEN pr.vat_class = 'standard' THEN 20 ELSE 0 END, v_vat_line, 0);
        v_tot := v_tot + v_line; v_vat := v_vat + v_vat_line;
      END LOOP;
      UPDATE sales_transactions SET total_amount = v_tot, vat_total = v_vat WHERE transaction_id = v_tx;
      v_sales := v_sales + 1;
    END LOOP;
  END LOOP;
  RAISE NOTICE '% test sales added', v_sales;
END $seed$;

SELECT 'done' AS result;
