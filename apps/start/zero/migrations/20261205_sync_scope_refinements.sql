-- Rift sync scope refinements (see 20261204_sync_commit_time_bumps.sql).
--
-- 1. Project visibility changes also refresh the owners of the project's
--    threads (`user:`), so their archived lists update too.
-- 2. Attachments bump the org scope only for org-knowledge files. Chat and
--    project uploads carry owner_org_id as well, and bumping `org:` for them
--    made every org member refetch their open thread queries on each upload
--    and indexing status change.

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
  knowledge_kind text;
BEGIN
  IF col = '@document_thread' THEN
    EXECUTE 'SELECT ($1).document_id::text' INTO doc_id USING r;
    SELECT d.thread_id INTO val FROM documents d WHERE d.id = doc_id;
  ELSIF col = '@user_orgs' THEN
    EXECUTE 'SELECT ($1).id::text' INTO user_id USING r;
    RETURN ARRAY(
      SELECT kind || ':' || m."organizationId" FROM member m WHERE m."userId" = user_id);
  ELSIF col = '@org_knowledge_org' THEN
    EXECUTE 'SELECT ($1).org_knowledge_kind::text, ($1).owner_org_id::text'
      INTO knowledge_kind, val USING r;
    IF knowledge_kind IS NULL THEN RETURN ARRAY[]::text[]; END IF;
  ELSE
    -- Reads one column without serializing the whole row (message bodies).
    EXECUTE format('SELECT ($1).%I::text', col) INTO val USING r;
  END IF;
  IF val IS NULL OR val = '' THEN RETURN ARRAY[]::text[]; END IF;
  RETURN ARRAY[kind || ':' || val];
END;
$$;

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
      SELECT s FROM threads t,
        LATERAL unnest(ARRAY['thread:' || t.thread_id, 'user:' || t.user_id]) AS s
      WHERE t.project_id = NEW.id));
  END IF;
  RETURN NULL;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.attachments') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS rift_sync ON public.attachments;
    CREATE TRIGGER rift_sync AFTER INSERT OR UPDATE OR DELETE ON public.attachments
      FOR EACH ROW EXECUTE FUNCTION rift_sync_collect(
        'user:user_id', 'thread:thread_id', 'project:project_id', 'org:@org_knowledge_org');
  END IF;
END;
$$;
