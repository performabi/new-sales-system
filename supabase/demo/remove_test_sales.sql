-- Removes the made-up sales added by seed_test_sales.sql, and nothing else.
DO $rm$
DECLARE v_schema TEXT; v_n INT;
BEGIN
  SELECT schema_name INTO v_schema FROM public.tenants WHERE name = 'Test_Company';
  IF v_schema IS NULL THEN RAISE EXCEPTION 'Test_Company was not found'; END IF;
  EXECUTE format('DELETE FROM %I.sales_transactions WHERE payment_note = %L', v_schema, 'ZZ SEED');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '% test sales removed', v_n;
END $rm$;
SELECT 'done' AS result;
