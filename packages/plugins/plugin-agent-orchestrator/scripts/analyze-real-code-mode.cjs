const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const dir = process.env.CODE_MODE_BENCH_DIR || path.join(process.env.TEMP, 'code-mode-real-bench-20261204');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json')));
const gatewayFile = path.join(dir, 'gateway.json');
const gateway = fs.existsSync(gatewayFile) ? JSON.parse(fs.readFileSync(gatewayFile)).attempts : [];
const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2) : null;
};
const sum = (values) => values.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
const interval = (start, end) => [Date.parse(start), Date.parse(end)];
const valid = ([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end >= start;
function union(intervals) {
  const sorted = intervals.filter(valid).sort((a, b) => a[0] - b[0]);
  let total = 0,
    right = -Infinity;
  for (const [start, end] of sorted) {
    total += Math.max(0, end - Math.max(start, right));
    right = Math.max(right, end);
  }
  return total;
}
function concurrency(intervals) {
  const events = intervals.filter(valid).flatMap(([start, end]) =>
    end > start
      ? [
          [start, 1],
          [end, -1],
        ]
      : [],
  );
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0,
    maximum = 0;
  for (const [, delta] of events) {
    current += delta;
    maximum = Math.max(maximum, current);
  }
  return maximum;
}
function fingerprint(value) {
  const stable = (item) =>
    Array.isArray(item)
      ? item.map(stable)
      : item && typeof item === 'object'
        ? Object.fromEntries(
            Object.entries(item)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, stable(v)]),
          )
        : item;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(stable(value)))
    .digest('hex');
}
const expectedArgs = [0, 20, 40].map((offset) => ({
  datasource: 'main',
  collectionName: manifest.collection,
  fields: ['id', 'amount', 'category'],
  appends: [],
  filter: {},
  sort: ['id'],
  offset,
  limit: 20,
}));
const expectedDigests = expectedArgs.map(fingerprint).sort();

