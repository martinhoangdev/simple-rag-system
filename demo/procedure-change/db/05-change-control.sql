-- Change control for the pg-procedures MCP server (docs/specs/procedure-change-mcp.md, ADR 0010).
-- mcp_agent reads poistenie directly and changes it only through the change_control functions.
SET ROLE poistenie_owner;

GRANT USAGE ON SCHEMA poistenie TO mcp_agent;
GRANT SELECT ON ALL TABLES IN SCHEMA poistenie TO mcp_agent;
-- Tables and views a Change creates stay readable too.
ALTER DEFAULT PRIVILEGES IN SCHEMA poistenie GRANT SELECT ON TABLES TO mcp_agent;

CREATE SCHEMA change_control;
GRANT USAGE ON SCHEMA change_control TO mcp_agent;

CREATE TABLE change_control.proposal (
  id                  serial PRIMARY KEY,
  created_at          timestamptz NOT NULL DEFAULT now(),
  status              text NOT NULL DEFAULT 'proposed'
                      CHECK (status IN ('proposed', 'verified', 'applied', 'rolled_back')),
  targets             jsonb NOT NULL,   -- [{ kind, name }]
  forward_sql         text NOT NULL,
  revert_sql          text NOT NULL,
  rationale           text NOT NULL,
  source_chunk_ids    text[] NOT NULL,
  definitions_before  jsonb NOT NULL,   -- [{ kind, name, definition }] when proposed
  definitions_after   jsonb NOT NULL,   -- the same with forward_sql applied
  verified_at         timestamptz
);

CREATE TABLE change_control.change_log (
  id           serial PRIMARY KEY,
  proposal_id  int NOT NULL REFERENCES change_control.proposal,
  action       text NOT NULL CHECK (action IN ('apply', 'rollback')),
  at           timestamptz NOT NULL DEFAULT now(),
  definitions  jsonb NOT NULL           -- target Definitions after the action
);

-- A Proposal is immutable: only its status moves. A different change is a new Proposal.
CREATE FUNCTION change_control.keep_proposal_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (NEW.id, NEW.created_at, NEW.targets, NEW.forward_sql, NEW.revert_sql,
      NEW.rationale, NEW.source_chunk_ids, NEW.definitions_before, NEW.definitions_after)
     IS DISTINCT FROM (OLD.id, OLD.created_at, OLD.targets, OLD.forward_sql, OLD.revert_sql,
      OLD.rationale, OLD.source_chunk_ids, OLD.definitions_before, OLD.definitions_after) THEN
    RAISE EXCEPTION 'A Proposal is immutable; create a new one';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER proposal_immutable BEFORE UPDATE OR DELETE ON change_control.proposal
  FOR EACH ROW EXECUTE FUNCTION change_control.keep_proposal_immutable();

-- Definition of one target, compared for diffs, staleness and revert checks; NULL when absent.
CREATE FUNCTION change_control.definition(p_kind text, p_name text) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_oid    oid;
  v_result text;
  v_count  bigint;
  v_order  text;
  v_rows   text;
