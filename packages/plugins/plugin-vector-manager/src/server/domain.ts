/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { parseDocument } from 'yaml';
import { compilePipelineSpecToYaml, PipelineSpec, validatePipelineSpec } from '../shared/pipeline';

export const MAX_INGEST_BYTES = 1024 * 1024;
export const MAX_INGEST_EVENTS = 100;
export const MAX_YAML_BYTES = 65536;
export const DEFAULT_CONNECTION_ID = 'default';
export const DEFAULT_ENVIRONMENT = 'production';
export const CONNECTION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;
export const ENVIRONMENT_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'unknown'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export class VectorManagerError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeConnectionId(raw: unknown, fallback = DEFAULT_CONNECTION_ID): string {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') throw new VectorManagerError(400, 'Invalid connection ID');
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return fallback;
  if (!CONNECTION_ID_PATTERN.test(trimmed)) {
    throw new VectorManagerError(400, 'Invalid connection ID');
  }
  return trimmed;
}

export function normalizeEnvironmentName(raw: unknown, fallback = DEFAULT_ENVIRONMENT): string {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') throw new VectorManagerError(400, 'Invalid environment name');
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return fallback;
  if (!ENVIRONMENT_PATTERN.test(trimmed)) {
    throw new VectorManagerError(400, 'Invalid environment name');
  }
  return trimmed;
}

