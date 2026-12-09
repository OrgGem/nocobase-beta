/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type PipelineLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'unknown';

export const PIPELINE_LOG_LEVELS: readonly PipelineLogLevel[] = [
  'trace',
  'debug',
  'info',
  'warn',
  'error',
  'fatal',
  'unknown',
];

export type PipelineSourceType = 'file' | 'docker_logs' | 'journald';

export interface PipelineSourceSpec {
  id: string;
  enabled: boolean;
  type: PipelineSourceType;
  defaultService?: string;
  // file options
  include?: string[];
  exclude?: string[];
  readFrom?: 'end' | 'beginning';
  multilineStartPattern?: string;
  // docker_logs options
  dockerHost?: string;
  includeLabels?: string[];
  includeContainers?: string[];
  excludeContainers?: string[];
  // journald options
  includeUnits?: string[];
  excludeUnits?: string[];
  currentBootOnly?: boolean;
}

export interface PipelineFilterSpec {
  id: string;
  name?: string;
  enabled: boolean;
  sourceIds?: string[];
  appsInclude?: string[];
  appsExclude?: string[];
  levels?: PipelineLogLevel[];
  textContains?: string;
  textNotContains?: string;
  regexMatch?: string;
  regexExclude?: string;
  customVrlCondition?: string;
}

export type PipelineSinkType = 'nocobase_http' | 'aws_s3' | 'loki' | 'elasticsearch' | 'http_webhook';

export interface PipelineSinkSpec {
  id: string;
  enabled: boolean;
  type: PipelineSinkType;
  inputs: string[];
  batchTimeoutSecs: number;
  batchMaxEvents?: number;
  batchMaxBytes?: number;
  bufferType: 'disk' | 'memory';
  bufferMaxBytes?: number;
  bufferMaxEvents?: number;
  // nocobase_http / http_webhook
  uri?: string;
  tokenSecretRef?: string;
  compression?: 'none' | 'gzip' | 'zstd' | 'snappy';
  // aws_s3 (AWS S3 / MinIO / S3-compatible)
  bucket?: string;
  region?: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  keyPrefix?: string;
  authMode?: 'env_or_iam' | 'access_keys';
  accessKeyRef?: string;
  secretKeyRef?: string;
  // loki
  lokiEndpoint?: string;
  lokiLabels?: Record<string, string>;
  // elasticsearch
  esEndpoints?: string[];
  esIndex?: string;
  authUserRef?: string;
  authPasswordRef?: string;
}

export interface PipelineSpec {
  dataDir: string;
  secretDir: string;
  api: {
    enabled: boolean;
    address: string;
  };
  prometheus: {
    enabled: boolean;
    address: string;
    scrapeIntervalSecs: number;
  };
  customRemapVrl?: string;
  sources: PipelineSourceSpec[];
  filters: PipelineFilterSpec[];
  sinks: PipelineSinkSpec[];
}

const COMPONENT_ID_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const RESERVED_COMPONENT_IDS = new Set(['internal_metrics', 'drop_ingest_loop', 'log_envelope', 'prometheus']);
const SAFE_REF_PATTERN = /^(?:SECRET\[[A-Za-z0-9_.-]+\]|\$\{[A-Za-z0-9_]+(?:(?::-|:\?)[^}]*)?\})$/;

export function createDefaultPipelineSpec(options?: {
  nocobaseIngestUri?: string;
  defaultEnvironment?: string;
}): PipelineSpec {
  const uri = options?.nocobaseIngestUri || 'http://nginx/api/vectorManager:ingestLogs';
  return {
    dataDir: '/var/lib/vector',
    secretDir: '/run/secrets',
    api: {
      enabled: true,
      address: '0.0.0.0:8686',
    },
    prometheus: {
      enabled: true,
      address: '0.0.0.0:9598',
      scrapeIntervalSecs: 10,
    },
    sources: [
      {
        id: 'nocobase_files',
        enabled: true,
        type: 'file',
        include: ['/var/log/nocobase/logs/**/*.log'],
        exclude: [],
        readFrom: 'end',
      },
    ],
    filters: [],
    sinks: [
      {
        id: 'nocobase_http',
        enabled: true,
        type: 'nocobase_http',
        inputs: ['log_envelope'],
        uri,
        tokenSecretRef: 'SECRET[local.vector_ingest]',
        compression: 'none',
        batchMaxEvents: 100,
        batchMaxBytes: 262144,
        batchTimeoutSecs: 1,
        bufferType: 'disk',
        bufferMaxBytes: 536870912,
      },
    ],
  };
}

