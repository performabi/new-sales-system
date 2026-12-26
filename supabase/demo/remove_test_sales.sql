-- Removes the test data added by seed_test_sales.sql and seed_po_test.sql, and
-- puts back the stock figures seed_po_test.sql changed. Supplier links stay.
DO $rm$
DECLARE v_schema TEXT; v_store UUID; v_n INT;
BEGIN
  SELECT schema_name INTO v_schema FROM public.tenants WHERE name = 'Test_Company';
  IF v_schema IS NULL THEN RAISE EXCEPTION 'Test_Company was not found'; END IF;
  PERFORM set_config('search_path', quote_ident(v_schema) || ', pg_temp', true);
  SELECT store_id INTO v_store FROM stores WHERE name = 'Store_Test1';
  DELETE FROM sales_transactions WHERE payment_note = 'ZZ SEED';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM purchase_order_items WHERE po_id IN (SELECT po_id FROM purchase_orders WHERE po_number LIKE 'ZZ-SEED-%');
  DELETE FROM purchase_orders WHERE po_number LIKE 'ZZ-SEED-%';
  UPDATE inventory i SET stock_quantity = coalesce((s.value->>i.plu_id::text)::numeric, 0)
    FROM system_settings s WHERE s.key = 'zz_seed_stock' AND i.store_id = v_store AND s.value ? i.plu_id::text;
  DELETE FROM system_settings WHERE key = 'zz_seed_stock';
  RAISE NOTICE '% test sales removed', v_n;
END $rm$;
SELECT 'done' AS result;