export function tokenDigest(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function authorizedBearer(header: unknown, expectedToken: string | null | undefined): boolean {
  if (!expectedToken || expectedToken.length < 32 || typeof header !== 'string') return false;
  const actual = Buffer.from(header, 'utf8');
  const expected = Buffer.from(`Bearer ${expectedToken}`, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const SECRET_KEY_PATTERN = /password|passwd|secret|token|authorization|cookie|api[-_]?key|credential/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redact(item, depth + 1));
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 100)
        .map(([key, item]) => [key, SECRET_KEY_PATTERN.test(key) ? '[REDACTED]' : redact(item, depth + 1)]),
    );
  }
  if (typeof value !== 'string') return value;
  return value
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(
      /((?:password|passwd|secret|token|authorization|cookie|api[-_]?key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .split('\u0000')
    .join('')
    .slice(0, 32768);
}

export interface NormalizedLogEvent {
  eventId: string;
  timestamp: Date;
  receivedAt: Date;
  container: string;
  service: string;
  level: LogLevel;
  stream: 'stdout' | 'stderr';
  message: string;
  metadata: Record<string, string>;
}

const NUMERIC_LEVELS: Record<number, LogLevel> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

function shortText(value: unknown, maxLength = 256): string {
  if (value === undefined || value === null || value === '') return '';
  return String(redact(String(value))).slice(0, maxLength);
}

function inferServiceFromFile(filePath: unknown): string {
  if (typeof filePath !== 'string' || !filePath) return '';
  const segments = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (segments.length >= 2) {
    const parent = segments[segments.length - 2];
    if (parent && parent !== 'logs') return parent;
  }
  const base = segments[segments.length - 1] || '';
  return base.replace(/[_-]\d{4}-\d{2}-\d{2}.*$/, '').replace(/\.log$/i, '');
}

function isSelfIngestLoopEvent(rawMessage: string, parsed: Record<string, unknown>): boolean {
  if (parsed.module === 'vectorManager' && parsed.submodule === 'ingestLogs') return true;
  const pathValue = typeof parsed.path === 'string' ? parsed.path : '';
  if (
    pathValue.includes('vectorManager:ingestLogs') ||
    pathValue.includes('vectorManager:agentConfig') ||
    pathValue.includes('vectorManager:agentHeartbeat')
  ) {
    return true;
  }
  return /(?:request\s+(?:POST|GET)|response|"(?:POST|GET))\s+[^\n"]*vectorManager:(?:ingestLogs|agentConfig|agentHeartbeat)\b/i.test(
    rawMessage,
  );
}

export function normalizeEvent(event: unknown, now = new Date()): NormalizedLogEvent | null {
  if (!isPlainObject(event)) throw new VectorManagerError(400, 'Invalid log event');
  const rawMessage = typeof event.message === 'string' ? event.message : JSON.stringify(event.message ?? '');
  let parsedRaw: unknown = null;
  try {
    parsedRaw = JSON.parse(rawMessage);
  } catch {
    parsedRaw = null;
  }
  const parsed = isPlainObject(parsedRaw) ? parsedRaw : {};
  if (isSelfIngestLoopEvent(rawMessage, parsed)) return null;

  const numericCandidate = typeof parsed.level === 'number' ? NUMERIC_LEVELS[parsed.level] : undefined;
  let levelCandidate = String(numericCandidate || parsed.level || event.level || '').toLowerCase();
  if (levelCandidate === 'warning') levelCandidate = 'warn';
  if (!LOG_LEVELS.includes(levelCandidate as LogLevel)) {
    const matched =
      rawMessage.match(/\b(fatal|error|warn(?:ing)?|info|debug|trace)\b/i)?.[1]?.toLowerCase() || 'unknown';
    levelCandidate = matched === 'warning' ? 'warn' : matched;
  }
  const level: LogLevel = LOG_LEVELS.includes(levelCandidate as LogLevel) ? (levelCandidate as LogLevel) : 'unknown';

  const rawTime = event.timestamp ?? parsed.timestamp ?? parsed.time;
  const parsedDate = rawTime !== undefined && rawTime !== null ? new Date(String(rawTime)) : now;
  const timestamp = Number.isFinite(parsedDate.getTime()) ? parsedDate : now;

  const label = isPlainObject(event.label) ? event.label : {};
  const service =
    shortText(label['com.docker.compose.service']) ||
    shortText(event.service) ||
    shortText(parsed.app) ||
    shortText(event.container_name) ||
    shortText(inferServiceFromFile(event.file)) ||
    'nocobase';

  const eventId =
    typeof event.event_id === 'string' && /^[a-f0-9]{64}$/i.test(event.event_id)
      ? event.event_id.toLowerCase()
      : createHash('sha256').update(JSON.stringify(event)).digest('hex');

  const metadataEntries: Array<[string, string]> = [
    ['containerId', shortText(event.container_id)],
    ['image', shortText(event.image)],
    ['file', shortText(event.file)],
    ['host', shortText(event.host)],
    ['requestId', shortText(parsed.reqId ?? parsed.requestId)],
    ['logger', shortText(parsed.logger ?? parsed.module)],
  ];
  const metadata = Object.fromEntries(metadataEntries.filter(([, val]) => val !== ''));

  return {
    eventId,
    timestamp,
    receivedAt: now,
    container: shortText(event.container_name || event.host),
    service,
    level,
    stream: event.stream === 'stderr' ? 'stderr' : 'stdout',
    message: isPlainObject(parsedRaw)
      ? JSON.stringify(redact(parsedRaw)).slice(0, 32768)
      : shortText(rawMessage, 32768),
    metadata,
  };
}

function parseJsonItem(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw new VectorManagerError(400, 'Invalid JSON');
  }
}

export function parseIngestPayload(
  rawBody: string,
  now = new Date(),
): {
  accepted: number;
  events: NormalizedLogEvent[];
} {
  const trimmed = rawBody.trim();
  if (!trimmed) throw new VectorManagerError(400, 'Invalid batch');
  const rawItems: unknown = trimmed.startsWith('[')
    ? parseJsonItem(trimmed)
    : trimmed
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map(parseJsonItem);

  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > MAX_INGEST_EVENTS) {
    throw new VectorManagerError(400, 'Invalid batch');
  }

  const deduped = new Map<string, NormalizedLogEvent>();
  for (const item of rawItems) {
    const normalized = normalizeEvent(item, now);
    if (normalized && !deduped.has(normalized.eventId)) {
      deduped.set(normalized.eventId, normalized);
    }
  }
  return { accepted: rawItems.length, events: [...deduped.values()] };
}

export interface ParsedLogQuery {
  from: Date;
  to: Date;
  limit: number;
  cursor: string;
  level: string;
  service: string;
  q: string;
  connectionId: string;
  environment: string;
}