export function createS3SinkPreset(environment = 'production'): PipelineSinkSpec {
  return {
    id: 's3_archive',
    enabled: true,
    type: 'aws_s3',
    inputs: ['log_envelope'],
    bucket: 'my-logs-bucket',
    region: 'ap-southeast-1',
    endpoint: '',
    forcePathStyle: false,
    keyPrefix: `logs/env=${environment}/service={{ service }}/dt=%Y-%m-%d/`,
    compression: 'gzip',
    batchTimeoutSecs: 300,
    batchMaxBytes: 10485760,
    authMode: 'access_keys',
    accessKeyRef: '${AWS_ACCESS_KEY_ID}',
    secretKeyRef: '${AWS_SECRET_ACCESS_KEY}',
    bufferType: 'disk',
    bufferMaxBytes: 536870912,
  };
}

function escapeVrlString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}

function escapeVrlRegex(pattern: string): string {
  // Validate regex syntax eagerly and escape single quotes for VRL raw regex literals `r'...'`.
  new RegExp(pattern);
  return pattern.replace(/'/g, '\\x27').replace(/\r?\n/g, '');
}

function yamlScalar(value: string | number | boolean): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (
    /^[a-zA-Z0-9_./:-]+$/.test(value) &&
    !['true', 'false', 'null', 'yes', 'no', 'on', 'off'].includes(value.toLowerCase()) &&
    !/^\d+(\.\d+)?$/.test(value)
  ) {
    return value;
  }
  return JSON.stringify(value);
}

function cleanStringList(items?: string[]): string[] {
  if (!Array.isArray(items)) return [];
  return items.map((item) => String(item).trim()).filter(Boolean);
}

function assertValidSecretRef(ref: string | undefined, fieldLabel: string): void {
  if (!ref || !ref.trim()) return;
  if (!SAFE_REF_PATTERN.test(ref.trim())) {
    throw new Error(`${fieldLabel} must use SECRET[...] or \${ENV_VAR} reference`);
  }
}

