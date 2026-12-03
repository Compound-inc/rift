-- Rift sync v2: commit-time scope bumps, billing scope, mutation de-dup.
-- Supersedes the trigger design in 20261203_sync_scope_versions.sql (kept
-- unchanged because migrations are checksummed).
--
-- Rift sync: per-scope change versions (replaces zero-cache replication).
--
-- Every write to a synced table bumps the version of the scopes it affects.
-- Clients subscribe to the scopes their queries depend on; the SyncHub Durable
-- Object compares versions and pokes clients to refetch.
-- See docs/adr/0013-rift-sync.md and src/lib/shared/sync/scopes.ts.
--
-- Scope keys:
--   user:<user id>      a user's own rows (threads list, skills, settings)
--   org:<org id>        organization rows (policy, members, org projects)
--   billing:<org id>    subscription, entitlements, usage (changes often)
--   thread:<thread id>  one thread's messages, documents, compactions
--   project:<id>        one project's threads, files, skills
--
-- How it works:
-- 1. Row triggers (`rift_sync_collect`) read a few named columns, build the
--    row's scopes and add them to the transaction-local setting
--    `rift.sync_changed` (deduplicated). The first one in a transaction also
--    inserts a marker row into `sync_pending_flush`.
-- 2. The marker's DEFERRABLE INITIALLY DEFERRED constraint trigger
--    (`rift_sync_flush`) runs once at commit and bumps every collected scope
--    in sorted order (no lock-order deadlocks), taking `nextval` after the row
--    lock so a scope's version only ever increases in commit order.
-- 3. Callers can read `rift.sync_changed` before commit to learn which scopes
--    their transaction touched (see runSyncMutation).

-- One marker row per writing transaction, deleted again at commit.
CREATE UNLOGGED TABLE IF NOT EXISTS sync_pending_flush (
  txid xid8 PRIMARY KEY DEFAULT pg_current_xact_id()
);

CREATE OR REPLACE FUNCTION rift_sync_add(scopes text[])
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  current text := coalesce(current_setting('rift.sync_changed', true), '');
  merged text[];
BEGIN
  SELECT array_agg(DISTINCT s ORDER BY s) INTO merged
  FROM unnest(string_to_array(nullif(current, ''), ',') || scopes) AS s
  WHERE s IS NOT NULL AND s <> '' AND s NOT LIKE '%:';
  IF merged IS NULL THEN RETURN; END IF;

  IF current = '' THEN
    INSERT INTO sync_pending_flush DEFAULT VALUES ON CONFLICT DO NOTHING;
  END IF;
  PERFORM set_config('rift.sync_changed', array_to_string(merged, ','), true);
END;
$$;

-- Resolves one '<kind>:<column>' spec against a row. Special columns:
-- '@document_thread' finds a document version's thread through documents;
-- '@user_orgs' expands to every organization the user belongs to.
CREATE OR REPLACE FUNCTION rift_sync_scopes_for(r anyelement, spec text)
RETURNS text[]
LANGUAGE plpgsql
AS $$
DECLARE
  kind text := split_part(spec, ':', 1);
  col text := split_part(spec, ':', 2);
  val text;
  doc_id text;
  user_id text;
BEGIN
  IF col = '@document_thread' THEN
    EXECUTE 'SELECT ($1).document_id::text' INTO doc_id USING r;
    SELECT d.thread_id INTO val FROM documents d WHERE d.id = doc_id;
  ELSIF col = '@user_orgs' THEN
    EXECUTE 'SELECT ($1).id::text' INTO user_id USING r;
    RETURN ARRAY(
      SELECT kind || ':' || m."organizationId" FROM member m WHERE m."userId" = user_id);
  ELSE
    -- Reads one column without serializing the whole row (message bodies).
    EXECUTE format('SELECT ($1).%I::text', col) INTO val USING r;
  END IF;
  IF val IS NULL OR val = '' THEN RETURN ARRAY[]::text[]; END IF;
  RETURN ARRAY[kind || ':' || val];
END;
$$;

CREATE OR REPLACE FUNCTION rift_sync_collect()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  spec text;
  scopes text[] := ARRAY[]::text[];
BEGIN
  FOREACH spec IN ARRAY TG_ARGV LOOP
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      scopes := scopes || rift_sync_scopes_for(NEW, spec);
    END IF;
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      scopes := scopes || rift_sync_scopes_for(OLD, spec);
    END IF;
  END LOOP;
  PERFORM rift_sync_add(scopes);
  RETURN NULL;
