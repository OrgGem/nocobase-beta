/* Read-only, fixture-filtered gateway evidence. Never selects API keys, headers, prompts or responses. */
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const dir = process.env.CODE_MODE_BENCH_DIR || path.join(process.env.TEMP, 'code-mode-real-bench-20261204');
const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json')));
const samples = fs
  .readdirSync(dir)
  .filter((f) => /^run-\d{2}(?:-timeout|-canceled)?\.json$/.test(f))
  .sort()
  .map((f) => {
    const sample = JSON.parse(fs.readFileSync(path.join(dir, f)));
    return /-(timeout|canceled)\.json$/.test(f) ? { ...sample, endedAt: sample.observedAt, incomplete: true } : sample;
  });
const interrupted = fs
  .readdirSync(dir)
  .filter((f) => /^run-\d{2}-interrupted\.json$/.test(f))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f))));
if (!samples.length) process.exit(0);
const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const sql = `BEGIN READ ONLY;
SELECT jsonb_build_object(
  'requestHash', md5(request_id), 'model', model, 'status', status, 'callType', call_type,
  'startedAt', to_char("startTime", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'endedAt', to_char("endTime", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'durationMs', request_duration_ms,
  'firstTokenMs', CASE WHEN "completionStartTime" >= "startTime" AND "completionStartTime" <= "endTime" THEN extract(epoch FROM ("completionStartTime" - "startTime")) * 1000 ELSE NULL END,
  'inputTokens', prompt_tokens, 'outputTokens', completion_tokens,
  'cachedTokens', metadata->'usage_object'->'prompt_tokens_details'->'cached_tokens',
  'gatewayOverheadMs', metadata->'litellm_overhead_time_ms',
  'gatewayRetries', metadata->'attempted_retries', 'gatewayFallbacks', metadata->'attempted_fallbacks',
  'errorClass', metadata->'error_information'->>'error_class', 'errorCode', metadata->'error_information'->>'error_code',
  'inputBytes', octet_length((proxy_server_request->'input')::text),
  'inputHash', md5((proxy_server_request->'input')::text),
  'toolSchemaHash', md5((proxy_server_request->'tools')::text),
  'toolSchemaBytes', octet_length((proxy_server_request->'tools')::text),
  'toolCount', CASE WHEN jsonb_typeof(proxy_server_request->'tools') = 'array' THEN jsonb_array_length(proxy_server_request->'tools') ELSE NULL END
) FROM "LiteLLM_SpendLogs"
WHERE "startTime" >= ${quote(samples[0].startedAt)}::timestamptz AT TIME ZONE 'UTC'
  AND model = ${quote('openai/' + m.model)}
  AND proxy_server_request::text LIKE ${quote('%' + m.collection + '%')}
ORDER BY "startTime";
COMMIT;`;
const output = cp.execFileSync(
  'docker',
  ['exec', '-i', 'litellm-stack-postgres-1', 'sh', '-c', 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qAt'],
  { input: sql, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
);
const attempts = output
  .trim()
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => JSON.parse(line));
for (const attempt of attempts) {
  const matches = samples.flatMap((s) =>
    s.conversations.flatMap((c) =>
      c.messages
        .filter(
          (message) =>
            message.role !== 'user' &&
            message.responseId &&
            crypto.createHash('md5').update(message.responseId).digest('hex') === attempt.requestHash,
        )
        .map((message) => ({ index: s.index, employee: message.role, sessionId: c.sessionId })),
    ),
  );
  if (matches.length === 1) {
    Object.assign(attempt, matches[0], { attribution: 'exact-response-id-hash' });
  } else {
    const windowMatches = samples.filter(
      (s) =>
        Date.parse(attempt.startedAt) >= Date.parse(s.startedAt) &&
        Date.parse(attempt.startedAt) <= Date.parse(s.endedAt),
    );
    if (windowMatches.length === 1)
      Object.assign(attempt, {
        index: windowMatches[0].index,
        attribution: windowMatches[0].incomplete
          ? 'incomplete-fixture-window'
          : 'unique-fixture-and-sequential-run-window',
      });
    else {
      const interruptedSample = interrupted.find(
        (s) =>
          Date.parse(attempt.startedAt) >= Date.parse(s.startedAt) &&
          Date.parse(attempt.startedAt) <= Date.parse(s.observedAt),
      );
      if (interruptedSample)
        Object.assign(attempt, { interruptedIndex: interruptedSample.index, attribution: 'interrupted-excluded' });
      else attempt.attribution = 'unmatched-incomplete-sample';
    }
  }
}
const evidence = {
  collectedAt: new Date().toISOString(),
  source: 'LiteLLM_SpendLogs read-only fixture-filtered query',
  attempts,
};
fs.writeFileSync(path.join(dir, 'gateway.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(
  JSON.stringify({
    gatewayAttempts: attempts.length,
    exactMatched: attempts.filter((x) => x.attribution === 'exact-response-id-hash').length,
    failures: attempts
      .filter((x) => x.status !== 'success')
      .map((x) => ({ index: x.index, durationMs: x.durationMs, code: x.errorCode, errorClass: x.errorClass })),
    incomplete: attempts.filter((x) => x.attribution === 'unmatched-incomplete-sample').length,
  }),
);
