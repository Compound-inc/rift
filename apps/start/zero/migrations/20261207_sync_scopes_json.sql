-- Rift sync: carry the transaction's changed scopes as a JSON array.
--
-- `rift.sync_changed` (transaction-local) collects the scopes a transaction
-- bumps; the deferred flush trigger and the mutation endpoint read it back.
-- It used to be comma-joined, so a scope containing a comma (a thread id
-- with a comma, from any write path) was split into wrong scope names and
-- the exact scope clients watch never advanced. A JSON array is lossless.
--
-- Only the two functions that write and read the setting change. The array
-- stays sorted, so concurrent flushes still take row locks in one order.

CREATE OR REPLACE FUNCTION rift_sync_add(scopes text[])
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  current text := nullif(current_setting('rift.sync_changed', true), '');
  merged jsonb;
BEGIN
  SELECT jsonb_agg(s ORDER BY s) INTO merged
  FROM (
    SELECT jsonb_array_elements_text(coalesce(current::jsonb, '[]'::jsonb)) AS s
    UNION
    SELECT unnest(scopes)
  ) AS all_scopes
  WHERE s IS NOT NULL AND s <> '' AND s NOT LIKE '%:';
  IF merged IS NULL THEN RETURN; END IF;

  IF current IS NULL THEN
    INSERT INTO sync_pending_flush DEFAULT VALUES ON CONFLICT DO NOTHING;
  END IF;
  PERFORM set_config('rift.sync_changed', merged::text, true);
END;
$$;

CREATE OR REPLACE FUNCTION rift_sync_flush()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  s text;
BEGIN
  FOR s IN
    SELECT jsonb_array_elements_text(
      coalesce(nullif(current_setting('rift.sync_changed', true), '')::jsonb, '[]'::jsonb))
  LOOP
    INSERT INTO sync_scope_versions AS v (scope, version, changed_at)
    VALUES (s, nextval('sync_scope_version_seq'), now())
    ON CONFLICT (scope) DO UPDATE
      SET version = nextval('sync_scope_version_seq'), changed_at = now();
  END LOOP;
  DELETE FROM sync_pending_flush WHERE txid = NEW.txid;
  RETURN NULL;
END;
$$;