export function validatePipelineSpec(spec: unknown): PipelineSpec {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('Invalid pipeline specification');
  }
  const candidate = spec as PipelineSpec;
  if (!candidate.dataDir?.trim()) throw new Error('Vector data_dir is required');
  if (!Array.isArray(candidate.sources) || !Array.isArray(candidate.sinks)) {
    throw new Error('Pipeline sources and sinks are required');
  }

  const usedIds = new Set<string>();
  const registerId = (id: string, kind: string) => {
    const trimmed = String(id || '').trim();
    if (!COMPONENT_ID_PATTERN.test(trimmed)) {
      throw new Error(`Invalid ${kind} ID "${trimmed}"`);
    }
    if (RESERVED_COMPONENT_IDS.has(trimmed)) {
      throw new Error(`Component ID "${trimmed}" is reserved by Vector Manager`);
    }
    if (usedIds.has(trimmed)) {
      throw new Error(`Duplicate component ID "${trimmed}"`);
    }
    usedIds.add(trimmed);
  };

  const enabledSources = candidate.sources.filter((src) => src.enabled);
  if (enabledSources.length === 0) {
    throw new Error('At least one log source must be enabled');
  }

  for (const src of candidate.sources) {
    registerId(src.id, 'source');
    if (!src.enabled) continue;
    if (src.type === 'file') {
      if (cleanStringList(src.include).length === 0) {
        throw new Error(`File source "${src.id}" requires at least one include path`);
      }
      if (src.multilineStartPattern?.trim()) {
        escapeVrlRegex(src.multilineStartPattern.trim());
      }
    }
  }

  const enabledSourceIds = new Set(enabledSources.map((src) => src.id.trim()));
  const filters = Array.isArray(candidate.filters) ? candidate.filters : [];
  const enabledFilterIds = new Set<string>();

  for (const flt of filters) {
    registerId(flt.id, 'filter');
    if (!flt.enabled) continue;
    enabledFilterIds.add(flt.id.trim());
    if (flt.regexMatch?.trim()) escapeVrlRegex(flt.regexMatch.trim());
    if (flt.regexExclude?.trim()) escapeVrlRegex(flt.regexExclude.trim());
    for (const srcId of cleanStringList(flt.sourceIds)) {
      if (!enabledSourceIds.has(srcId)) {
        throw new Error(`Filter "${flt.id}" references disabled or unknown source "${srcId}"`);
      }
    }
  }

  const enabledSinks = candidate.sinks.filter((snk) => snk.enabled);
  if (enabledSinks.length === 0) {
    throw new Error('At least one destination sink must be enabled');
  }

  const validSinkInputs = new Set<string>(['log_envelope', ...enabledFilterIds]);
  for (const snk of candidate.sinks) {
    registerId(snk.id, 'sink');
    if (!snk.enabled) continue;
    const inputs = cleanStringList(snk.inputs);
    if (inputs.length === 0) {
      throw new Error(`Sink "${snk.id}" must select at least one input`);
    }
    for (const inp of inputs) {
      if (!validSinkInputs.has(inp)) {
        throw new Error(`Sink "${snk.id}" references unknown or disabled filter "${inp}"`);
      }
    }
    if (!Number.isInteger(snk.batchTimeoutSecs) || snk.batchTimeoutSecs < 1 || snk.batchTimeoutSecs > 86400) {
      throw new Error(`Sink "${snk.id}" batch timeout must be between 1 and 86400 seconds`);
    }

    if (snk.type === 'nocobase_http') {
      if (!snk.uri?.trim()) throw new Error(`NocoBase sink "${snk.id}" requires URI`);
      const maxEvents = snk.batchMaxEvents ?? 100;
      const maxBytes = snk.batchMaxBytes ?? 262144;
      if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 100) {
        throw new Error('NocoBase HTTP sink batch.max_events must be between 1 and 100');
      }
      if (!Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 1048576) {
        throw new Error('NocoBase HTTP sink batch.max_bytes must be between 1024 and 1048576');
      }
      assertValidSecretRef(snk.tokenSecretRef || 'SECRET[local.vector_ingest]', 'NocoBase token');
    } else if (snk.type === 'aws_s3') {
      if (!snk.bucket?.trim()) throw new Error(`S3 sink "${snk.id}" requires a bucket name`);
      if (!snk.region?.trim()) throw new Error(`S3 sink "${snk.id}" requires a region`);
      if (snk.authMode === 'access_keys') {
        if (!snk.accessKeyRef?.trim() || !snk.secretKeyRef?.trim()) {
          throw new Error(`S3 sink "${snk.id}" requires access key and secret key references`);
        }
        assertValidSecretRef(snk.accessKeyRef, 'S3 access_key_id');
        assertValidSecretRef(snk.secretKeyRef, 'S3 secret_access_key');
      }
    } else if (snk.type === 'loki') {
      if (!snk.lokiEndpoint?.trim()) throw new Error(`Loki sink "${snk.id}" requires an endpoint`);
      assertValidSecretRef(snk.tokenSecretRef, 'Loki token');
    } else if (snk.type === 'elasticsearch') {
      if (cleanStringList(snk.esEndpoints).length === 0) {
        throw new Error(`Elasticsearch sink "${snk.id}" requires at least one endpoint`);
      }
      assertValidSecretRef(snk.authPasswordRef, 'Elasticsearch password');
    } else if (snk.type === 'http_webhook') {
      if (!snk.uri?.trim()) throw new Error(`HTTP sink "${snk.id}" requires a URI`);
      assertValidSecretRef(snk.tokenSecretRef, 'HTTP bearer token');
    }
  }

  return candidate;
}

