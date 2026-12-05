import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { createApi } from './api.mjs';
import { createDocker } from './docker.mjs';
import { createConfiguration } from './configuration.mjs';

const managerToken = process.env.VECTOR_MANAGER_TOKEN;
const ingestToken = process.env.VECTOR_INGEST_TOKEN;
if (
  !managerToken ||
  !ingestToken ||
  managerToken.length < 32 ||
  ingestToken.length < 32 ||
  managerToken === ingestToken
) {
  throw new Error('Two distinct tokens of at least 32 characters are required');
}
const retentionDays = Number(process.env.VECTOR_RETENTION_DAYS || 7);
if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 30)
  throw new Error('Invalid retention days');
const db = new pg.Pool({ max: 8, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
db.on('error', () => console.error('Database connection interrupted'));
await db.query(await readFile(new URL('./migrations/001-initial.sql', import.meta.url), 'utf8'));
await db.query(await readFile(new URL('./migrations/002-configuration.sql', import.meta.url), 'utf8'));
await db.query(
  "UPDATE vector_control_audit SET status='unknown', detail='Controller restarted before result was recorded' WHERE status='pending'",
);
const docker = createDocker({
  container: process.env.VECTOR_CONTAINER || 'nocobase-vector',
  project: process.env.VECTOR_PROJECT || 'nocobase-vector',
});
const configuration = createConfiguration({ db, docker, directory: '/etc/vector', seed: '/defaults/vector.yaml' });
await configuration.initialize();
const server = createApi({
  db,
  docker,
  configuration,
  managerToken,
  ingestToken,
  retentionDays,
  sourceProject: process.env.VECTOR_SOURCE_PROJECT,
});
let pruning = false;
async function prune() {
  if (pruning) return;
  pruning = true;
  try {
    await db.query(
      `DELETE FROM vector_logs WHERE id IN (SELECT id FROM vector_logs
       WHERE received_at < now() - $1 * interval '1 day' ORDER BY received_at LIMIT 5000)`,
      [retentionDays],
    );
    await db.query("DELETE FROM vector_control_audit WHERE created_at < now() - interval '90 days'");
  } catch {
    console.error('Log retention cleanup failed');
  } finally {
    pruning = false;
  }
}
const timer = setInterval(prune, 60000);
timer.unref();
server.listen(8790, '0.0.0.0', () => console.log('Vector controller listening on 8790'));
function shutdown() {
  clearInterval(timer);
  server.close(() => db.end());
  server.closeIdleConnections();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
