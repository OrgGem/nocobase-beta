// SPDX-License-Identifier: Apache-2.0

export type DateRangeValue = [unknown, unknown] | null;

export function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

export function odataString(value: string): string {
  return `'${escapeODataString(value)}'`;
}

export function combineFilters(
  filters: Array<string | undefined | null | false>,
  operator = 'and',
): string | undefined {
  const compact = filters.filter(Boolean) as string[];
  return compact.length ? compact.map((filter) => `(${filter})`).join(` ${operator} `) : undefined;
}

export function containsFilter(field: string, value?: string): string | undefined {
  const text = value?.trim();
  return text ? `contains(${field}, ${odataString(text)})` : undefined;
}

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value.trim());
}

export function equalsFilter(field: string, value?: string | number | boolean | null): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return `${field} eq ${typeof value === 'string' ? odataString(value) : String(value)}`;
}

export function inFilter(field: string, values?: Array<string | number>): string | undefined {
  if (!values || values.length === 0) return undefined;
  const clauses = values.map((val) => equalsFilter(field, val)).filter((clause): clause is string => Boolean(clause));
  if (!clauses.length) return undefined;
  return clauses.length === 1 ? clauses[0] : combineFilters(clauses, 'or');
}

export function formatDuration(start?: string | null, end?: string | null, isRunning = false): string {
  if (!start) return '-';
  const startMs = Date.parse(start);
  if (Number.isNaN(startMs)) return '-';
  const endMs = end ? Date.parse(end) : isRunning ? Date.now() : Number.NaN;
  if (Number.isNaN(endMs)) return '-';
  const totalSec = Math.max(0, Math.round((endMs - startMs) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

export function guidEqualsFilter(field: string, value?: string | null): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  return `${field} eq ${isUuid(text) ? text : odataString(text)}`;
}

export function dateToOData(value: unknown): string | undefined {
  if (!value) return undefined;
  if (value instanceof Date) return value.toISOString();

  if (typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }

  const candidate = value as { toDate?: () => Date; toISOString?: () => string };
  if (candidate.toDate) return candidate.toDate().toISOString();
  if (candidate.toISOString) return candidate.toISOString();
  return undefined;
}

export function dateRangeFilter(field: string, range?: DateRangeValue): string | undefined {
  if (!range) return undefined;
  const [from, to] = range;
  return combineFilters([
    dateToOData(from) ? `${field} ge ${dateToOData(from)}` : undefined,
    dateToOData(to) ? `${field} le ${dateToOData(to)}` : undefined,
  ]);
}

export function textAnyFilter(fields: string[], value?: string): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  return combineFilters(
    fields.map((field) => containsFilter(field, text)),
    'or',
  );
}
