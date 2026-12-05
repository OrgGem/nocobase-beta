import { createServer } from 'node:http';
import {
  authorized,
  buildLogQuery,
  HttpError,
  normalizeEvent,
  parseLogQuery,
  parseMetrics,
  validateControl,
} from './domain.mjs';

async function readBody(req) {
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') {
    throw new HttpError(415, 'Unsupported encoding');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(body) {
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

export function createApi({
  db,
  docker,
  configuration,
  managerToken,
  ingestToken,
  retentionDays,
  sourceProject,
  fetcher = fetch,
}) {
  let controlling = false;
  async function route(req) {
    const url = new URL(req.url, 'http://controller');
    if (url.pathname === '/health' && req.method === 'GET') {
      await db.query('SELECT 1');
      return { ok: true };
    }
    const ingest = url.pathname === '/ingest';
    if (!authorized(req.headers.authorization, ingest ? ingestToken : managerToken)) {
      throw new HttpError(401, 'Unauthorized');
    }
    if (ingest && req.method === 'POST') {
      const text = (await readBody(req)).trim();
      const parsed = text.startsWith('[') ? parseJson(text) : text.split('\n').filter(Boolean).map(parseJson);
      if (!Array.isArray(parsed) || !parsed.length || parsed.length > 100) throw new HttpError(400, 'Invalid batch');
      const records = parsed.map((event) => normalizeEvent(event));
      // One statement is atomic. Do not acknowledge until Postgres has committed.
      const result = await db.query(
        `INSERT INTO vector_logs (event_id, timestamp, container, service, level, stream, message, metadata)
         SELECT event_id, timestamp, container, service, level, stream, message, metadata
         FROM jsonb_to_recordset($1::jsonb) AS x(event_id text, timestamp timestamptz, container text,
           service text, level text, stream text, message text, metadata jsonb)
         ON CONFLICT (event_id) DO NOTHING`,
        [JSON.stringify(records)],
      );
      return { accepted: records.length, inserted: result.rowCount };
    }
    if (url.pathname === '/logs' && req.method === 'GET') {
      const query = parseLogQuery(url.searchParams);
      const result = await db.query(buildLogQuery(query));
      const rows = result.rows.slice(0, query.limit);
      return { rows, nextCursor: result.rows.length > query.limit ? rows.at(-1).id : null };
    }
    if (url.pathname === '/audit' && req.method === 'GET') {
      const result = await db.query('SELECT * FROM vector_control_audit ORDER BY created_at DESC LIMIT 100');
      return { rows: result.rows };
    }
    if (url.pathname === '/overview' && req.method === 'GET') {
      const [container, health, metrics, summary] = await Promise.allSettled([
        docker.status(),
        fetcher('http://vector:8686/health', { signal: AbortSignal.timeout(3000) }).then((response) => response.ok),
        fetcher('http://vector:9598/metrics', { signal: AbortSignal.timeout(3000) }).then(async (response) => {
          if (!response.ok) throw new Error('Metrics unavailable');
          return parseMetrics(await response.text());
        }),
        db.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE level IN ('error','fatal'))::int AS errors,
          max(timestamp) AS latest FROM vector_logs WHERE timestamp >= now() - interval '24 hours'`),
      ]);
      if (summary.status !== 'fulfilled') throw new HttpError(503, 'Log database unavailable');
      const size = await db.query('SELECT pg_database_size(current_database())::text AS bytes');
      return {
        container: container.status === 'fulfilled' ? container.value : null,
        vectorHealthy: health.status === 'fulfilled' && health.value,
        metricsAvailable: metrics.status === 'fulfilled',
        metrics: metrics.status === 'fulfilled' ? metrics.value : [],
        summary: summary.value.rows[0],
        databaseBytes: size.rows[0].bytes,
        retentionDays,
        sourceProject,
      };
    }
    if (url.pathname === '/config' && req.method === 'GET' && configuration) return configuration.get();
    if (
      ['/config/validate', '/config/apply', '/config/rollback'].includes(url.pathname) &&
      req.method === 'POST' &&
      configuration
    ) {
      const input = parseJson(await readBody(req));
      if (controlling) throw new HttpError(409, 'Control operation in progress');
      controlling = true;
      try {
        if (url.pathname === '/config/validate') return await configuration.validate(input?.yaml);
        return await configuration.apply(input, url.pathname === '/config/rollback');
      } finally {
        controlling = false;
      }
    }
    if (url.pathname === '/control' && req.method === 'POST') {
      const input = validateControl(parseJson(await readBody(req)));
      if (controlling) throw new HttpError(409, 'Control operation in progress');
      controlling = true;
      try {
        const inserted = await db.query(
          `INSERT INTO vector_control_audit (request_id, actor, operation, status) VALUES ($1,$2,$3,'pending')
           ON CONFLICT (request_id) DO NOTHING RETURNING *`,
          [input.requestId, input.actor, input.operation],
        );
        if (!inserted.rowCount) {
          const previous = await db.query('SELECT * FROM vector_control_audit WHERE request_id=$1', [input.requestId]);
          const row = previous.rows[0];
          if (row.actor !== input.actor || row.operation !== input.operation)
            throw new HttpError(409, 'Request ID conflict');
          return row;
        }
        try {
          await docker.control(input.operation);
        } catch {
          // A timeout can happen after Docker acted. Never automatically retry this request ID.
          await db.query(
            `UPDATE vector_control_audit SET status='unknown', finished_at=now(), detail=$2 WHERE request_id=$1`,
            [input.requestId, 'Docker result uncertain; check container status before another operation'],
          );
          throw new HttpError(502, 'Control result uncertain');
        }
        const result = await db.query(
          `UPDATE vector_control_audit SET status='succeeded', finished_at=now() WHERE request_id=$1 RETURNING *`,
          [input.requestId],
        );
        return result.rows[0];
      } finally {
        controlling = false;
      }
    }
    throw new HttpError(404, 'Not found');
  }
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    async function respond() {
      try {
        const result = await route(req);
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(result));
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 503;
        // Do not include database, Docker, authentication or network internals in responses/logs.
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: error instanceof HttpError ? error.message : 'Service unavailable' }));
        if (status >= 500) console.error(JSON.stringify({ level: 'error', event: 'request_failed', status }));
      }
    }
    respond();
  });
}