function metric(r) {
  let toolComputedSummary = null;
  try {
    if (r.mode === 'code') {
      const raw = r.workerToolCalls.at(-1)?.result;
      toolComputedSummary = (typeof raw === 'string' ? JSON.parse(raw) : raw)?.result ?? null;
    } else {
      const rows = r.workerToolCalls.flatMap((call) => {
        const raw = typeof call.result === 'string' ? JSON.parse(call.result) : call.result;
        const page = typeof raw.content === 'string' ? JSON.parse(raw.content) : raw;
        return page.records.map((fields) => Object.fromEntries(fields.map((field) => [field.name, field.value])));
      });
      toolComputedSummary = rows.reduce(
        (a, row) => {
          a.rowCount++;
          a.total += row.amount;
          a.byCategory[row.category] += row.amount;
          a.maxAmount = Math.max(a.maxAmount, row.amount);
          return a;
        },
        { rowCount: 0, total: 0, byCategory: { A: 0, B: 0, C: 0 }, maxAmount: 0 },
      );
    }
  } catch {
    /* Missing/error tool output is retained as null, never treated as correct. */
  }
  const attempts = gateway.filter((x) => x.index === r.index);
  const gatewayWallMs = union(attempts.map((x) => interval(x.startedAt, x.endedAt)));
  const ledger = [...new Map(r.usageLedger.filter((x) => x.usageIdentity).map((x) => [x.usageIdentity, x])).values()];
  const modelCalls = r.conversations.flatMap((c) =>
    c.messages.filter((m) => m.role !== 'user' && m.model).map((m) => ({ sessionId: c.sessionId, ...m })),
  );
  const readers = r.mode === 'code' ? (r.codeTrace?.items || []).flatMap((e) => e.calls) : r.workerToolCalls;
  const readerIntervals = readers.map((c) => interval(c.startedAt || c.start, c.endedAt || c.end));
  const toolIntervals = r.workerToolCalls.map((c) => interval(c.start, c.end));
  const delegated = r.spans.filter((s) => s.toolName === 'orchestrator_delegate_task');
  const outer = delegated.filter((s) => s.leaderUsername === manifest.root);
  const inner = delegated.filter((s) => s.leaderUsername === manifest.specialist);
  const outerMs = union(outer.map((s) => interval(s.startedAt, s.endedAt)));
  const workerMs = union(inner.map((s) => interval(s.startedAt, s.endedAt)));
  const toolsMs = union(toolIntervals);
  const sortedTools = toolIntervals.filter(valid).sort((a, b) => a[0] - b[0]);
  const gaps = sortedTools.slice(1).map((v, i) => v[0] - sortedTools[i][1]);
  const callDigests =
    r.mode === 'code'
      ? readers.map((c) => c.argsDigest).sort()
      : r.workerToolCalls.map((c) => fingerprint(c.args)).sort();
  const roleUsage = Object.fromEntries(
    ['root', 'specialist', 'worker'].map((role) => {
      const selected = ledger.filter((x) => x.employeeUsername === manifest[role]);
      return [
        role,
        {
          modelCalls: modelCalls.filter((x) => x.role === manifest[role]).length,
          ledgerRows: selected.length,
          reportedInput: sum(selected.map((x) => x.inputTokens)),
          reportedOutput: sum(selected.map((x) => x.outputTokens)),
          cachedInput: sum(selected.map((x) => x.cachedTokens)),
          zeroInputRows: selected.filter((x) => x.inputTokens === 0).length,
        },
      ];
    }),
  );
  const codeTiming = r.spans
    .filter((s) => s.toolName === 'orchestrator_code')
    .map((s) => s.metadata?.timings)
    .filter(Boolean);
  const requestedStrategyMatched =
    r.mode === 'direct'
      ? r.actualStrategy === 'three-sequential-model-turns'
      : r.mode === 'parallel'
        ? r.actualStrategy === 'native-three-call-batch'
        : r.actualStrategy === 'code-three-reads';
  return {
    index: r.index,
    round: r.round,
    node: r.node,
    mode: r.mode,
    sessionId: r.sessionId,
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    durationMs: r.transport.durationMs,
    httpStatus: r.transport.status,
    streamEnd: r.transport.frames.some((f) => f.type === 'stream_end'),
    stableDeployment: r.stableDeployment,
    deployment: r.before,
    answer: r.answer,
    toolComputedSummary,
    toolDataCorrect:
      toolComputedSummary !== null && fingerprint(toolComputedSummary) === fingerprint(manifest.expected),
    correct: r.correct,
    jsonOnly: r.jsonOnly ?? Boolean(r.parsedAnswer),
    actualStrategy: r.actualStrategy,
    requestedStrategyMatched,
    workerToolBatches: r.workerToolBatches,
    exactThreePageArgs: JSON.stringify(callDigests) === JSON.stringify(expectedDigests),
    readerCalls: readers.length,
    readerMaxConcurrency: concurrency(readerIntervals),
    readerSumMs: sum(readerIntervals.filter(valid).map(([a, b]) => b - a)),
    readerWallMs: union(readerIntervals),
    workerToolWallMs: toolsMs,
    gateway: {
      attempts: attempts.length,
      exactIdMatches: attempts.filter((x) => x.attribution === 'exact-response-id-hash').length,
      failedAttempts: attempts.filter((x) => x.status !== 'success').length,
      failedAttemptMs: sum(attempts.filter((x) => x.status !== 'success').map((x) => x.durationMs)),
      requestWallMs: gatewayWallMs,
      knownGatewayOverheadMs: sum(attempts.map((x) => x.gatewayOverheadMs)),
      outsideGatewayAndToolsMs: attempts.length ? r.transport.durationMs - gatewayWallMs - toolsMs : null,
      medianFirstTokenMs: median(attempts.filter((x) => x.status === 'success').map((x) => x.firstTokenMs)),
      maxAttemptMs: attempts.length ? Math.max(...attempts.map((x) => x.durationMs)) : null,
      roleRequestMs: Object.fromEntries(
        ['root', 'specialist', 'worker'].map((role) => [
          role,
          sum(attempts.filter((x) => x.employee === manifest[role]).map((x) => x.durationMs)),
        ]),
      ),
      inputBytes: attempts.map((x) => ({
        employee: x.employee,
        bytes: x.inputBytes,
        toolSchemaBytes: x.toolSchemaBytes,
        inputTokens: x.inputTokens,
        status: x.status,
      })),
    },
    workerDurationMs: workerMs,
    phaseMs: {
      rootOutsideDelegation: r.transport.durationMs - outerMs,
      specialistOutsideWorker: outerMs - workerMs,
      workerOutsideTools: workerMs - toolsMs,
      workerTools: toolsMs,
    },
    longestBetweenToolCallsMs: gaps.length ? Math.max(...gaps) : 0,
    firstContentMs: r.transport.frames.find((f) => f.type === 'content')?.atMs ?? null,
    reportedInput: sum(ledger.map((x) => x.inputTokens)),
    reportedOutput: sum(ledger.map((x) => x.outputTokens)),
    reportedTotal: sum(ledger.map((x) => x.totalTokens)),
    cachedInput: sum(ledger.map((x) => x.cachedTokens)),
    zeroInputRows: ledger.filter((x) => x.inputTokens === 0).length,
    modelCalls: modelCalls.length,
    ledgerRows: ledger.length,
    roleUsage,
    modelNames: [...new Set(modelCalls.map((x) => x.model))],
    modelToolCounts: Object.fromEntries(
      ['root', 'specialist', 'worker'].map((role) => [
        role,
        [
          ...new Set(
            modelCalls
              .filter((x) => x.role === manifest[role])
              .map((x) => x.advertisedToolCount)
              .filter((x) => x !== undefined),
          ),
        ],
      ]),
    ),
    responseParallelFlags: [...new Set(modelCalls.map((x) => x.parallelToolCalls).filter((x) => x !== undefined))],
    workerToolResultBytes: sum(r.workerToolCalls.map((c) => Buffer.byteLength(JSON.stringify(c.result) || ''))),
    workerSuccessfulRequestPayloadBytes: sum(
      attempts
        .filter((attempt) => attempt.status === 'success' && attempt.employee === manifest.worker)
        .map((attempt) => (attempt.inputBytes ?? 0) + (attempt.toolSchemaBytes ?? 0)),
    ),
    codeTiming,
    modelUsage: ledger.map((x) => ({
      identity: x.usageIdentity,
      sessionId: x.usageSessionId,
      employee: x.employeeUsername,
      input: x.inputTokens,
      output: x.outputTokens,
      total: x.totalTokens,
      cached: x.cachedTokens,
      occurredAt: x.usageOccurredAt,
    })),
    spans: r.spans.map((s) => ({
      id: s.id,
      parentSpanId: s.parentSpanId,
      toolName: s.toolName,
      leader: s.leaderUsername,
      subSessionId: s.subSessionId,
      status: s.status,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      durationMs: s.durationMs,
      metadata: s.metadata,
    })),
    codeTrace: r.codeTrace,
  };
}
const samples = fs
  .readdirSync(dir)
  .filter((f) => /^run-\d{2}\.json$/.test(f))
  .sort()
  .map((f) => metric(JSON.parse(fs.readFileSync(path.join(dir, f)))));