BEGIN
  CASE p_kind
  WHEN 'function', 'procedure' THEN
    -- Overloads share a name, so all of them form the Definition.
    SELECT string_agg(pg_get_functiondef(p.oid), E'\n' ORDER BY pg_get_function_identity_arguments(p.oid))
      INTO v_result
      FROM pg_proc p
     WHERE p.pronamespace = 'poistenie'::regnamespace
       AND p.proname = p_name
       AND p.prokind = CASE p_kind WHEN 'function' THEN 'f' ELSE 'p' END;
  WHEN 'view' THEN
    SELECT format(E'CREATE OR REPLACE VIEW poistenie.%I AS\n%s', c.relname, pg_get_viewdef(c.oid, true))
      INTO v_result
      FROM pg_class c
     WHERE c.relnamespace = 'poistenie'::regnamespace AND c.relname = p_name AND c.relkind = 'v';
  WHEN 'table' THEN
    SELECT c.oid INTO v_oid
      FROM pg_class c
     WHERE c.relnamespace = 'poistenie'::regnamespace AND c.relname = p_name AND c.relkind = 'r';
    IF v_oid IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT string_agg(format('%I %s%s%s', a.attname, format_type(a.atttypid, a.atttypmod),
             CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END,
             coalesce(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '')), E'\n' ORDER BY a.attnum)
      INTO v_result
      FROM pg_attribute a
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = v_oid AND a.attnum > 0 AND NOT a.attisdropped;

    v_result := v_result || coalesce(E'\n' || (
      SELECT string_agg(format('CONSTRAINT %I %s', k.conname, pg_get_constraintdef(k.oid)), E'\n' ORDER BY k.conname)
        FROM pg_constraint k
       WHERE k.conrelid = v_oid), '');

    -- Lookup tables are small, so their rows are part of the Definition and data changes show in diffs.
    EXECUTE format('SELECT count(*) FROM poistenie.%I', p_name) INTO v_count;
    IF v_count <= 200 THEN
      SELECT string_agg(format('t.%I', a.attname), ', ' ORDER BY array_position(i.indkey::int2[], a.attnum))
        INTO v_order
        FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = v_oid AND i.indisprimary;
      EXECUTE format('SELECT string_agg(to_jsonb(t)::text, E''\n'' ORDER BY %s) FROM poistenie.%I t',
                     coalesce(v_order, 'to_jsonb(t)::text'), p_name)
        INTO v_rows;
      v_result := v_result || format(E'\n-- %s rows\n%s', v_count, coalesce(v_rows, ''));
    ELSE
      v_result := v_result || format(E'\n-- %s rows, not listed above 200', v_count);
    END IF;
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'CC010', MESSAGE = format('unknown kind %s', p_kind);
  END CASE;

  RETURN v_result;
END;
$$;

CREATE FUNCTION change_control.definitions(p_targets jsonb) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'kind', t->>'kind',
           'name', t->>'name',
           'definition', change_control.definition(t->>'kind', t->>'name')) ORDER BY ord), '[]')
    FROM jsonb_array_elements(p_targets) WITH ORDINALITY AS e(t, ord)
$$;

-- Runs agent-written SQL. Its errors leave as CC010 so the server tells them from change-control errors.
CREATE FUNCTION change_control.exec(p_sql text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION USING ERRCODE = 'CC010', MESSAGE = SQLERRM;
END;
$$;

-- Records the Proposal with its target Definitions before and after forward_sql.
-- forward_sql runs in a subtransaction that a sentinel exception (CC999) always rolls back;
-- PL/pgSQL variables keep their values across that rollback.
CREATE FUNCTION change_control.propose(
  p_targets jsonb, p_forward_sql text, p_revert_sql text, p_rationale text, p_source_chunk_ids text[]
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = poistenie, pg_catalog, pg_temp
SET statement_timeout = '10s'
AS $$
DECLARE
  v_before jsonb := change_control.definitions(p_targets);
  v_after  jsonb;
  v_id     int;
BEGIN
  BEGIN
    PERFORM change_control.exec(p_forward_sql);
    v_after := change_control.definitions(p_targets);
    RAISE EXCEPTION USING ERRCODE = 'CC999';
  EXCEPTION WHEN SQLSTATE 'CC999' THEN
    NULL;
  END;

  INSERT INTO change_control.proposal
    (targets, forward_sql, revert_sql, rationale, source_chunk_ids, definitions_before, definitions_after)
  VALUES (p_targets, p_forward_sql, p_revert_sql, p_rationale, p_source_chunk_ids, v_before, v_after)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('proposalId', v_id, 'definitionsBefore', v_before, 'definitionsAfter', v_after);
END;
$$;

GRANT EXECUTE ON FUNCTION change_control.propose(jsonb, text, text, text, text[]) TO mcp_agent;

-- Runs every Test case in its own savepoint, so cases never see each other's writes.
-- Returns [{ rows }] with up to 51 rows (one extra tells truncation) or [{ error }] per case.
CREATE FUNCTION change_control.run_cases(p_cases jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_case jsonb;
  v_rows jsonb;
  v_out  jsonb := '[]';
BEGIN
  FOR v_case IN SELECT value FROM jsonb_array_elements(p_cases) LOOP
    BEGIN
      IF v_case->>'run' IS NOT NULL THEN
        EXECUTE v_case->>'run';
      END IF;
      EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(q)), ''[]'') FROM (SELECT * FROM (%s) o LIMIT 51) q',
                     rtrim(v_case->>'observe', E'; \n\t'))
        INTO v_rows;
      v_out := v_out || jsonb_build_array(jsonb_build_object('rows', v_rows));
      RAISE EXCEPTION USING ERRCODE = 'CC999';
    EXCEPTION
      WHEN SQLSTATE 'CC999' THEN NULL;
      WHEN OTHERS THEN v_out := v_out || jsonb_build_array(jsonb_build_object('error', SQLERRM));
    END;
  END LOOP;
  RETURN v_out;
