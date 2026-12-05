import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import { HttpError } from './domain.mjs';

export const configHash = (yaml) => createHash('sha256').update(yaml).digest('hex');

function parse(yaml) {
  if (typeof yaml !== 'string' || Buffer.byteLength(yaml) > 65536 || !yaml.trim()) {
    throw new HttpError(400, 'Invalid configuration size');
  }
  const document = parseDocument(yaml, { uniqueKeys: true });
  if (document.errors.length) throw new HttpError(400, 'Invalid YAML');
  try {
    const value = document.toJS({ maxAliasCount: 0 });
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'Invalid YAML');
  }
}

// The editor can tune the pipeline, but cannot add destinations, secret providers or Docker access.
export function validatePolicy(yaml, baseline) {
  const candidate = parse(yaml);
  const expected = parse(baseline);
  const batch = candidate.sinks?.log_database?.batch;
  if (
    !batch ||
    !Number.isInteger(batch.max_events) ||
    batch.max_events < 1 ||
    batch.max_events > 100 ||
    !Number.isInteger(batch.max_bytes) ||
    batch.max_bytes < 1 ||
    batch.max_bytes > 1048576
  ) {
    throw new HttpError(400, 'Batch exceeds ingestion limits');
  }
  const mutable = [
    ['transforms'],
    ['sources', 'internal_metrics', 'scrape_interval_secs'],
    ['sinks', 'log_database', 'batch'],
    ['sinks', 'log_database', 'buffer'],
    ['sinks', 'log_database', 'request'],
    ['sinks', 'log_database', 'inputs'],
  ];
  const transforms = candidate.transforms;
  if (!transforms || typeof transforms !== 'object' || Array.isArray(transforms)) {
    throw new HttpError(400, 'Invalid pipeline transforms');
  }
  for (const transform of Object.values(transforms)) {
    if (
      !transform ||
      !['remap', 'filter'].includes(transform.type) ||
      Object.keys(transform).some(
        (key) => !['type', 'inputs', 'source', 'condition', 'drop_on_error', 'drop_on_abort'].includes(key),
      )
    ) {
      throw new HttpError(400, 'Only inline remap and filter transforms are allowed');
    }
    // Inline VRL only; no file loading or secret/environment reads from editable expressions.
    const expression = JSON.stringify(transform);
    if (/\b(get_env_var|get_secret|set_secret|remove_secret|read_file)\b|SECRET\[/i.test(expression)) {
      throw new HttpError(400, 'Secret and file access is not allowed in transforms');
    }
  }
  for (const path of mutable) {
    for (const value of [candidate, expected]) {
      let parent = value;
      for (const key of path.slice(0, -1)) parent = parent?.[key];
      if (parent && typeof parent === 'object') delete parent[path.at(-1)];
    }
  }
  if (!isDeepStrictEqual(candidate, expected)) throw new HttpError(400, 'Protected configuration fields changed');
  return true;
}

export function createConfiguration({
  db,
  docker,
  directory,
  seed,
  fetcher = fetch,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const path = join(directory, 'vector.yaml');
  let baseline;
  async function read() {
    return readFile(path, 'utf8');
  }
  async function replace(yaml) {
    const temporary = join(directory, 'vector.next.yaml');
    await writeFile(temporary, yaml, { mode: 0o600 });
    await rename(temporary, path);
  }
  async function healthy() {
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        const response = await fetcher('http://vector:8686/health', { signal: AbortSignal.timeout(1000) });
        if (response.ok) return true;
      } catch {
        /* Wait for the restarted process. */
      }
      await wait(500);
    }
    return false;
  }
  async function finish(id, status) {
    await db.query('UPDATE vector_config_revisions SET status=$2, finished_at=now() WHERE request_id=$1', [id, status]);
    await db.query('UPDATE vector_control_audit SET status=$2, finished_at=now() WHERE request_id=$1', [id, status]);
  }
  async function validate(yaml) {
    validatePolicy(yaml, baseline);
    await writeFile(join(directory, 'candidate.yaml'), yaml, { mode: 0o600 });
    if (!(await docker.validateConfig())) throw new HttpError(400, 'Vector validation failed');
    return { valid: true, hash: configHash(yaml) };
  }
  return {
    async initialize() {
      baseline = await readFile(seed, 'utf8');
      parse(baseline);
      await mkdir(directory, { recursive: true });
      try {
        await read();
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await replace(baseline);
      }
      // Restore the last known file after a crash. Do not claim the running process has reloaded it.
      const pending = await db.query(
        "SELECT * FROM vector_config_revisions WHERE status='pending' ORDER BY created_at DESC",
      );
      for (const row of pending.rows) {
        await replace(row.previous_yaml);
        await finish(row.request_id, 'recovery_required');
      }
      const initial = await read();
      await db.query(
        `INSERT INTO vector_config_revisions(request_id,actor,operation,base_hash,hash,yaml,previous_yaml,status)
        SELECT $1,'system','config.baseline',$2,$2,$3,$3,'applied'
        WHERE NOT EXISTS (SELECT 1 FROM vector_config_revisions)`,
        [randomUUID(), configHash(initial), initial],
      );
    },
    async get() {
      const yaml = await read();
      const history = await db.query(`SELECT request_id, actor, operation, hash, status, created_at, finished_at
        FROM vector_config_revisions ORDER BY created_at DESC LIMIT 20`);
      const recovery = await db.query(
        "SELECT request_id FROM vector_config_revisions WHERE status IN ('recovery_required','rollback_failed') LIMIT 1",
      );
      return { yaml, hash: configHash(yaml), history: history.rows, recoveryRequired: recovery.rows.length > 0 };
    },
    validate,
    async apply(input, rollback = false) {
      if (
        !input ||
        typeof input !== 'object' ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(input.requestId || '') ||
        typeof input.actor !== 'string' ||
        !input.actor ||
        input.actor.length > 128 ||
        !/^[a-f0-9]{64}$/.test(input.baseHash || '')
      ) {
        throw new HttpError(400, 'Invalid configuration request');
      }
      const operation = rollback ? 'config.rollback' : 'config.apply';
      let yaml = input.yaml;
      if (rollback) {
        if (typeof input.revision !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.revision))
          throw new HttpError(400, 'Invalid revision');
        const target = await db.query('SELECT yaml FROM vector_config_revisions WHERE request_id=$1', [input.revision]);
        if (!target.rows.length) throw new HttpError(404, 'Revision not found');
        yaml = target.rows[0].yaml;
      }
      validatePolicy(yaml, baseline);
      const hash = configHash(yaml);
      const prior = await db.query(
        'SELECT actor, operation, hash, base_hash, status FROM vector_config_revisions WHERE request_id=$1',
        [input.requestId],
      );
      if (prior.rows.length) {
        const row = prior.rows[0];
        if (
          row.actor !== input.actor ||
          row.operation !== operation ||
          row.hash !== hash ||
          row.base_hash !== input.baseHash
        ) {
          throw new HttpError(409, 'Request ID conflict');
        }
        return { requestId: input.requestId, status: row.status, hash };
      }
      const previous = await read();
      if (configHash(previous) !== input.baseHash)
        throw new HttpError(409, 'Configuration changed; reload before applying');
      await validate(yaml);
      // An atomic statement records the rollback material and audit before touching the active file.
      await db.query(
        `WITH audit AS (
        INSERT INTO vector_control_audit(request_id,actor,operation,status) VALUES($1,$2,$3,'pending') RETURNING request_id
      ) INSERT INTO vector_config_revisions(request_id,actor,operation,base_hash,hash,yaml,previous_yaml,status)
        SELECT request_id,$2,$3,$4,$5,$6,$7,'pending' FROM audit`,
        [input.requestId, input.actor, operation, input.baseHash, hash, yaml, previous],
      );
      try {
        await replace(yaml);
        await docker.control('restart');
        if (!(await healthy())) throw new Error('Health check failed');
        await finish(input.requestId, 'applied');
        await db.query(
          "UPDATE vector_config_revisions SET status='recovered' WHERE status IN ('recovery_required','rollback_failed')",
        );
        return { requestId: input.requestId, status: 'applied', hash };
      } catch {
        let recovered = false;
        try {
          await replace(previous);
          await docker.control('restart');
          recovered = await healthy();
        } catch {
          /* Keep the journal for inspection and recovery. */
        }
        const status = recovered ? 'rolled_back' : 'rollback_failed';
        await finish(input.requestId, status);
        return { requestId: input.requestId, status, hash: configHash(previous) };
      }
    },
  };
}