function aggregate(selected, label, failures = []) {
  return {
    label,
    n: selected.length,
    attempted: selected.length + failures.length,
    timeouts: failures.filter((sample) => sample.outcome === 'transport-timeout-600s').length,
    canceled: failures.filter((sample) => sample.outcome === 'canceled-upstream-unavailable').length,
    correct: selected.filter((s) => s.correct).length,
    strategyMatched: selected.filter((s) => s.requestedStrategyMatched).length,
    medianSeconds: median(selected.map((s) => s.durationMs / 1000)),
    minSeconds: selected.length ? Math.min(...selected.map((s) => s.durationMs / 1000)) : null,
    maxSeconds: selected.length ? Math.max(...selected.map((s) => s.durationMs / 1000)) : null,
    medianReportedInput: median(selected.map((s) => s.reportedInput)),
    medianReportedOutput: median(selected.map((s) => s.reportedOutput)),
    medianCachedInput: median(selected.map((s) => s.cachedInput)),
    medianWorkerModelCalls: median(selected.map((s) => s.roleUsage.worker.modelCalls)),
    medianAllModelCalls: median(selected.map((s) => s.modelCalls)),
    medianReaderWallMs: median(selected.map((s) => s.readerWallMs)),
    medianWorkerToolWallMs: median(selected.map((s) => s.workerToolWallMs)),
    gatewayFailures:
      sum(selected.map((s) => s.gateway.failedAttempts)) +
      sum(failures.map((s) => s.gatewayAttempts.filter((attempt) => attempt.status !== 'success').length)),
    medianGatewayWallMs: median(selected.map((s) => s.gateway.requestWallMs)),
    medianOutsideGatewayAndToolsMs: median(selected.map((s) => s.gateway.outsideGatewayAndToolsMs)),
    noGatewayFailureMedianSeconds: median(
      selected.filter((s) => s.gateway.attempts > 0 && !s.gateway.failedAttempts).map((s) => s.durationMs / 1000),
    ),
    noGatewayFailureN: selected.filter((s) => s.gateway.attempts > 0 && !s.gateway.failedAttempts).length,
    medianToolResultBytes: median(selected.map((s) => s.workerToolResultBytes)),
    medianWorkerSuccessfulRequestPayloadBytes: median(selected.map((s) => s.workerSuccessfulRequestPayloadBytes)),
    zeroInputRows: sum(selected.map((s) => s.zeroInputRows)),
    ledgerRows: sum(selected.map((s) => s.ledgerRows)),
    medianPhaseMs: Object.fromEntries(
      ['rootOutsideDelegation', 'specialistOutsideWorker', 'workerOutsideTools', 'workerTools'].map((key) => [
        key,
        median(selected.map((s) => s.phaseMs[key])),
      ]),
    ),
    medianRoleInput: Object.fromEntries(
      ['root', 'specialist', 'worker'].map((role) => [
        role,
        median(selected.map((s) => s.roleUsage[role].reportedInput)),
      ]),
    ),
  };
}
const modes = ['direct', 'parallel', 'code'];
const primaryIndices = manifest.primaryComparisonIndices || manifest.externalRestart?.primaryComparisonIndices || [];
const primarySamples = samples.filter(
  (sample) =>
    primaryIndices.includes(sample.index) &&
    sample.stableDeployment &&
    sample.deployment.every((node) =>
      manifest.baseline.some(
        (baseline) =>
          baseline.node === node.node &&
          baseline.version === node.version &&
          baseline.serverTreeHash === node.serverTreeHash &&
          baseline.coreVersion === node.coreVersion,
      ),
    ),
);
const primaryFailures = fs
  .readdirSync(dir)
  .filter((name) => /^run-\d{2}-(timeout|canceled)\.json$/.test(name))
  .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name))))
  .filter((sample) => primaryIndices.includes(sample.index))
  .map((sample) => ({
    index: sample.index,
    node: sample.node,
    mode: sample.mode,
    sessionId: sample.sessionId,
    startedAt: sample.startedAt,
    observedAt: sample.observedAt,
    outcome: sample.outcome,
    durationLowerBoundMs: sample.durationLowerBoundMs,
    durationMeasurementLost: sample.durationMeasurementLost,
    collectionError: sample.collectionError,
    transport: sample.transport,
    cancellation: sample.cancellation,
    unavailableConversations: sample.unavailableConversations,
    gatewayAttempts: gateway.filter((attempt) => attempt.index === sample.index),
    spans: sample.spans,
    abort: sample.abort,
  }));