END;
$$;

CREATE FUNCTION change_control.first_rows(p_rows jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_agg(r ORDER BY i), '[]')
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(r, i)
   WHERE i <= 50
$$;

-- Test cases before forward_sql, after it and after revert_sql, all rolled back.
-- The Proposal becomes verified when every case ran and the revert restored both the target
-- Definitions and every case's `before` rows.
CREATE FUNCTION change_control.dry_run(p_proposal_id int, p_cases jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = poistenie, pg_catalog, pg_temp
SET statement_timeout = '10s'
AS $$
DECLARE
  v_proposal change_control.proposal;
  v_before   jsonb;
  v_after    jsonb;
  v_reverted jsonb;
  v_defs     jsonb;
  v_restored boolean;
  v_passed   boolean := true;
  v_cases    jsonb := '[]';
  v_b        jsonb;
  v_a        jsonb;
  v_r        jsonb;
  v_error    text;
BEGIN
  SELECT * INTO v_proposal FROM change_control.proposal WHERE id = p_proposal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'CC001', MESSAGE = format('Unknown Proposal: %s', p_proposal_id);
  END IF;

  BEGIN
    v_before := change_control.run_cases(p_cases);
    PERFORM change_control.exec(v_proposal.forward_sql);
    v_after := change_control.run_cases(p_cases);
    PERFORM change_control.exec(v_proposal.revert_sql);
    v_reverted := change_control.run_cases(p_cases);
    v_defs := change_control.definitions(v_proposal.targets);
    RAISE EXCEPTION USING ERRCODE = 'CC999';
  EXCEPTION WHEN SQLSTATE 'CC999' THEN
    NULL;
  END;

  v_restored := v_defs = v_proposal.definitions_before;
  v_passed := v_restored;

  FOR i IN 0 .. jsonb_array_length(p_cases) - 1 LOOP
    v_b := v_before->i;
    v_a := v_after->i;
    v_r := v_reverted->i;
    v_error := coalesce(v_b->>'error', v_a->>'error', v_r->>'error');
    IF v_error IS NOT NULL THEN
      v_passed := false;
      v_cases := v_cases || jsonb_build_array(jsonb_build_object('label', p_cases->i->>'label', 'error', v_error));
      CONTINUE;
    END IF;
    IF v_r->'rows' IS DISTINCT FROM v_b->'rows' THEN
      v_passed := false;
    END IF;
    v_cases := v_cases || jsonb_build_array(jsonb_build_object(
      'label', p_cases->i->>'label',
      'before', change_control.first_rows(v_b->'rows'),
      'after', change_control.first_rows(v_a->'rows'),
      'changed', v_a->'rows' IS DISTINCT FROM v_b->'rows',
      'revertRestored', v_r->'rows' IS NOT DISTINCT FROM v_b->'rows',
      'truncated', jsonb_array_length(v_b->'rows') > 50 OR jsonb_array_length(v_a->'rows') > 50));
  END LOOP;

  IF v_passed THEN
    UPDATE change_control.proposal SET status = 'verified', verified_at = now()
     WHERE id = p_proposal_id AND status = 'proposed';
  END IF;

  RETURN jsonb_build_object('proposalId', p_proposal_id, 'verified', v_passed,
                            'revertRestoredDefinitions', v_restored, 'cases', v_cases);
END;
$$;

GRANT EXECUTE ON FUNCTION change_control.dry_run(int, jsonb) TO mcp_agent;

-- Comma-separated "<kind> <name>" of the targets whose Definition differs between two snapshots.
CREATE FUNCTION change_control.changed_targets(p_old jsonb, p_new jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT string_agg(format('%s %s', n->>'kind', n->>'name'), ', ' ORDER BY i)
    FROM jsonb_array_elements(p_new) WITH ORDINALITY AS e(n, i)
   WHERE n->'definition' IS DISTINCT FROM p_old->(i::int - 1)->'definition'
$$;

-- Applies a verified Proposal whose targets still match definitions_before, and logs the Change.
CREATE FUNCTION change_control.apply(p_proposal_id int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = poistenie, pg_catalog, pg_temp
SET statement_timeout = '10s'
AS $$
DECLARE
  v_proposal change_control.proposal;
  v_stale    text;
  v_change   int;
BEGIN
  SELECT * INTO v_proposal FROM change_control.proposal WHERE id = p_proposal_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'CC001', MESSAGE = format('Unknown Proposal: %s', p_proposal_id);
  END IF;
  IF v_proposal.status <> 'verified' THEN
    RAISE EXCEPTION USING ERRCODE = 'CC002',
      MESSAGE = format('Proposal %s has not passed a Dry run', p_proposal_id);
  END IF;

  v_stale := change_control.changed_targets(v_proposal.definitions_before,
                                            change_control.definitions(v_proposal.targets));
  IF v_stale IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'CC003',
      MESSAGE = format('Proposal %s is stale: %s changed since it was proposed', p_proposal_id, v_stale);
  END IF;

  PERFORM change_control.exec(v_proposal.forward_sql);
  INSERT INTO change_control.change_log (proposal_id, action, definitions)
  VALUES (p_proposal_id, 'apply', change_control.definitions(v_proposal.targets))
  RETURNING id INTO v_change;
  UPDATE change_control.proposal SET status = 'applied' WHERE id = p_proposal_id;

  RETURN jsonb_build_object('changeId', v_change, 'proposalId', p_proposal_id, 'targets', v_proposal.targets);
END;
$$;

GRANT EXECUTE ON FUNCTION change_control.apply(int) TO mcp_agent;

-- Reverses an applied Change with its Proposal's revert_sql, unless a later Change that is still
-- applied touches one of its targets; that one has to be rolled back first.
CREATE FUNCTION change_control.rollback(p_change_id int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = poistenie, pg_catalog, pg_temp
SET statement_timeout = '10s'
AS $$
DECLARE
  v_proposal change_control.proposal;
  v_blocker  int;
  v_shared   text;
  v_change   int;
BEGIN
  SELECT p.* INTO v_proposal
    FROM change_control.change_log l
    JOIN change_control.proposal p ON p.id = l.proposal_id
   WHERE l.id = p_change_id AND l.action = 'apply'
     FOR UPDATE OF p;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'CC005', MESSAGE = format('Unknown Change: %s', p_change_id);
  END IF;
  IF v_proposal.status <> 'applied' THEN
    RAISE EXCEPTION USING ERRCODE = 'CC004',
      MESSAGE = format('Change %s is already rolled back', p_change_id);
  END IF;

  -- The latest blocking Change, so rolling back in the order the messages name always works.
  SELECT l.id,
         (SELECT string_agg(format('%s %s', t->>'kind', t->>'name'), ', ')
            FROM jsonb_array_elements(p.targets) t
           WHERE v_proposal.targets @> jsonb_build_array(jsonb_build_object('kind', t->>'kind', 'name', t->>'name')))
    INTO v_blocker, v_shared
    FROM change_control.change_log l
    JOIN change_control.proposal p ON p.id = l.proposal_id
   WHERE l.action = 'apply' AND l.id > p_change_id AND p.status = 'applied'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.targets) t
                  WHERE v_proposal.targets @> jsonb_build_array(jsonb_build_object('kind', t->>'kind', 'name', t->>'name')))
   ORDER BY l.id DESC
   LIMIT 1;
  IF v_blocker IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'CC004',
      MESSAGE = format('Change %s touches %s after this one; roll it back first', v_blocker, v_shared);
  END IF;

  PERFORM change_control.exec(v_proposal.revert_sql);
  INSERT INTO change_control.change_log (proposal_id, action, definitions)
  VALUES (v_proposal.id, 'rollback', change_control.definitions(v_proposal.targets))
  RETURNING id INTO v_change;
  UPDATE change_control.proposal SET status = 'rolled_back' WHERE id = v_proposal.id;

  RETURN jsonb_build_object('changeId', v_change, 'proposalId', v_proposal.id, 'targets', v_proposal.targets);
END;
$$;

GRANT EXECUTE ON FUNCTION change_control.rollback(int) TO mcp_agent;

-- Functions are executable by PUBLIC by default, and per-schema default privileges cannot take that
-- away. Only the four entry points granted above stay callable, and only by mcp_agent.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA change_control FROM PUBLIC;
