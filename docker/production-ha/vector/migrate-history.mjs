import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Backup, resumable batch import, and reconciliation tool for migrating
 * legacy Vector Manager 0.2.0 companion PostgreSQL + active YAML into NocoBase 0.3.0+.
 *
 * Usage:
 *   node migrate-history.mjs --mode backup    --dir ./backup-0.2.0 [--compose ./compose.yml]
 *   node migrate-history.mjs --mode import    --dir ./backup-0.2.0 --nocobase http://127.0.0.1:13000 --token <ADMIN_JWT>
 *   node migrate-history.mjs --mode reconcile --dir ./backup-0.2.0 --nocobase http://127.0.0.1:13000 --token <ADMIN_JWT>
 */

export function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item.startsWith('--')) {
      const key = item.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

export function sha256Text(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function runPsqlJson(composeFile, sql) {
  const output = execFileSync(
    'docker',
    ['compose', '-f', composeFile, 'exec', '-T', 'db', 'psql', '-U', 'vector', '-d', 'vector', '-Atq', '-c', sql],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return output.trim();
}

export async function backupLegacyCompanion({ dir, composeFile = './compose.yml' }) {
  const targetDir = resolve(dir);
  await mkdir(targetDir, { recursive: true });

  let activeYaml = '';
  try {
    activeYaml = execFileSync(
      'docker',
      ['compose', '-f', composeFile, 'exec', '-T', 'vector', 'cat', '/etc/vector/vector.yaml'],
      { encoding: 'utf8' },
    );
  } catch {
    activeYaml = execFileSync(
      'docker',
      ['compose', '-f', composeFile, 'exec', '-T', 'controller', 'cat', '/etc/vector/vector.yaml'],
      { encoding: 'utf8' },
    );
  }
  await writeFile(join(targetDir, 'active-vector.yaml'), activeYaml, 'utf8');

  const revisionsRaw =
    runPsqlJson(
      composeFile,
      'SELECT COALESCE(json_agg(t ORDER BY created_at ASC), \'[]\'::json) FROM (SELECT request_id, actor, operation, base_hash, hash, yaml, status, created_at FROM vector_config_revisions) t',
    ) || '[]';
  const auditsRaw =
    runPsqlJson(
      composeFile,
      'SELECT COALESCE(json_agg(t ORDER BY created_at ASC), \'[]\'::json) FROM (SELECT request_id, actor, operation, status, detail, created_at FROM vector_control_audit) t',
    ) || '[]';

  const revisions = JSON.parse(revisionsRaw);
  const audits = JSON.parse(auditsRaw);
  await writeFile(join(targetDir, 'revisions.json'), JSON.stringify(revisions, null, 2), 'utf8');
  await writeFile(join(targetDir, 'audits.json'), JSON.stringify(audits, null, 2), 'utf8');

  const logsFile = join(targetDir, 'logs.jsonl');
  await writeFile(logsFile, '', 'utf8');

  let lastId = '0';
  let logCount = 0;
  let earliestTimestamp = null;
  let latestTimestamp = null;
  const sampleEventIds = [];

  let hasMore = true;
  while (hasMore) {
    const batchJson =
      runPsqlJson(
        composeFile,
        `SELECT COALESCE(json_agg(t ORDER BY (t.id)::bigint ASC), '[]'::json) FROM (
          SELECT vector_logs.id::text AS id, event_id, timestamp, received_at, container, service, level, stream, message, metadata
          FROM vector_logs WHERE vector_logs.id > ${BigInt(lastId).toString()} ORDER BY vector_logs.id ASC LIMIT 5000
        ) t`,
      ) || '[]';
    const batch = JSON.parse(batchJson);
    if (!Array.isArray(batch) || batch.length === 0) {
      hasMore = false;
      continue;
    }

    const lines = `${batch.map((row) => JSON.stringify(row)).join('\n')}\n`;
    await appendFile(logsFile, lines, 'utf8');

    for (const row of batch) {
      logCount += 1;
      const iso = new Date(row.timestamp).toISOString();
      if (!earliestTimestamp || iso < earliestTimestamp) earliestTimestamp = iso;
      if (!latestTimestamp || iso > latestTimestamp) latestTimestamp = iso;
      if (sampleEventIds.length < 50 && typeof row.event_id === 'string') {
        sampleEventIds.push(row.event_id);
      }
      lastId = String(row.id);
    }
  }

  const manifest = {
    backedUpAt: new Date().toISOString(),
    activeYamlSha256: sha256Text(activeYaml),
    logCount,
    earliestTimestamp,
    latestTimestamp,
    sampleEventIds,
    revisionCount: revisions.length,
    auditCount: audits.length,
  };
  await writeFile(join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

async function callNocoBaseAction(baseUrl, token, action, body, fetcher = fetch) {
  const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const response = await fetcher(`${base}/api/vectorManager:${action}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) {
    throw new Error(`NocoBase vectorManager:${action} failed with HTTP ${response.status}`);
  }
  const payload = await response.json();
  return payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload;
}

export async function importBackupToNocoBase({
  dir,
  nocobaseUrl,
  token,
  batchSize = 200,
  pauseRetentionMinutes = 120,
  fetcher = fetch,
}) {
  const targetDir = resolve(dir);
  const checkpointPath = join(targetDir, 'import-checkpoint.json');
  let checkpoint = { nextLogIndex: 0, revisionsDone: false, auditsDone: false };
  try {
    checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'));
  } catch {
    // Start fresh when no checkpoint exists yet.
  }

  const revisions = JSON.parse(await readFile(join(targetDir, 'revisions.json'), 'utf8'));
  const audits = JSON.parse(await readFile(join(targetDir, 'audits.json'), 'utf8'));
  const logLines = (await readFile(join(targetDir, 'logs.jsonl'), 'utf8'))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  let totalLogsInserted = 0;
  let totalRevisionsInserted = 0;
  let totalAuditsInserted = 0;

  if (!checkpoint.revisionsDone) {
    for (let i = 0; i < revisions.length; i += 50) {
      const result = await callNocoBaseAction(
        nocobaseUrl,
        token,
        'importHistory',
        { revisions: revisions.slice(i, i + 50), pauseRetentionMinutes },
        fetcher,
      );
      totalRevisionsInserted += Number(result.revisionsInserted || 0);
    }
    checkpoint.revisionsDone = true;
    await writeFile(checkpointPath, JSON.stringify(checkpoint, null, 2), 'utf8');
  }

  if (!checkpoint.auditsDone) {
    for (let i = 0; i < audits.length; i += 200) {
      const result = await callNocoBaseAction(
        nocobaseUrl,
        token,
        'importHistory',
        { audits: audits.slice(i, i + 200), pauseRetentionMinutes },
        fetcher,
      );
      totalAuditsInserted += Number(result.auditsInserted || 0);
    }
    checkpoint.auditsDone = true;
    await writeFile(checkpointPath, JSON.stringify(checkpoint, null, 2), 'utf8');
  }

  for (let index = checkpoint.nextLogIndex; index < logLines.length; index += batchSize) {
    const slice = logLines.slice(index, index + batchSize);
    const result = await callNocoBaseAction(
      nocobaseUrl,
      token,
      'importHistory',
      { logs: slice, pauseRetentionMinutes },
      fetcher,
    );
    totalLogsInserted += Number(result.logsInserted || 0);
    checkpoint.nextLogIndex = Math.min(index + slice.length, logLines.length);
    await writeFile(checkpointPath, JSON.stringify(checkpoint, null, 2), 'utf8');
  }

  return {
    logsProcessed: logLines.length,
    logsInserted: totalLogsInserted,
    revisionsInserted: totalRevisionsInserted,
    auditsInserted: totalAuditsInserted,
  };
}

export async function reconcileBackupWithNocoBase({ dir, nocobaseUrl, token, fetcher = fetch }) {
  const targetDir = resolve(dir);
  const manifest = JSON.parse(await readFile(join(targetDir, 'manifest.json'), 'utf8'));
  const body = {
    from: manifest.earliestTimestamp || undefined,
    to: manifest.latestTimestamp || undefined,
    eventIds: manifest.sampleEventIds || [],
  };
  const remote = await callNocoBaseAction(nocobaseUrl, token, 'reconcileHistory', body, fetcher);

  const report = {
    reconciledAt: new Date().toISOString(),
    sourceLogCount: manifest.logCount,
    targetLogCountInWindow: remote.logCount,
    sampleExpected: (manifest.sampleEventIds || []).length,
    sampleMatched: remote.matchedEventIds,
    sourceRevisionCount: manifest.revisionCount,
    targetConfigCount: remote.configCount,
    sourceAuditCount: manifest.auditCount,
    targetAuditCount: remote.auditCount,
    passed:
      remote.logCount >= manifest.logCount &&
      remote.matchedEventIds === (manifest.sampleEventIds || []).length &&
      remote.configCount >= manifest.revisionCount &&
      remote.auditCount >= manifest.auditCount,
  };
  await writeFile(join(targetDir, 'reconciliation-report.json'), JSON.stringify(report, null, 2), 'utf8');
  if (!report.passed) {
    throw new Error(`Reconciliation mismatch: ${JSON.stringify(report)}`);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseCliArgs(process.argv.slice(2));
  const mode = args.mode || 'backup';
  const dir = args.dir;
  if (!dir) {
    throw new Error('Pass --dir <backup-directory>');
  }
  if (mode === 'backup') {
    const manifest = await backupLegacyCompanion({ dir, composeFile: args.compose || './compose.yml' });
    console.log(JSON.stringify(manifest, null, 2));
  } else if (mode === 'import') {
    if (!args.nocobase || !args.token) throw new Error('Pass --nocobase <url> and --token <jwt>');
    const summary = await importBackupToNocoBase({ dir, nocobaseUrl: args.nocobase, token: args.token });
    console.log(JSON.stringify(summary, null, 2));
  } else if (mode === 'reconcile') {
    if (!args.nocobase || !args.token) throw new Error('Pass --nocobase <url> and --token <jwt>');
    const report = await reconcileBackupWithNocoBase({ dir, nocobaseUrl: args.nocobase, token: args.token });
    console.log(JSON.stringify(report, null, 2));
  } else {
    throw new Error(`Unsupported --mode ${mode}`);
  }
}
