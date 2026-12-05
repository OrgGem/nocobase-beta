import { createHash, timingSafeEqual } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

export function authorized(header, token) {
  if (!token || token.length < 32 || typeof header !== 'string') return false;
  const actual = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const secretKey = /password|passwd|secret|token|authorization|cookie|api[-_]?key|credential/i;

export function redact(value, depth = 0) {
  if (depth > 12) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redact(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 100)
        .map(([key, item]) => [key, secretKey.test(key) ? '[REDACTED]' : redact(item, depth + 1)]),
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

export const levels = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'unknown'];

export function normalizeEvent(event, now = new Date()) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new HttpError(400, 'Invalid log event');
  const rawMessage = typeof event.message === 'string' ? event.message : JSON.stringify(event.message ?? '');
  let parsed;
  try {
    parsed = JSON.parse(rawMessage);
  } catch {
    parsed = null;
  }
  const object = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const numericLevels = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' };
  let level = String(numericLevels[object.level] || object.level || event.level || '').toLowerCase();
  if (level === 'warning') level = 'warn';
  if (!levels.includes(level)) {
    level = rawMessage.match(/\b(fatal|error|warn(?:ing)?|info|debug|trace)\b/i)?.[1]?.toLowerCase() || 'unknown';
    if (level === 'warning') level = 'warn';
  }
  const timestamp = new Date(event.timestamp || now);
  const label = event.label && typeof event.label === 'object' ? event.label : {};
  const text = (value, length = 256) => String(redact(String(value ?? ''))).slice(0, length);
  return {
    event_id: /^[a-f0-9]{64}$/.test(event.event_id || '')
      ? event.event_id
      : createHash('sha256').update(JSON.stringify(event)).digest('hex'),
    timestamp: Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : now.toISOString(),
    container: text(event.container_name),
    service: text(label['com.docker.compose.service'] || event.container_name),
    level,
    stream: event.stream === 'stderr' ? 'stderr' : 'stdout',
    message: object === parsed ? JSON.stringify(redact(object)).slice(0, 32768) : text(rawMessage, 32768),
    metadata: {
      containerId: text(event.container_id),
      image: text(event.image),
      requestId: text(object.reqId || object.requestId),
      logger: text(object.logger || object.module),
    },
  };
}

export function parseLogQuery(params, now = new Date()) {
  const from = new Date(params.get('from') || now.getTime() - 86400000);
  const to = new Date(params.get('to') || now);
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from > to || to - from > 31 * 86400000) {
    throw new HttpError(400, 'Invalid time range');
  }
  const limit = Number(params.get('limit') || 50);
  const cursor = params.get('cursor') || '';
  const level = params.get('level') || '';
  const service = params.get('service') || '';
  const q = params.get('q') || '';
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    (cursor && (!/^[1-9]\d{0,18}$/.test(cursor) || BigInt(cursor) > 9223372036854775807n))
  ) {
    throw new HttpError(400, 'Invalid pagination');
  }
  if ((level && !levels.includes(level)) || service.length > 256 || q.length > 256) {
    throw new HttpError(400, 'Invalid log filter');
  }
  return { from: from.toISOString(), to: to.toISOString(), limit, cursor, level, service, q };
}

export function buildLogQuery(query) {
  const values = [query.from, query.to];
  const clauses = ['timestamp >= $1', 'timestamp <= $2'];
  function add(clause, value) {
    values.push(value);
    clauses.push(clause.replace('?', `$${values.length}`));
  }
  if (query.cursor) add('id < ?::bigint', query.cursor);
  if (query.level) add('level = ?', query.level);
  if (query.service) add('service = ?', query.service);
  if (query.q) add('strpos(lower(message), lower(?)) > 0', query.q);
  values.push(query.limit + 1);
  return {
    text: `SELECT id::text, timestamp, received_at, container, service, level, stream, message, metadata
      FROM vector_logs WHERE ${clauses.join(' AND ')} ORDER BY vector_logs.id DESC LIMIT $${values.length}`,
    values,
  };
}

export function validateControl(body) {
  if (!body || !['start', 'stop', 'restart'].includes(body.operation)) throw new HttpError(400, 'Invalid operation');
  if (typeof body.requestId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.requestId)) {
    throw new HttpError(400, 'Invalid request ID');
  }
  if (typeof body.actor !== 'string' || !body.actor.trim() || body.actor.length > 128) {
    throw new HttpError(400, 'Invalid actor');
  }
  return { operation: body.operation, requestId: body.requestId, actor: body.actor };
}

export function parseMetrics(text) {
  const wanted =
    /^(?:vector_)?(?:component_(?:received_events_total|sent_events_total|errors_total|discarded_events_total)|buffer_(?:events|byte_size|discarded_events_total)|uptime_seconds)$/;
  const samples = text
    .split('\n')
    .flatMap((line) => {
      const match = line.match(/^([a-zA-Z_:][\w:]*)(\{[^\n]*\})?\s+([\d.eE+-]+)(?:\s|$)/);
      if (!match || !wanted.test(match[1]) || !Number.isFinite(Number(match[3]))) return [];
      const component = match[2]?.match(/component_id="([^"\\]*)"/)?.[1] || '';
      return [{ name: match[1], component, value: Number(match[3]) }];
    })
    .slice(0, 200);
  const grouped = new Map();
  for (const sample of samples) {
    const key = `${sample.name}:${sample.component}`;
    const previous = grouped.get(key);
    if (previous) previous.value += sample.value;
    else grouped.set(key, sample);
  }
  return [...grouped.values()];
}