export function parseLogQuery(params: Record<string, unknown>, now = new Date()): ParsedLogQuery {
  for (const key of ['from', 'to', 'level', 'service', 'q', 'limit', 'cursor', 'connectionId', 'environment']) {
    const val = params[key];
    if (val !== undefined && val !== '' && typeof val !== 'string' && typeof val !== 'number') {
      throw new VectorManagerError(400, 'Invalid log filter');
    }
  }
  const fromRaw = params.from !== undefined && params.from !== '' ? String(params.from) : '';
  const toRaw = params.to !== undefined && params.to !== '' ? String(params.to) : '';
  const from = fromRaw ? new Date(fromRaw) : new Date(now.getTime() - 86400000);
  const to = toRaw ? new Date(toRaw) : now;
  if (
    !Number.isFinite(from.getTime()) ||
    !Number.isFinite(to.getTime()) ||
    from.getTime() > to.getTime() ||
    to.getTime() - from.getTime() > 31 * 86400000
  ) {
    throw new VectorManagerError(400, 'Invalid time range');
  }
  const limit = params.limit !== undefined && params.limit !== '' ? Number(params.limit) : 50;
  const cursor = params.cursor !== undefined && params.cursor !== '' ? String(params.cursor) : '';
  const level = params.level !== undefined && params.level !== '' ? String(params.level) : '';
  const service = params.service !== undefined && params.service !== '' ? String(params.service) : '';
  const q = params.q !== undefined && params.q !== '' ? String(params.q) : '';
  const connectionId =
    params.connectionId !== undefined && params.connectionId !== ''
      ? normalizeConnectionId(params.connectionId, '')
      : '';
  const environment =
    params.environment !== undefined && params.environment !== ''
      ? normalizeEnvironmentName(params.environment, '')
      : '';

  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    (cursor && (!/^[1-9]\d{0,18}$/.test(cursor) || BigInt(cursor) > 9223372036854775807n))
  ) {
    throw new VectorManagerError(400, 'Invalid pagination');
  }
  if ((level && !LOG_LEVELS.includes(level as LogLevel)) || service.length > 256 || q.length > 256) {
    throw new VectorManagerError(400, 'Invalid log filter');
  }
  return { from, to, limit, cursor, level, service, q, connectionId, environment };
}

export interface MetricSample {
  name: string;
  component: string;
  value: number;
}

const WANTED_METRIC =
  /^(?:vector_)?(?:component_(?:received_events_total|sent_events_total|errors_total|discarded_events_total)|buffer_(?:events|byte_size|discarded_events_total)|uptime_seconds)$/;

export function parseMetrics(text: string): MetricSample[] {
  const samples = text
    .split('\n')
    .flatMap((line) => {
      const match = line.match(/^([a-zA-Z_:][\w:]*)(\{[^\n]*\})?\s+([\d.eE+-]+)(?:\s|$)/);
      if (!match || !WANTED_METRIC.test(match[1]) || !Number.isFinite(Number(match[3]))) return [];
      const component = match[2]?.match(/component_id="([^"\\]*)"/)?.[1] || '';
      return [{ name: match[1], component, value: Number(match[3]) }];
    })
    .slice(0, 200);
  const grouped = new Map<string, MetricSample>();
  for (const sample of samples) {
    const key = `${sample.name}:${sample.component}`;
    const previous = grouped.get(key);
    if (previous) previous.value += sample.value;
    else grouped.set(key, { ...sample });
  }
  return [...grouped.values()];
}

export function configHash(yaml: string): string {
  return createHash('sha256').update(yaml, 'utf8').digest('hex');
}

const CREDENTIAL_FIELD_NAME =
  /^(?:token|password|passwd|secret|api[-_]?key|credential|private[-_]?key|access[-_]?key|access[-_]?key[-_]?id|secret[-_]?access[-_]?key|secret[-_]?key|authorization)$/i;
const SAFE_SECRET_REFERENCE = /^(?:SECRET\[[A-Za-z0-9_.-]+\]|\$\{[A-Za-z0-9_]+(?:(?::-|:\?)[^}]*)?\})$/;

