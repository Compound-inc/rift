-- Rift sync: per-scope change versions (replaces zero-cache replication).
--
-- Every write to a synced table bumps the version of the scopes it affects,
-- inside the writing transaction, via row triggers. Clients subscribe to the
-- scopes their queries depend on; the SyncHub Durable Object compares
-- versions and pokes clients to refetch. See docs/adr/0013-rift-sync.md.
--
-- Scope keys:
--   user:<user id>      a user's own rows (threads list, skills, settings)
--   org:<org id>        organization-wide rows (policy, billing, members)
--   thread:<thread id>  one thread's messages, documents, compactions
--   project:<id>        one project's threads, files, skills
--
-- Versions come from one sequence, so they only ever increase. Readers
-- compare per scope; commit order across scopes does not matter.

CREATE SEQUENCE IF NOT EXISTS sync_scope_version_seq;

CREATE TABLE IF NOT EXISTS sync_scope_versions (
  scope text PRIMARY KEY,
  version bigint NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

-- Bumps scopes and also records them in the transaction-local setting
-- `rift.sync_changed`, so the code that ran the transaction can read back
-- exactly which scopes it touched (see runSyncMutation).
CREATE OR REPLACE FUNCTION rift_sync_bump(scopes text[])
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  clean text[];
BEGIN
  SELECT array_agg(DISTINCT s) INTO clean FROM unnest(scopes) AS s WHERE s IS NOT NULL;
  IF clean IS NULL THEN RETURN; END IF;

  INSERT INTO sync_scope_versions (scope, version, changed_at)
  SELECT s, nextval('sync_scope_version_seq'), now()
  FROM unnest(clean) AS s
  ON CONFLICT (scope) DO UPDATE
    SET version = EXCLUDED.version, changed_at = EXCLUDED.changed_at;

  PERFORM set_config(
    'rift.sync_changed',
    concat_ws(',', nullif(current_setting('rift.sync_changed', true), ''), array_to_string(clean, ',')),
    true);
END;
$$;

-- Builds a scope key, or NULL when the id is NULL (rift_sync_bump skips NULLs).
CREATE OR REPLACE FUNCTION rift_sync_scope(kind text, id text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$ SELECT CASE WHEN id IS NULL OR id = '' THEN NULL ELSE kind || ':' || id END $$;

-- One trigger function per table shape. Each collects scopes from NEW and OLD
-- so moves (e.g. a thread changing project) refresh both sides.
CREATE OR REPLACE FUNCTION rift_sync_trigger()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  r jsonb;
  scopes text[] := ARRAY[]::text[];
  rows jsonb[] := ARRAY[]::jsonb[];
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN rows := rows || to_jsonb(NEW); END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN rows := rows || to_jsonb(OLD); END IF;

  FOREACH r IN ARRAY rows LOOP
    CASE TG_TABLE_NAME
      WHEN 'threads' THEN
        scopes := scopes || ARRAY[
          rift_sync_scope('user', r->>'user_id'),
          rift_sync_scope('thread', r->>'thread_id'),
          rift_sync_scope('project', r->>'project_id')];
      WHEN 'messages', 'thread_compactions' THEN
        scopes := scopes || rift_sync_scope('thread', r->>'thread_id');
      WHEN 'documents' THEN
        scopes := scopes || ARRAY[
          rift_sync_scope('thread', r->>'thread_id'),
          rift_sync_scope('project', r->>'project_id')];
      WHEN 'document_versions' THEN
        scopes := scopes || (
          SELECT rift_sync_scope('thread', d.thread_id)
          FROM documents d WHERE d.id = r->>'document_id');
      WHEN 'attachments' THEN
        scopes := scopes || ARRAY[
          rift_sync_scope('user', r->>'user_id'),
          rift_sync_scope('thread', r->>'thread_id'),
          rift_sync_scope('project', r->>'project_id'),
          rift_sync_scope('org', r->>'owner_org_id')];
      WHEN 'projects' THEN
        scopes := scopes || ARRAY[
          rift_sync_scope('user', r->>'user_id'),
          rift_sync_scope('project', r->>'id'),
          rift_sync_scope('org', r->>'organization_id')];
      WHEN 'skills' THEN
        scopes := scopes || ARRAY[
          rift_sync_scope('user', r->>'user_id'),
          rift_sync_scope('org', r->>'organization_id'),
          rift_sync_scope('project', r->>'project_id')];
      WHEN 'skill_project_overrides' THEN
        scopes := scopes || rift_sync_scope('project', r->>'project_id');
      WHEN 'user' THEN
        scopes := scopes || rift_sync_scope('user', r->>'id');
      WHEN 'user_personalization' THEN
        scopes := scopes || rift_sync_scope('user', r->>'user_id');
      WHEN 'user_memory_preference' THEN
        scopes := scopes || ARRAY[
          rift_sync_scope('user', r->>'user_id'),
          rift_sync_scope('org', r->>'organization_id')];
      WHEN 'organization' THEN
        scopes := scopes || rift_sync_scope('org', r->>'id');
      WHEN 'member', 'invitation' THEN
        -- Better Auth tables use camelCase columns. Membership changes also
        -- change what the member's own user-scoped queries may return.
        scopes := scopes || ARRAY[
          rift_sync_scope('org', r->>'organizationId'),
          rift_sync_scope('user', r->>'userId')];
      ELSE
        -- org_* tables
        scopes := scopes || ARRAY[
          rift_sync_scope('org', r->>'organization_id'),
          rift_sync_scope('user', r->>'user_id')];
    END CASE;
  END LOOP;

  PERFORM rift_sync_bump(scopes);
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'threads', 'messages', 'thread_compactions', 'documents', 'document_versions',
    'attachments', 'projects', 'skills', 'skill_project_overrides', 'user',
    'user_personalization', 'user_memory_preference', 'organization', 'member',
    'invitation', 'org_ai_policy', 'org_billing_account', 'org_subscription',
    'org_entitlement_snapshot', 'org_member_access', 'org_user_usage_summary'
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS rift_sync ON public.%I', t);
      EXECUTE format(
        'CREATE TRIGGER rift_sync AFTER INSERT OR UPDATE OR DELETE ON public.%I '
        'FOR EACH ROW EXECUTE FUNCTION rift_sync_trigger()', t);
    END IF;
  END LOOP;
END;
$$;