END;
$$;

-- A project's visibility, deletion or owner decides whether its threads'
-- contents are visible, so those changes refresh every thread in it.
CREATE OR REPLACE FUNCTION rift_sync_project_threads()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
     OR NEW.visibility IS DISTINCT FROM OLD.visibility
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    PERFORM rift_sync_add(ARRAY(
      SELECT 'thread:' || t.thread_id FROM threads t WHERE t.project_id = NEW.id));
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION rift_sync_flush()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  s text;
BEGIN
  -- rift_sync_add keeps the list sorted, so concurrent transactions lock
  -- version rows in the same order.
  FOREACH s IN ARRAY coalesce(
    string_to_array(nullif(current_setting('rift.sync_changed', true), ''), ','),
    ARRAY[]::text[]
  ) LOOP
    INSERT INTO sync_scope_versions AS v (scope, version, changed_at)
    VALUES (s, nextval('sync_scope_version_seq'), now())
    ON CONFLICT (scope) DO UPDATE
      -- Evaluated after the row lock is held: versions grow in commit order.
      SET version = nextval('sync_scope_version_seq'), changed_at = now();
  END LOOP;
  DELETE FROM sync_pending_flush WHERE txid = NEW.txid;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS rift_sync_flush ON sync_pending_flush;
CREATE CONSTRAINT TRIGGER rift_sync_flush
  AFTER INSERT ON sync_pending_flush
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rift_sync_flush();

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      ('threads', ARRAY['user:user_id', 'thread:thread_id', 'project:project_id']),
      ('messages', ARRAY['thread:thread_id']),
      ('thread_compactions', ARRAY['thread:thread_id']),
      ('documents', ARRAY['thread:thread_id', 'project:project_id']),
      ('document_versions', ARRAY['thread:@document_thread']),
      ('attachments', ARRAY['user:user_id', 'thread:thread_id', 'project:project_id', 'org:owner_org_id']),
      ('projects', ARRAY['user:user_id', 'project:id', 'org:organization_id']),
      ('skills', ARRAY['user:user_id', 'org:organization_id', 'project:project_id']),
      ('skill_project_overrides', ARRAY['project:project_id']),
      -- The members directory shows user names and avatars to their orgs.
      ('user', ARRAY['user:id', 'org:@user_orgs']),
      ('user_personalization', ARRAY['user:user_id']),
      ('user_memory_preference', ARRAY['user:user_id', 'org:organization_id']),
      ('organization', ARRAY['org:id', 'billing:id']),
      -- Better Auth tables use camelCase columns.
      ('member', ARRAY['org:organizationId', 'user:userId', 'billing:organizationId']),
      ('invitation', ARRAY['org:organizationId']),
      ('org_ai_policy', ARRAY['org:organization_id']),
      ('org_billing_account', ARRAY['billing:organization_id']),
      ('org_subscription', ARRAY['billing:organization_id']),
      ('org_entitlement_snapshot', ARRAY['billing:organization_id']),
      ('org_member_access', ARRAY['billing:organization_id', 'org:organization_id']),
      ('org_user_usage_summary', ARRAY['billing:organization_id'])
    ) AS x(name, specs)
  LOOP
    IF to_regclass(format('public.%I', t.name)) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS rift_sync ON public.%I', t.name);
      EXECUTE format(
        'CREATE TRIGGER rift_sync AFTER INSERT OR UPDATE OR DELETE ON public.%I '
        'FOR EACH ROW EXECUTE FUNCTION rift_sync_collect(%s)',
        t.name,
        (SELECT string_agg(quote_literal(s), ', ') FROM unnest(t.specs) s));
    END IF;
  END LOOP;

  IF to_regclass('public.projects') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS rift_sync_project_threads ON public.projects;
    CREATE TRIGGER rift_sync_project_threads AFTER UPDATE ON public.projects
      FOR EACH ROW EXECUTE FUNCTION rift_sync_project_threads();
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS rift_sync_trigger();
DROP FUNCTION IF EXISTS rift_sync_bump(text[]);
DROP FUNCTION IF EXISTS rift_sync_scope(text, text);

-- Mutation de-duplication: a retried request (response lost after commit)
-- returns the stored result instead of applying the mutation twice.
CREATE TABLE IF NOT EXISTS sync_mutation_results (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sync_mutation_results_created_at_idx
  ON sync_mutation_results (created_at);
