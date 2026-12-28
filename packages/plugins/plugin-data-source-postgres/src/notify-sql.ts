/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { POSTGRES_CHANNEL } from './constants';

export const POSTGRES_NOTIFY_MARKER = 'plugin-data-source-postgres:notify:v2';

export function identifier(value: string) {
  return '"' + value.replace(/"/g, '""') + '"';
}

/** Only the manually reviewed SQL preview may replace a pre-existing function or trigger. */
export function postgresNotifySql(
  schema: string,
  table: string,
  key: string,
  mode: 'replace' | 'create' | 'triggerOnly' = 'replace',
): string {
  const fn = identifier(schema) + '.nocobase_notify_change';
  const source = identifier(schema) + '.' + identifier(table);
  const column = key.replace(/\\/g, '\\\\').replace(/'/g, "''");
  const create = mode === 'replace' ? 'CREATE OR REPLACE' : 'CREATE';
  const trigger = `${create} TRIGGER nocobase_notify_change
AFTER INSERT OR UPDATE ON ${source}
FOR EACH ROW EXECUTE FUNCTION ${fn}(E'${column}');
COMMENT ON TRIGGER nocobase_notify_change ON ${source} IS '${POSTGRES_NOTIFY_MARKER}';`;
  if (mode === 'triggerOnly') return trigger;
  return `${create} FUNCTION ${fn}() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $notify$
DECLARE
  new_row jsonb := to_jsonb(NEW);
  old_row jsonb;
  changed text[];
  payload jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    old_row := to_jsonb(OLD);
    SELECT ARRAY(
      SELECT k FROM jsonb_object_keys(new_row) AS columns(k)
      WHERE new_row -> k IS DISTINCT FROM old_row -> k
    ) INTO changed;
  END IF;
  payload := jsonb_build_object(
    'eventId', gen_random_uuid(),
    'schema', TG_TABLE_SCHEMA,
    'table', TG_TABLE_NAME,
    'operation', TG_OP,
    'id', new_row ->> TG_ARGV[0]
  );
  IF changed IS NOT NULL THEN
    payload := payload || jsonb_build_object('changed', changed);
    IF octet_length(payload::text) >= 8000 THEN
      payload := payload - 'changed';
    END IF;
  END IF;
  IF octet_length(payload::text) < 8000 THEN
    PERFORM pg_notify('${POSTGRES_CHANNEL}', payload::text);
  END IF;
  RETURN NEW;
END;
$notify$;
COMMENT ON FUNCTION ${fn}() IS '${POSTGRES_NOTIFY_MARKER}';

${trigger}`;
}
