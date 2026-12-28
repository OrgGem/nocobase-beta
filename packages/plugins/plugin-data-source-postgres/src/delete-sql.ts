/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { POSTGRES_CHANNEL } from './constants';
import { identifier } from './notify-sql';

export const DELETE_EVENTS = 'nocobase_delete_events';
export const DELETE_MARKER = 'plugin-data-source-postgres:delete:v1';

function literal(value: string) {
  return "E'" + value.replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
}

// An identifier inside a dollar-quoted body can itself contain the closing delimiter.
function block(name: string, body: string) {
  while (body.includes('$' + name + '$')) name += '_';
  return '$' + name + '$\n' + body + '\n$' + name + '$';
}

// A separate, explicitly installed trigger keeps existing INSERT/UPDATE setups and their permissions unchanged.
export function postgresDeleteSql(
  schema: string,
  table: string,
  key: string,
  columns: string[],
  view?: string,
  viewKey?: string,
): string {
  const store = identifier(schema) + '.' + DELETE_EVENTS;
  const fn = identifier(schema) + '.nocobase_capture_delete';
  const capture = block(
    'capture',
    `DECLARE
  ns constant text := ${literal(schema)};
  event uuid;
  snapshot jsonb;
BEGIN
  IF TG_WHEN = 'BEFORE' THEN
    -- The source row is still visible to its view. A later BEFORE trigger may cancel this deletion.
    DELETE FROM ${store}
      WHERE NOT confirmed AND xid = txid_current() AND relation = TG_RELID
        AND row_tid = OLD.ctid AND target_name = TG_ARGV[2];
    -- Preserve the view key type for indexed lookups. A non-unique key raises a cardinality error.
    EXECUTE format('SELECT (SELECT to_jsonb(v) FROM %I.%I AS v
                     WHERE v.%I = (jsonb_populate_record(NULL::%I.%I, jsonb_build_object(%L, $1))).%I)',
                   ns, TG_ARGV[2], TG_ARGV[3], ns, TG_ARGV[2], TG_ARGV[3], TG_ARGV[3])
      INTO snapshot USING to_jsonb(OLD) -> TG_ARGV[1];
    IF snapshot IS NULL THEN RETURN OLD; END IF;
  ELSIF TG_ARGV[0] = TG_ARGV[2] THEN
    snapshot := to_jsonb(OLD);
  END IF;

  IF snapshot IS NOT NULL THEN
    SELECT jsonb_object_agg(key, value) INTO snapshot FROM jsonb_each(snapshot)
      WHERE TG_ARGV[4]::jsonb ? key;
    IF TG_WHEN = 'BEFORE' THEN
      INSERT INTO ${store}
        (source_name, source_key, target_name, target_key, body, confirmed, xid, relation, row_tid)
      VALUES (TG_ARGV[0], TG_ARGV[1], TG_ARGV[2], TG_ARGV[3], snapshot, false, txid_current(), TG_RELID, OLD.ctid);
      RETURN OLD;
    END IF;
    INSERT INTO ${store} (source_name, source_key, target_name, target_key, body)
      VALUES (TG_ARGV[0], TG_ARGV[1], TG_ARGV[2], TG_ARGV[3], snapshot)
      RETURNING event_id INTO event;
  ELSE
    UPDATE ${store} SET confirmed = true, created_at = clock_timestamp()
      WHERE NOT confirmed AND xid = txid_current() AND relation = TG_RELID
        AND row_tid = OLD.ctid AND target_name = TG_ARGV[2]
      RETURNING event_id INTO event;
  END IF;

  DELETE FROM ${store} WHERE event_id IN (
    SELECT event_id FROM ${store}
    WHERE created_at < statement_timestamp() - interval '1 hour'
    ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED
  );
  IF event IS NOT NULL THEN
    PERFORM pg_notify('${POSTGRES_CHANNEL}', jsonb_build_object(
      'eventId', event, 'schema', ns, 'table', TG_ARGV[0],
      'target', TG_ARGV[2], 'operation', 'DELETE'
    )::text);
  END IF;
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'NocoBase DELETE notification failed on %.% (%)', TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE;
  RETURN OLD;
END;`,
  );

  const setup = block(
    'setup',
    `DECLARE
  ns text := ${literal(schema)};
  src text := ${literal(table)};
  src_key text := ${literal(key)};
  dest text := ${literal(view || table)};
  dest_key text := ${literal(viewKey || key)};
  marker text := '${DELETE_MARKER}';
  source_oid oid;
  dest_oid oid;
  allowed text;
  store_oid oid;
  fn_oid oid;
  timing text;
  trigger_name text;
  existing record;
  installed boolean := false;
BEGIN
  SET LOCAL search_path = pg_catalog, pg_temp;
  source_oid := to_regclass(format('%I.%I', ns, src));
  dest_oid := to_regclass(format('%I.%I', ns, dest));
  IF NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.oid = source_oid AND c.relkind IN ('r', 'p')
      AND a.attname = src_key AND a.attnum > 0 AND NOT a.attisdropped
  ) OR (src <> dest AND NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.oid = dest_oid AND c.relkind = 'v'
      AND a.attname = dest_key AND a.attnum > 0 AND NOT a.attisdropped
  )) THEN
    RAISE EXCEPTION 'Expected a source table and an optional ordinary view with the specified keys';
  END IF;

  IF NOT has_table_privilege(dest_oid, 'SELECT') OR EXISTS (
    SELECT FROM pg_class WHERE oid = dest_oid AND relrowsecurity
  ) THEN
    RAISE EXCEPTION 'DELETE capture requires full read access to its target' USING ERRCODE = 'NB401';
  END IF;
  -- Freeze the set of visible physical columns at installation. New or hidden columns must not leak into snapshots.
  SELECT jsonb_agg(attname ORDER BY attnum)::text INTO allowed FROM pg_attribute
    WHERE attrelid = dest_oid AND attnum > 0 AND NOT attisdropped
      AND ${literal(JSON.stringify(columns))}::jsonb ? attname::text;
  IF allowed IS NULL THEN RAISE EXCEPTION 'No visible columns selected for DELETE capture'; END IF;

  store_oid := to_regclass(format('%I.nocobase_delete_events', ns));
  IF store_oid IS NULL THEN
    CREATE TABLE ${store} (
      event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      source_name text NOT NULL, source_key text NOT NULL,
      target_name text NOT NULL, target_key text NOT NULL,
      body jsonb NOT NULL, confirmed boolean NOT NULL DEFAULT true,
      xid bigint, relation oid, row_tid tid
    );
    REVOKE ALL ON ${store} FROM PUBLIC;
    CREATE INDEX ON ${store} (created_at);
    CREATE INDEX ON ${store} (xid, relation, row_tid, target_name) WHERE NOT confirmed;
    COMMENT ON TABLE ${store} IS '${DELETE_MARKER}';
  ELSIF NOT EXISTS (SELECT FROM pg_class WHERE oid = store_oid AND relkind = 'r'
    AND relowner = current_user::regrole AND obj_description(oid, 'pg_class') = marker) THEN
    RAISE EXCEPTION 'Conflicting NocoBase delete event table' USING ERRCODE = '42710';
  END IF;

  fn_oid := to_regprocedure(format('%I.nocobase_capture_delete()', ns));
  IF fn_oid IS NULL THEN
    CREATE FUNCTION ${fn}() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS ${capture};
    REVOKE ALL ON FUNCTION ${fn}() FROM PUBLIC;
    COMMENT ON FUNCTION ${fn}() IS '${DELETE_MARKER}';
    fn_oid := to_regprocedure(format('%I.nocobase_capture_delete()', ns));
  ELSIF NOT EXISTS (SELECT FROM pg_proc WHERE oid = fn_oid AND prorettype = 'trigger'::regtype
    AND proowner = current_user::regrole AND obj_description(oid, 'pg_proc') = marker) THEN
    RAISE EXCEPTION 'Conflicting NocoBase delete function' USING ERRCODE = '42710';
  END IF;

  FOREACH timing IN ARRAY ARRAY['BEFORE', 'AFTER'] LOOP
    CONTINUE WHEN timing = 'BEFORE' AND src = dest;
    trigger_name := 'nocobase_delete_' || lower(timing) || CASE WHEN src = dest THEN '' ELSE '_' || md5(dest) END;
    SELECT * INTO existing FROM pg_trigger WHERE tgrelid = source_oid AND tgname = trigger_name;
    IF NOT FOUND THEN
      EXECUTE format('CREATE TRIGGER %I %s DELETE ON %I.%I FOR EACH ROW EXECUTE FUNCTION %I.nocobase_capture_delete(%L,%L,%L,%L,%L)',
                     trigger_name, timing, ns, src, ns, src, src_key, dest, dest_key, allowed);
      EXECUTE format('COMMENT ON TRIGGER %I ON %I.%I IS %L', trigger_name, ns, src, marker);
      installed := true;
    ELSIF existing.tgfoid <> fn_oid OR existing.tgenabled NOT IN ('O','A') OR existing.tgqual IS NOT NULL
      OR existing.tgtype <> (CASE WHEN timing = 'BEFORE' THEN 11 ELSE 9 END)
      OR obj_description(existing.oid, 'pg_trigger') IS DISTINCT FROM marker
      OR existing.tgargs <> (SELECT string_agg(convert_to(arg, getdatabaseencoding()) || decode('00','hex'), ''::bytea ORDER BY ord)
        FROM unnest(ARRAY[src,src_key,dest,dest_key,allowed]) WITH ORDINALITY AS args(arg,ord)) THEN
      RAISE EXCEPTION 'Conflicting NocoBase delete trigger' USING ERRCODE = '42710';
    END IF;
  END LOOP;
  PERFORM set_config('nocobase.delete_setup_created', installed::text, true);
END;`,
  );
  return `DO ${setup};`;
}