export function buildFilterVrlCondition(flt: PipelineFilterSpec): string {
  const clauses: string[] = [];

  const sourceList = cleanStringList(flt.sourceIds);
  if (sourceList.length > 0) {
    const arr = sourceList.map((item) => `"${escapeVrlString(item)}"`).join(', ');
    clauses.push(`includes([${arr}], string(.vector_source_id) ?? "")`);
  }

  const appsInc = cleanStringList(flt.appsInclude);
  if (appsInc.length > 0) {
    const arr = appsInc.map((item) => `"${escapeVrlString(item)}"`).join(', ');
    clauses.push(`includes([${arr}], string(.service) ?? "")`);
  }

  const appsExc = cleanStringList(flt.appsExclude);
  if (appsExc.length > 0) {
    const arr = appsExc.map((item) => `"${escapeVrlString(item)}"`).join(', ');
    clauses.push(`!includes([${arr}], string(.service) ?? "")`);
  }

  const levels = (flt.levels || []).filter((lvl) => PIPELINE_LOG_LEVELS.includes(lvl));
  if (levels.length > 0) {
    const arr = levels.map((lvl) => `"${lvl}"`).join(', ');
    clauses.push(`includes([${arr}], downcase(string(.level) ?? "unknown"))`);
  }

  if (flt.textContains?.trim()) {
    clauses.push(
      `contains(string(.message) ?? "", "${escapeVrlString(flt.textContains.trim())}", case_sensitive: false)`,
    );
  }

  if (flt.textNotContains?.trim()) {
    clauses.push(
      `!contains(string(.message) ?? "", "${escapeVrlString(flt.textNotContains.trim())}", case_sensitive: false)`,
    );
  }

  if (flt.regexMatch?.trim()) {
    clauses.push(`match(string(.message) ?? "", r'${escapeVrlRegex(flt.regexMatch.trim())}')`);
  }

  if (flt.regexExclude?.trim()) {
    clauses.push(`!match(string(.message) ?? "", r'${escapeVrlRegex(flt.regexExclude.trim())}')`);
  }

  if (flt.customVrlCondition?.trim()) {
    clauses.push(`(${flt.customVrlCondition.trim()})`);
  }

  return clauses.length > 0 ? clauses.join(' && ') : 'true';
}