const summary = {
  createdAt: new Date().toISOString(),
  model: manifest.model,
  service: manifest.service,
  baseline: manifest.baseline,
  initialBaseline: manifest.initialBaseline,
  externalRestart: manifest.externalRestart,
  dataDigest: manifest.dataDigest,
  expected: manifest.expected,
  primaryComparisonIndices: primaryIndices,
  primaryCompleted: primarySamples.length,
  primaryAttempted: primarySamples.length + primaryFailures.length,
  unattemptedIndices: primaryIndices.filter(
    (index) =>
      !primarySamples.some((sample) => sample.index === index) &&
      !primaryFailures.some((sample) => sample.index === index),
  ),
  stopReason: manifest.stopReason,
  primaryFailures,
  primaryCohortRule:
    'Declared indices, stable deployment, same plugin version/server tree hash and core version as baseline.',
  tokenCaveat:
    'Reported provider/native ledger tokens, not independently verified billable usage. Zero input for a nonempty call is a coverage defect; never interpret it as free input.',
  phaseCaveat:
    'Residual phases include LLM inference/queue/network and harness/persistence; they are not pure model inference timers.',
  modes: modes.map((mode) =>
    aggregate(
      samples.filter((s) => s.mode === mode),
      mode,
    ),
  ),
  primaryModes: modes.map((mode) =>
    aggregate(
      primarySamples.filter((s) => s.mode === mode),
      mode,
      primaryFailures.filter((s) => s.mode === mode),
    ),
  ),
  primaryNodes: ['app1', 'app2'].flatMap((node) =>
    modes.map((mode) =>
      aggregate(
        primarySamples.filter((s) => s.node === node && s.mode === mode),
        node + '/' + mode,
        primaryFailures.filter((s) => s.node === node && s.mode === mode),
      ),
    ),
  ),
  nodes: ['app1', 'app2'].flatMap((node) =>
    modes.map((mode) =>
      aggregate(
        samples.filter((s) => s.node === node && s.mode === mode),
        node + '/' + mode,
      ),
    ),
  ),
  samples,
};
fs.writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(
  JSON.stringify(
    {
      completed: samples.length,
      primaryCompleted: summary.primaryCompleted,
      primaryModes: summary.primaryModes,
      latest: samples.at(-1) && {
        index: samples.at(-1).index,
        durationMs: samples.at(-1).durationMs,
        correct: samples.at(-1).correct,
        strategy: samples.at(-1).actualStrategy,
        maxConcurrency: samples.at(-1).readerMaxConcurrency,
      },
    },
    null,
    2,
  ),
);