function containsLiteralSecret(value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (Array.isArray(value)) return value.some((item) => containsLiteralSecret(item, depth + 1));
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (CREDENTIAL_FIELD_NAME.test(key) && typeof item === 'string' && item.trim() !== '') {
        const trimmed = item.trim();
        const normalizedBearer = trimmed.replace(/^(?:Bearer|Basic)\s+/i, '');
        if (!SAFE_SECRET_REFERENCE.test(trimmed) && !SAFE_SECRET_REFERENCE.test(normalizedBearer)) {
          return true;
        }
      }
      if (containsLiteralSecret(item, depth + 1)) return true;
    }
    return false;
  }
  if (typeof value === 'string') {
    const authMatch = value.match(/\b(?:Bearer|Basic)\s+([^\s"']+)/i);
    if (authMatch && !SAFE_SECRET_REFERENCE.test(authMatch[1])) return true;
    const urlCredMatch = value.match(/https?:\/\/([^\s/@]+:[^\s/@]+)@/i);
    if (urlCredMatch && !urlCredMatch[1].includes('SECRET[') && !urlCredMatch[1].includes('${')) return true;
  }
  return false;
}

export function validateYamlSyntax(
  yaml: unknown,
  options: { checkSecrets?: boolean } = { checkSecrets: true },
): { valid: true; hash: string } {
  if (typeof yaml !== 'string' || !yaml.trim() || Buffer.byteLength(yaml, 'utf8') > MAX_YAML_BYTES) {
    throw new VectorManagerError(400, 'Invalid configuration size');
  }
  const document = parseDocument(yaml, { maxAliasCount: 0, prettyErrors: true });
  if (document.errors.length > 0) {
    throw new VectorManagerError(400, 'Invalid YAML syntax');
  }
  let parsed: unknown;
  try {
    parsed = document.toJSON();
  } catch {
    throw new VectorManagerError(400, 'Invalid YAML syntax');
  }
  if (!isPlainObject(parsed)) {
    throw new VectorManagerError(400, 'Invalid YAML syntax');
  }
  for (const section of ['sources', 'transforms', 'sinks']) {
    if (section in parsed && parsed[section] !== undefined && !isPlainObject(parsed[section])) {
      throw new VectorManagerError(400, 'Invalid YAML syntax');
    }
  }
  if (options.checkSecrets !== false && containsLiteralSecret(parsed)) {
    throw new VectorManagerError(400, 'Literal secrets are not allowed in YAML');
  }
  if (isPlainObject(parsed.sinks)) {
    for (const sink of Object.values(parsed.sinks)) {
      if (!isPlainObject(sink) || sink.type !== 'http') continue;
      const uri = typeof sink.uri === 'string' ? sink.uri : '';
      if (!uri.includes('vectorManager:ingestLogs')) continue;
      if (isPlainObject(sink.batch)) {
        const maxEvents = sink.batch.max_events;
        const maxBytes = sink.batch.max_bytes;
        if (
          (maxEvents !== undefined &&
            (!Number.isInteger(maxEvents) || Number(maxEvents) < 1 || Number(maxEvents) > MAX_INGEST_EVENTS)) ||
          (maxBytes !== undefined &&
            (!Number.isInteger(maxBytes) || Number(maxBytes) < 1 || Number(maxBytes) > MAX_INGEST_BYTES))
        ) {
          throw new VectorManagerError(400, 'Batch exceeds ingestion limits');
        }
      }
    }
  }
  return { valid: true, hash: configHash(yaml) };
}

export function compileAndValidatePipeline(rawSpec: unknown): {
  spec: PipelineSpec;
  yaml: string;
  hash: string;
} {
  let spec: PipelineSpec;
  let yaml: string;
  try {
    spec = validatePipelineSpec(rawSpec);
    yaml = compilePipelineSpecToYaml(spec);
  } catch (error) {
    throw new VectorManagerError(400, error instanceof Error ? error.message : 'Invalid pipeline specification');
  }
  const { hash } = validateYamlSyntax(yaml);
  return { spec, yaml, hash };
}

export const DEFAULT_VECTOR_YAML = `data_dir: /var/lib/vector

secret:
  local:
    type: directory
    path: /run/secrets
    remove_trailing_whitespace: true

api:
  enabled: true
  address: 0.0.0.0:8686

sources:
  nocobase_files:
    type: file
    include:
      - /var/log/nocobase/logs/**/*.log
    read_from: end
  internal_metrics:
    type: internal_metrics
    scrape_interval_secs: 10

transforms:
  drop_ingest_loop:
    type: filter
    inputs: [nocobase_files]
    condition: '!contains(string(.message) ?? "", "vectorManager:ingestLogs")'
  log_envelope:
    type: remap
    inputs: [drop_ingest_loop]
    source: |
      .event_id = sha2(encode_json([.file, .timestamp, .message]))
      .message = truncate(string!(.message), limit: 32768)

sinks:
  nocobase_http:
    type: http
    inputs: [log_envelope]
    uri: http://nginx/api/vectorManager:ingestLogs
    method: post
    auth:
      strategy: bearer
      token: SECRET[local.vector_ingest]
    encoding:
      codec: json
    framing:
      method: newline_delimited
    compression: none
    batch:
      max_events: 100
      max_bytes: 262144
      timeout_secs: 1
    buffer:
      type: disk
      max_size: 536870912
      when_full: block
    healthcheck:
      enabled: false
    request:
      concurrency: 2
      timeout_secs: 30
  prometheus:
    type: prometheus_exporter
    inputs: [internal_metrics]
    address: 0.0.0.0:9598
`;