export function compilePipelineSpecToYaml(rawSpec: PipelineSpec): string {
  const spec = validatePipelineSpec(rawSpec);
  const lines: string[] = [];

  lines.push(`data_dir: ${yamlScalar(spec.dataDir.trim())}`, '');

  if (spec.secretDir?.trim()) {
    lines.push(
      'secret:',
      '  local:',
      '    type: directory',
      `    path: ${yamlScalar(spec.secretDir.trim())}`,
      '    remove_trailing_whitespace: true',
      '',
    );
  }

  lines.push(
    'api:',
    `  enabled: ${spec.api.enabled ? 'true' : 'false'}`,
    `  address: ${yamlScalar(spec.api.address.trim() || '0.0.0.0:8686')}`,
    '',
  );

  const enabledSources = spec.sources.filter((src) => src.enabled);
  lines.push('sources:');
  for (const src of enabledSources) {
    const id = src.id.trim();
    lines.push(`  ${id}:`, `    type: ${src.type}`);
    if (src.type === 'file') {
      lines.push('    include:');
      for (const inc of cleanStringList(src.include)) {
        lines.push(`      - ${yamlScalar(inc)}`);
      }
      const exc = cleanStringList(src.exclude);
      if (exc.length > 0) {
        lines.push('    exclude:');
        for (const item of exc) {
          lines.push(`      - ${yamlScalar(item)}`);
        }
      }
      lines.push(`    read_from: ${src.readFrom === 'beginning' ? 'beginning' : 'end'}`);
      if (src.multilineStartPattern?.trim()) {
        const pat = src.multilineStartPattern.trim();
        lines.push(
          '    multiline:',
          `      start_pattern: ${JSON.stringify(pat)}`,
          '      mode: halt_before',
          `      condition_pattern: ${JSON.stringify(pat)}`,
          '      timeout_ms: 1000',
        );
      }
    } else if (src.type === 'docker_logs') {
      lines.push(`    docker_host: ${yamlScalar(src.dockerHost?.trim() || 'unix:///var/run/docker.sock')}`);
      const labels = cleanStringList(src.includeLabels);
      if (labels.length > 0) {
        lines.push('    include_labels:');
        for (const lbl of labels) lines.push(`      - ${yamlScalar(lbl)}`);
      }
      const incC = cleanStringList(src.includeContainers);
      if (incC.length > 0) {
        lines.push('    include_containers:');
        for (const c of incC) lines.push(`      - ${yamlScalar(c)}`);
      }
      const excC = cleanStringList(src.excludeContainers);
      if (excC.length > 0) {
        lines.push('    exclude_containers:');
        for (const c of excC) lines.push(`      - ${yamlScalar(c)}`);
      }
    } else if (src.type === 'journald') {
      const incU = cleanStringList(src.includeUnits);
      if (incU.length > 0) {
        lines.push('    include_units:');
        for (const u of incU) lines.push(`      - ${yamlScalar(u)}`);
      }
      const excU = cleanStringList(src.excludeUnits);
      if (excU.length > 0) {
        lines.push('    exclude_units:');
        for (const u of excU) lines.push(`      - ${yamlScalar(u)}`);
      }
      if (src.currentBootOnly) {
        lines.push('    current_boot_only: true');
      }
    }
  }

  if (spec.prometheus.enabled) {
    lines.push(
      '  internal_metrics:',
      '    type: internal_metrics',
      `    scrape_interval_secs: ${spec.prometheus.scrapeIntervalSecs || 10}`,
    );
  }
  lines.push('');

  // Transforms: optional per-source service tagger -> drop_ingest_loop -> log_envelope -> user filter profiles
  const loopInputs: string[] = [];
  lines.push('transforms:');
  for (const src of enabledSources) {
    const id = src.id.trim();
    if (
      src.defaultService?.trim() ||
      (spec.filters || []).some((f) => f.enabled && cleanStringList(f.sourceIds).length > 0)
    ) {
      const tagId = `${id}_tag`;
      loopInputs.push(tagId);
      lines.push(`  ${tagId}:`, '    type: remap', `    inputs: [${id}]`, '    source: |');
      lines.push(`      .vector_source_id = "${escapeVrlString(id)}"`);
      if (src.defaultService?.trim()) {
        lines.push(
          `      if is_null(.service) || (string(.service) ?? "") == "" { .service = "${escapeVrlString(
            src.defaultService.trim(),
          )}" }`,
        );
      }
    } else {
      loopInputs.push(id);
    }
  }

  lines.push(
    '  drop_ingest_loop:',
    '    type: filter',
    `    inputs: [${loopInputs.join(', ')}]`,
    `    condition: '!contains(string(.message) ?? "", "vectorManager:ingestLogs")'`,
  );

  lines.push(
    '  log_envelope:',
    '    type: remap',
    '    inputs: [drop_ingest_loop]',
    '    source: |',
    '      parsed, err = parse_json(string(.message) ?? "")',
    '      if err == null && is_object(parsed) {',
    '        if is_null(.level) && !is_null(parsed.level) { .level = to_string!(parsed.level) }',
    '        if is_null(.service) && !is_null(parsed.app) { .service = to_string!(parsed.app) }',
    '      }',
    '      .event_id = sha2(encode_json([.file, .container_id, .host, .timestamp, .stream, .message]))',
    '      .message = truncate(string!(.message), limit: 32768)',
  );
  if (spec.customRemapVrl?.trim()) {
    for (const vrlLine of spec.customRemapVrl.trim().split(/\r?\n/)) {
      lines.push(`      ${vrlLine}`);
    }
  }

  for (const flt of (spec.filters || []).filter((item) => item.enabled)) {
    const condition = buildFilterVrlCondition(flt);
    lines.push(
      `  ${flt.id.trim()}:`,
      '    type: filter',
      '    inputs: [log_envelope]',
      `    condition: ${JSON.stringify(condition)}`,
    );
  }
  lines.push('');

  // Sinks
  lines.push('sinks:');
  for (const snk of spec.sinks.filter((item) => item.enabled)) {
    const id = snk.id.trim();
    const inputs = cleanStringList(snk.inputs).join(', ');
    if (snk.type === 'nocobase_http') {
      lines.push(
        `  ${id}:`,
        '    type: http',
        `    inputs: [${inputs}]`,
        `    uri: ${yamlScalar((snk.uri || '').trim())}`,
        '    method: post',
        '    auth:',
        '      strategy: bearer',
        `      token: ${yamlScalar((snk.tokenSecretRef || 'SECRET[local.vector_ingest]').trim())}`,
        '    encoding:',
        '      codec: json',
        '    framing:',
        '      method: newline_delimited',
        '    compression: none',
        '    batch:',
        `      max_events: ${snk.batchMaxEvents ?? 100}`,
        `      max_bytes: ${snk.batchMaxBytes ?? 262144}`,
        `      timeout_secs: ${snk.batchTimeoutSecs}`,
      );
      appendBufferLines(lines, snk);
      lines.push(
        '    healthcheck:',
        '      enabled: false',
        '    request:',
        '      concurrency: 2',
        '      timeout_secs: 30',
      );
    } else if (snk.type === 'aws_s3') {
      lines.push(
        `  ${id}:`,
        '    type: aws_s3',
        `    inputs: [${inputs}]`,
        `    bucket: ${yamlScalar((snk.bucket || '').trim())}`,
        `    region: ${yamlScalar((snk.region || '').trim())}`,
      );
      if (snk.endpoint?.trim()) {
        lines.push(`    endpoint: ${yamlScalar(snk.endpoint.trim())}`);
      }
      if (snk.forcePathStyle) {
        lines.push('    force_path_style: true');
      }
      lines.push(
        `    key_prefix: ${JSON.stringify(snk.keyPrefix?.trim() || 'logs/dt=%Y-%m-%d/')}`,
        `    compression: ${snk.compression === 'zstd' ? 'zstd' : snk.compression === 'none' ? 'none' : 'gzip'}`,
        '    encoding:',
        '      codec: json',
        '    framing:',
        '      method: newline_delimited',
        '    batch:',
        `      max_bytes: ${snk.batchMaxBytes ?? 10485760}`,
        `      timeout_secs: ${snk.batchTimeoutSecs}`,
      );
      if (snk.authMode === 'access_keys' && snk.accessKeyRef?.trim() && snk.secretKeyRef?.trim()) {
        lines.push(
          '    auth:',
          `      access_key_id: ${JSON.stringify(snk.accessKeyRef.trim())}`,
          `      secret_access_key: ${JSON.stringify(snk.secretKeyRef.trim())}`,
        );
      }
      appendBufferLines(lines, snk);
      lines.push('    healthcheck:', '      enabled: false');
    } else if (snk.type === 'loki') {
      lines.push(
        `  ${id}:`,
        '    type: loki',
        `    inputs: [${inputs}]`,
        `    endpoint: ${yamlScalar((snk.lokiEndpoint || '').trim())}`,
        `    compression: ${snk.compression === 'snappy' ? 'snappy' : snk.compression === 'none' ? 'none' : 'gzip'}`,
        '    encoding:',
        '      codec: json',
        '    labels:',
      );
      const labels =
        snk.lokiLabels && Object.keys(snk.lokiLabels).length > 0
          ? snk.lokiLabels
          : { service: '{{ service }}', level: '{{ level }}' };
      for (const [k, v] of Object.entries(labels)) {
        if (COMPONENT_ID_PATTERN.test(k)) {
          lines.push(`      ${k}: ${JSON.stringify(String(v))}`);
        }
      }
      if (snk.tokenSecretRef?.trim()) {
        lines.push('    auth:', '      strategy: bearer', `      token: ${yamlScalar(snk.tokenSecretRef.trim())}`);
      }
      lines.push(
        '    batch:',
        `      max_bytes: ${snk.batchMaxBytes ?? 1048576}`,
        `      timeout_secs: ${snk.batchTimeoutSecs}`,
      );
      appendBufferLines(lines, snk);
    } else if (snk.type === 'elasticsearch') {
      lines.push(`  ${id}:`, '    type: elasticsearch', `    inputs: [${inputs}]`, '    endpoints:');
      for (const ep of cleanStringList(snk.esEndpoints)) {
        lines.push(`      - ${yamlScalar(ep)}`);
      }
      lines.push(
        '    bulk:',
        `      index: ${JSON.stringify(snk.esIndex?.trim() || 'vector-logs-%Y.%m.%d')}`,
        '    batch:',
        `      max_bytes: ${snk.batchMaxBytes ?? 5242880}`,
        `      timeout_secs: ${snk.batchTimeoutSecs}`,
      );
      if (snk.authUserRef?.trim() && snk.authPasswordRef?.trim()) {
        lines.push(
          '    auth:',
          '      strategy: basic',
          `      user: ${JSON.stringify(snk.authUserRef.trim())}`,
          `      password: ${JSON.stringify(snk.authPasswordRef.trim())}`,
        );
      }
      appendBufferLines(lines, snk);
    } else if (snk.type === 'http_webhook') {
      lines.push(
        `  ${id}:`,
        '    type: http',
        `    inputs: [${inputs}]`,
        `    uri: ${yamlScalar((snk.uri || '').trim())}`,
        '    method: post',
        '    encoding:',
        '      codec: json',
        `    compression: ${snk.compression === 'gzip' ? 'gzip' : 'none'}`,
        '    batch:',
        `      max_events: ${snk.batchMaxEvents ?? 100}`,
        `      timeout_secs: ${snk.batchTimeoutSecs}`,
      );
      if (snk.tokenSecretRef?.trim()) {
        lines.push('    auth:', '      strategy: bearer', `      token: ${yamlScalar(snk.tokenSecretRef.trim())}`);
      }
      appendBufferLines(lines, snk);
    }
  }

  if (spec.prometheus.enabled) {
    lines.push(
      '  prometheus:',
      '    type: prometheus_exporter',
      '    inputs: [internal_metrics]',
      `    address: ${yamlScalar(spec.prometheus.address.trim() || '0.0.0.0:9598')}`,
    );
  }

  return `${lines.join('\n')}\n`;
}

function appendBufferLines(lines: string[], snk: PipelineSinkSpec): void {
  if (snk.bufferType === 'memory') {
    lines.push(
      '    buffer:',
      '      type: memory',
      `      max_events: ${snk.bufferMaxEvents ?? 5000}`,
      '      when_full: block',
    );
    return;
  }
  lines.push(
    '    buffer:',
    '      type: disk',
    `      max_size: ${snk.bufferMaxBytes ?? 536870912}`,
    '      when_full: block',
  );
}

export function generateAgentComposeSnippet(options: {
  connectionId: string;
  environment: string;
  nocobaseBaseUrl: string;
}): string {
  const base = options.nocobaseBaseUrl.replace(/\/+$/, '') || 'https://nocobase.example.com';
  return [
    `# Deploy on remote server for Vector Agent: ${options.connectionId} (${options.environment})`,
    `# 1. Put the 32+ char Ingest Token for "${options.connectionId}" into ./.secrets/ingest-token (chmod 600)`,
    '# 2. Save an initial ./vector.bootstrap.yaml (or Export YAML from NocoBase UI)',
    '# 3. Run: docker compose -f compose.agent.yml up -d',
    `name: vector-agent-${options.connectionId}`,
    '',
    'services:',
    '  vector:',
    '    image: timberio/vector:0.63.0-debian',
    `    container_name: vector-${options.connectionId}`,
    '    restart: unless-stopped',
    '    command:',
    '      - --config',
    '      - /etc/vector/vector.yaml',
    '      - --watch-config',
    '      - --watch-config-method',
    '      - poll',
    '      - --watch-config-poll-interval-seconds',
    '      - "5"',
    '    secrets: [vector_ingest]',
    '    volumes:',
    '      - vector-config:/etc/vector:ro',
    '      - vector-buffer:/var/lib/vector',
    '      - /var/log:/var/log/host:ro',
    '    read_only: true',
    '    tmpfs: [/tmp]',
    '    cap_drop: [ALL]',
    '    security_opt: [no-new-privileges:true]',
    '',
    '  vector-sync:',
    '    image: curlimages/curl:8.11.1',
    `    container_name: vector-sync-${options.connectionId}`,
    '    restart: unless-stopped',
    '    entrypoint: ["/bin/sh", "-c"]',
    '    environment:',
    `      NOCOBASE_BASE_URL: "${base}"`,
    `      CONNECTION_ID: "${options.connectionId}"`,
    '      POLL_INTERVAL_SECS: "15"',
    '    secrets: [vector_ingest]',
    '    volumes:',
    '      - vector-config:/etc/vector',
    '      - ./vector.bootstrap.yaml:/bootstrap/vector.yaml:ro',
    '    command:',
    '      - |',
    '        set -eu',
    '        if [ ! -f /etc/vector/vector.yaml ] && [ -f /bootstrap/vector.yaml ]; then',
    '          cp /bootstrap/vector.yaml /etc/vector/vector.yaml',
    '        fi',
    '        ETAG=""',
    '        while true; do',
    "          TOKEN=$$(tr -d '\\r\\n' < /run/secrets/vector_ingest)",
    '          CODE=$$(curl -sS -o /tmp/next.yaml -D /tmp/headers.txt -w "%{http_code}" \\',
    '            -H "Authorization: Bearer $$TOKEN" \\',
    '            -H "X-Vector-Connection: $$CONNECTION_ID" \\',
    '            $${ETAG:+-H "If-None-Match: $$ETAG"} \\',
    '            "$$NOCOBASE_BASE_URL/api/vectorManager:agentConfig?connectionId=$$CONNECTION_ID" || echo "000")',
    '          if [ "$$CODE" = "200" ] && [ -s /tmp/next.yaml ]; then',
    '            NEW_HASH=$$(awk \'tolower($$1)=="x-vector-config-sha256:" {gsub(/\\r/,"",$$2); print $$2}\' /tmp/headers.txt)',
    '            cp /tmp/next.yaml /etc/vector/.staging.yaml',
    '            mv /etc/vector/.staging.yaml /etc/vector/vector.yaml',
    '            ETAG="\\"$$NEW_HASH\\""',
    '            curl -sS -X POST "$$NOCOBASE_BASE_URL/api/vectorManager:agentHeartbeat" \\',
    '              -H "Authorization: Bearer $$TOKEN" \\',
    '              -H "Content-Type: application/json" \\',
    '              -d "{\\"connectionId\\":\\"$$CONNECTION_ID\\",\\"activeHash\\":\\"$$NEW_HASH\\",\\"status\\":\\"applied\\"}" >/dev/null || true',
    '          elif [ "$$CODE" = "304" ] && [ -n "$$ETAG" ]; then',
    '            CLEAN_HASH=$$(printf "%s" "$$ETAG" | tr -d \'"\')',
    '            curl -sS -X POST "$$NOCOBASE_BASE_URL/api/vectorManager:agentHeartbeat" \\',
    '              -H "Authorization: Bearer $$TOKEN" \\',
    '              -H "Content-Type: application/json" \\',
    '              -d "{\\"connectionId\\":\\"$$CONNECTION_ID\\",\\"activeHash\\":\\"$$CLEAN_HASH\\",\\"status\\":\\"applied\\"}" >/dev/null || true',
    '          fi',
    '          sleep "$$POLL_INTERVAL_SECS"',
    '        done',
    '',
    'volumes:',
    '  vector-config:',
    '  vector-buffer:',
    '',
    'secrets:',
    '  vector_ingest:',
    '    file: ./.secrets/ingest-token',
    '',
  ].join('\n');
}
