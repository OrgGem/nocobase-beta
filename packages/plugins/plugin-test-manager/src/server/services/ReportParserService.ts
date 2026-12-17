/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { SaxesParser } from 'saxes';
import { isPlainRecord } from '../../shared/diff';
import type {
  CaseArtifactBundle,
  ExternalIngestCasePayload,
  ExternalIngestRunPayload,
  TestReportFormat,
  TestSuiteKind,
} from '../../shared/types';

export class ReportParseError extends Error {
  public readonly status = 400;
  public readonly code = 'REPORT_PARSE_ERROR';

  constructor(message: string) {
    super(`REPORT_PARSE_ERROR: ${message}`);
    this.name = 'ReportParseError';
  }
}

export interface NormalizedIngestReport {
  format: Exclude<TestReportFormat, 'auto'>;
  cases: ExternalIngestCasePayload[];
  runnerError?: string;
}

function sanitizeCaseCode(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 180);
  return cleaned || 'unnamed-case';
}

function inferSuiteKind(toolOrSuiteName: string | undefined, fallback?: TestSuiteKind): TestSuiteKind {
  if (fallback) return fallback;
  const lower = String(toolOrSuiteName || '').toLowerCase();
  if (lower.includes('playwright') || lower.includes('cypress') || lower.includes('e2e') || lower.includes('browser')) {
    return 'e2e_ui';
  }
  if (lower.includes('api') || lower.includes('integration') || lower.includes('http')) {
    return 'api';
  }
  return 'unit';
}

export function parseCtrfReport(
  rawReport: unknown,
  defaults?: { suiteKey?: string; suiteKind?: TestSuiteKind },
): NormalizedIngestReport {
  let root: unknown = rawReport;
  if (typeof rawReport === 'string') {
    try {
      root = JSON.parse(rawReport) as unknown;
    } catch (error) {
      throw new ReportParseError(`Invalid CTRF JSON syntax: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!isPlainRecord(root)) {
    throw new ReportParseError('Invalid CTRF JSON report: expected object');
  }
  const results = isPlainRecord(root.results) ? root.results : root;
  if (!Array.isArray(results.tests)) {
    throw new ReportParseError('Invalid CTRF JSON report: missing results.tests[] array');
  }
  const toolName = isPlainRecord(results.tool) && typeof results.tool.name === 'string' ? results.tool.name : undefined;
  const tests = results.tests;

  const cases: ExternalIngestCasePayload[] = [];
  for (const item of tests) {
    if (!isPlainRecord(item)) continue;
    const rawName = String(item.name || '').trim();
    if (!rawName) continue;

    const suiteRaw = Array.isArray(item.suite)
      ? item.suite.map((s) => String(s)).join(' > ')
      : typeof item.suite === 'string'
        ? item.suite.trim()
        : '';
    const filePath = typeof item.filePath === 'string' && item.filePath.trim() ? item.filePath.trim() : undefined;
    const prefix = suiteRaw || filePath || defaults?.suiteKey || '';
    const code = sanitizeCaseCode(prefix ? `${prefix} :: ${rawName}` : rawName);

    const rawStatus = String(item.status || 'passed').toLowerCase();
    // Final failure MUST remain failed even when item.flaky=true or retries > 0; flaky only applies when final status passed after retry.
    let status: ExternalIngestCasePayload['status'] = 'passed';
    if (rawStatus === 'failed' || rawStatus === 'other' || rawStatus === 'timedout') {
      status = 'failed';
    } else if (rawStatus === 'skipped' || rawStatus === 'pending') {
      status = 'skipped';
    } else if (
      Boolean(item.flaky) ||
      (typeof item.retries === 'number' && item.retries > 0 && rawStatus === 'passed')
    ) {
      status = 'flaky';
    }

    const logs: string[] = [];
    if (Array.isArray(item.stdout)) logs.push(...item.stdout.map(String));
    if (Array.isArray(item.stderr)) logs.push(...item.stderr.map(String));
    const screenshots: string[] = [];
    if (typeof item.screenshot === 'string' && item.screenshot.trim()) {
      screenshots.push(item.screenshot.trim());
    }

    const artifacts: CaseArtifactBundle | undefined =
      logs.length > 0 || screenshots.length > 0
        ? {
            ...(logs.length > 0 ? { logs } : {}),
            ...(screenshots.length > 0 ? { screenshots } : {}),
          }
        : undefined;

    const extraObj = isPlainRecord(item.extra) ? item.extra : undefined;
    const actualOutput = item.actualOutput !== undefined ? item.actualOutput : extraObj?.actualOutput;

    cases.push({
      caseCode: code,
      caseTitle: rawName,
      suiteKey: defaults?.suiteKey || suiteRaw || undefined,
      suiteName: suiteRaw || toolName || undefined,
      suiteKind: inferSuiteKind(toolName || suiteRaw, defaults?.suiteKind),
      filePath,
      status,
      durationMs:
        typeof item.duration === 'number' && Number.isFinite(item.duration)
          ? Math.max(0, Math.round(item.duration))
          : 0,
      ...(actualOutput !== undefined ? { actualOutput } : {}),
      errorMessage: typeof item.message === 'string' && item.message.trim() ? item.message.trim() : undefined,
      stackTrace: typeof item.trace === 'string' && item.trace.trim() ? item.trace.trim() : undefined,
      ...(artifacts ? { artifacts } : {}),
    });
  }

  return { format: 'ctrf', cases };
}

interface PlaywrightSuiteLike {
  title?: string;
  file?: string;
  suites?: unknown[];
  specs?: unknown[];
}

// Mirrors the standalone runner’s inline evidence contract. Never open a path supplied by a remote reporter.
function readPlaywrightEvidence(body: unknown): {
  caseCode?: string;
  caseTitle?: string;
  suiteKey?: string;
  suiteKind?: TestSuiteKind;
  actualOutput?: unknown;
  artifacts: CaseArtifactBundle;
} {
  if (typeof body !== 'string' || !body) {
    throw new ReportParseError('Playwright nocobase-evidence requires an inline attachment body');
  }
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(body, 'base64').toString('utf8'));
  } catch {
    throw new ReportParseError('Invalid encoded Playwright nocobase-evidence');
  }
  if (!isPlainRecord(data)) throw new ReportParseError('Invalid Playwright nocobase-evidence');
  const artifacts: CaseArtifactBundle = {};
  for (const field of ['logs', 'consoleErrors', 'networkErrors'] as const) {
    const values = data[field];
    if (values == null) continue;
    if (!Array.isArray(values) || !values.every((entry) => typeof entry === 'string')) {
      throw new ReportParseError(`Invalid Playwright evidence ${field}`);
    }
    if (values.length) artifacts[field] = values;
  }
  if (data.steps != null) {
    if (
      !Array.isArray(data.steps) ||
      data.steps.some(
        (step) =>
          !isPlainRecord(step) ||
          typeof step.name !== 'string' ||
          typeof step.action !== 'string' ||
          typeof step.passed !== 'boolean' ||
          !Number.isInteger(step.index) ||
          !Number.isFinite(step.durationMs),
      )
    ) {
      throw new ReportParseError('Invalid Playwright evidence steps');
    }
    if (data.steps.length) artifacts.steps = data.steps;
  }
  const suiteKind = data.suiteKind;
  return {
    caseCode: typeof data.caseCode === 'string' ? data.caseCode.trim() : undefined,
    caseTitle: typeof data.caseTitle === 'string' ? data.caseTitle.trim() : undefined,
    suiteKey: typeof data.suiteKey === 'string' ? data.suiteKey.trim() : undefined,
    suiteKind: suiteKind === 'api' || suiteKind === 'unit' || suiteKind === 'e2e_ui' ? suiteKind : undefined,
    actualOutput: data.actualOutput,
    artifacts,
  };
}

function readPlaywrightLog(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  return entries
    .filter(isPlainRecord)
    .map((entry) => {
      if (typeof entry.text === 'string') return entry.text.trimEnd();
      return typeof entry.buffer === 'string' ? Buffer.from(entry.buffer, 'base64').toString('utf8').trimEnd() : '';
    })
    .filter(Boolean);
}

export function parsePlaywrightJsonReport(
  rawReport: unknown,
  defaults?: { suiteKey?: string; suiteKind?: TestSuiteKind },
): NormalizedIngestReport {
  let root: unknown = rawReport;
  if (typeof rawReport === 'string') {
    try {
      root = JSON.parse(rawReport) as unknown;
    } catch (error) {
      throw new ReportParseError(
        `Invalid Playwright JSON syntax: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (!isPlainRecord(root) || !Array.isArray(root.suites)) {
    throw new ReportParseError('Invalid Playwright JSON report: expected suites[] array');
  }

  const cases: ExternalIngestCasePayload[] = [];

  const visitSuite = (suiteObj: PlaywrightSuiteLike, ancestors: string[], parentFile?: string) => {
    const title = typeof suiteObj.title === 'string' ? suiteObj.title.trim() : '';
    const file = typeof suiteObj.file === 'string' && suiteObj.file.trim() ? suiteObj.file.trim() : parentFile;
    const nextAncestors = title && title !== file ? [...ancestors, title] : ancestors;

    if (Array.isArray(suiteObj.specs)) {
      for (const specItem of suiteObj.specs) {
        if (!isPlainRecord(specItem)) continue;
        const specTitle = String(specItem.title || '').trim() || 'spec';
        const specFile = typeof specItem.file === 'string' && specItem.file.trim() ? specItem.file.trim() : file;
        const tests = Array.isArray(specItem.tests) ? specItem.tests : [];

        for (const testItem of tests) {
          if (!isPlainRecord(testItem)) continue;
          const projectName =
            typeof testItem.projectName === 'string' && testItem.projectName.trim() ? testItem.projectName.trim() : '';
          const results = Array.isArray(testItem.results) ? testItem.results.filter(isPlainRecord) : [];
          const lastResult = results.length > 0 ? results[results.length - 1] : undefined;

          const expectedStatus = String(testItem.expectedStatus || 'passed').toLowerCase();
          const declaredOutcome = typeof testItem.status === 'string' ? testItem.status.toLowerCase() : '';
          const lastRunStatus = typeof lastResult?.status === 'string' ? lastResult.status.toLowerCase() : '';

          let status: ExternalIngestCasePayload['status'] = 'passed';
          if (declaredOutcome === 'skipped' || expectedStatus === 'skipped' || lastRunStatus === 'skipped') {
            status = 'skipped';
          } else if (declaredOutcome === 'unexpected') {
            // Covers both normal test failing AND expectedStatus='failed' (test.fail()) unexpectedly passing
            status = 'failed';
          } else if (declaredOutcome === 'flaky') {
            status = 'flaky';
          } else if (declaredOutcome === 'expected') {
            const hadNonExpectedRetry =
              results.length > 1 &&
              results.slice(0, -1).some((r) => String(r.status || '').toLowerCase() !== expectedStatus);
            status = hadNonExpectedRetry ? 'flaky' : 'passed';
          } else if (lastRunStatus) {
            if (lastRunStatus === 'interrupted') {
              status = 'failed';
            } else if (lastRunStatus !== expectedStatus) {
              status = 'failed';
            } else {
              const hadPriorMismatch =
                results.length > 1 &&
                results.slice(0, -1).some((r) => String(r.status || '').toLowerCase() !== expectedStatus);
              status = hadPriorMismatch ? 'flaky' : 'passed';
            }
          } else if (specItem.ok === false) {
            status = 'failed';
          }

          const totalDuration = results.reduce((acc, r) => acc + (typeof r.duration === 'number' ? r.duration : 0), 0);
          const firstError = lastResult?.error ?? (Array.isArray(lastResult?.errors) ? lastResult.errors[0] : null);
          const errObj = isPlainRecord(firstError) ? firstError : undefined;
          let errorMessage = errObj && typeof errObj.message === 'string' ? errObj.message : undefined;
          if (!errorMessage && status === 'failed' && expectedStatus === 'failed' && lastRunStatus === 'passed') {
            errorMessage = 'Expected test to fail (expectedStatus="failed"), but it unexpectedly passed';
          }
          const stackTrace = errObj && typeof errObj.stack === 'string' ? errObj.stack : undefined;

          let evidence: ReturnType<typeof readPlaywrightEvidence> | undefined;
          const screenshots: string[] = [];
          let traceUrl: string | null = null;
          let videoUrl: string | null = null;
          if (lastResult && Array.isArray(lastResult.attachments)) {
            for (const att of lastResult.attachments) {
              if (!isPlainRecord(att)) continue;
              const p = typeof att.path === 'string' ? att.path : '';
              const ct = typeof att.contentType === 'string' ? att.contentType : '';
              if (att.name === 'nocobase-evidence' || ct === 'application/vnd.nocobase.evidence+json') {
                evidence = readPlaywrightEvidence(att.body);
                continue;
              }
              if (!p) continue;
              if (ct.startsWith('image/')) screenshots.push(p);
              else if (ct.includes('zip') || String(att.name || '').includes('trace')) traceUrl = p;
              else if (ct.startsWith('video/')) videoUrl = p;
            }
          }

          const pathParts = [
            ...(projectName ? [`[${projectName}]`] : []),
            ...(specFile ? [specFile] : []),
            ...nextAncestors,
            specTitle,
          ];
          const title = [...nextAncestors, specTitle].join(' > ');
          const codePattern = /\[([A-Za-z0-9][A-Za-z0-9._:-]{1,120})\]/;
          const bracketedCode = codePattern.exec(specTitle)?.[1] ?? codePattern.exec(title)?.[1];
          const artifacts = evidence?.artifacts ?? {};
          const logs = [
            ...readPlaywrightLog(lastResult?.stdout),
            ...readPlaywrightLog(lastResult?.stderr),
            ...(artifacts.logs || []),
          ];
          if (logs.length) artifacts.logs = logs;
          if (screenshots.length) artifacts.screenshots = screenshots;
          if (traceUrl) artifacts.traceUrl = traceUrl;
          if (videoUrl) artifacts.videoUrl = videoUrl;

          cases.push({
            caseCode: sanitizeCaseCode(evidence?.caseCode || bracketedCode || pathParts.join(' > ')),
            caseTitle: evidence?.caseTitle || title,
            suiteKey: evidence?.suiteKey || defaults?.suiteKey || specFile || nextAncestors[0] || 'playwright-e2e',
            suiteName: nextAncestors[0] || specFile || 'Playwright E2E',
            suiteKind: evidence?.suiteKind || defaults?.suiteKind || 'e2e_ui',
            filePath: specFile,
            status,
            durationMs: Math.max(0, Math.round(totalDuration)),
            ...(evidence?.actualOutput !== undefined ? { actualOutput: evidence.actualOutput } : {}),
            errorMessage,
            stackTrace,
            ...(Object.keys(artifacts).length ? { artifacts } : {}),
          });
        }
      }
    }

    if (Array.isArray(suiteObj.suites)) {
      for (const child of suiteObj.suites) {
        if (isPlainRecord(child)) {
          visitSuite(child as PlaywrightSuiteLike, nextAncestors, file);
        }
      }
    }
  };

  for (const s of root.suites) {
    if (isPlainRecord(s)) {
      visitSuite(s as PlaywrightSuiteLike, []);
    }
  }

  let runnerError: string | undefined;
  if (Array.isArray(root.errors) && root.errors.length > 0) {
    const firstErr = root.errors[0];
    if (isPlainRecord(firstErr) && typeof firstErr.message === 'string') {
      runnerError = firstErr.message;
    }
  }

  return {
    format: 'playwright_json',
    cases,
    ...(runnerError ? { runnerError } : {}),
  };
}

export function parseJUnitXmlReport(
  xmlInput: string,
  defaults?: { suiteKey?: string; suiteKind?: TestSuiteKind },
): NormalizedIngestReport {
  const xml = String(xmlInput || '').trim();
  if (!xml.includes('<testcase') && !xml.includes('<testsuite')) {
    throw new ReportParseError('Invalid JUnit XML report: missing <testsuite> or <testcase> elements');
  }

  const cases: ExternalIngestCasePayload[] = [];

  const suites: Array<{ name?: string; file?: string }> = [];
  type Evidence = { attrs: Record<string, string>; body: string };
  let active: { attrs: Record<string, string>; children: Map<string, Evidence> } | undefined;
  let child: Evidence | undefined;
  const parser = new SaxesParser({ xmlns: false });
  parser.on('opentag', ({ name, attributes }) => {
    if (name === 'testsuite' || name === 'testsuites') {
      const parent = suites[suites.length - 1];
      suites.push({
        name: attributes.name || parent?.name,
        file: attributes.file || attributes.filepath || parent?.file,
      });
    } else if (name === 'testcase') {
      if (active) throw new ReportParseError('Nested JUnit testcase');
      active = { attrs: attributes, children: new Map() };
    } else if (active && !child) {
      child = { attrs: attributes, body: '' };
      active.children.set(name, child);
    }
  });
  const appendText = (value: string) => {
    if (child) child.body += value;
  };
  parser.on('text', appendText);
  parser.on('cdata', appendText);
  parser.on('closetag', ({ name }) => {
    if (name === 'testsuite' || name === 'testsuites') {
      suites.pop();
    } else if (name === 'testcase' && active) {
      const { attrs, children } = active;
      const { name: suiteName, file: suiteFile } = suites[suites.length - 1] ?? {};
      active = undefined;
      const rawName = (attrs.name || '').trim() || 'testcase';
      const classname = (attrs.classname || suiteName || '').trim();
      const filePath = (attrs.file || attrs.filepath || suiteFile || '').trim() || undefined;
      const timeSec = Number.parseFloat(attrs.time || '0');
      const durationMs = Number.isFinite(timeSec) && timeSec > 0 ? Math.round(timeSec * 1000) : 0;

      const failureEl = children.get('failure');
      const errorEl = children.get('error');
      const skippedEl = children.get('skipped');
      const flakyEl = children.get('flakyFailure') || children.get('flakyError') || children.get('rerunFailure');
      const sysOut = children.get('system-out');
      const sysErr = children.get('system-err');

      let status: ExternalIngestCasePayload['status'] = 'passed';
      let errorMessage: string | undefined;
      let stackTrace: string | undefined;

      if (failureEl || errorEl) {
        const activeErr = failureEl || errorEl;
        status = 'failed';
        errorMessage = activeErr?.attrs.message || activeErr?.body.split('\n')[0] || 'Test failed';
        stackTrace = activeErr?.body || undefined;
      } else if (skippedEl) {
        status = 'skipped';
        errorMessage = skippedEl.attrs.message || undefined;
      } else if (flakyEl) {
        status = 'flaky';
      }

      const logs: string[] = [];
      if (sysOut?.body) logs.push(sysOut.body);
      if (sysErr?.body) logs.push(sysErr.body);

      const codePrefix = classname || filePath || suiteName || defaults?.suiteKey || '';
      const caseCode = sanitizeCaseCode(codePrefix && codePrefix !== rawName ? `${codePrefix} :: ${rawName}` : rawName);

      cases.push({
        caseCode,
        caseTitle: rawName,
        suiteKey: defaults?.suiteKey || suiteName || classname || filePath || undefined,
        suiteName: suiteName || classname || filePath || undefined,
        suiteKind: inferSuiteKind(suiteName || classname || filePath, defaults?.suiteKind),
        filePath,
        status,
        durationMs,
        errorMessage,
        stackTrace,
        ...(logs.length > 0 ? { artifacts: { logs } } : {}),
      });
    } else if (active?.children.get(name) === child) {
      child = undefined;
    }
  });
  try {
    parser.write(xml).close();
  } catch (error) {
    throw new ReportParseError(`Invalid JUnit XML: ${error instanceof Error ? error.message : String(error)}`);
  }

  return { format: 'junit_xml', cases };
}

export function normalizeExternalIngestPayload(payload: Partial<ExternalIngestRunPayload>): NormalizedIngestReport {
  const requestedFormat: TestReportFormat = payload.format || 'auto';
  const defaults = {
    suiteKey: payload.suiteKey,
    suiteKind: payload.suiteKind,
  };

  if (
    requestedFormat === 'junit_xml' ||
    (requestedFormat === 'auto' && typeof payload.xml === 'string' && payload.xml.trim().startsWith('<'))
  ) {
    const rawXml = typeof payload.xml === 'string' ? payload.xml : String(payload.report || '');
    return parseJUnitXmlReport(rawXml, defaults);
  }

  if (requestedFormat === 'auto' && typeof payload.report === 'string' && payload.report.trim().startsWith('<')) {
    return parseJUnitXmlReport(payload.report, defaults);
  }

  if (requestedFormat === 'ctrf') {
    return parseCtrfReport(payload.report ?? payload, defaults);
  }

  if (requestedFormat === 'playwright_json') {
    return parsePlaywrightJsonReport(payload.report ?? payload, defaults);
  }

  let candidateObj: unknown = payload.report ?? payload;
  if (typeof payload.report === 'string' && payload.report.trim().startsWith('{')) {
    try {
      candidateObj = JSON.parse(payload.report) as unknown;
    } catch (error) {
      throw new ReportParseError(
        `Invalid JSON report string: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (requestedFormat === 'auto' && isPlainRecord(candidateObj)) {
    if (
      candidateObj.reportFormat === 'CTRF' ||
      (isPlainRecord(candidateObj.results) && Array.isArray(candidateObj.results.tests))
    ) {
      return parseCtrfReport(candidateObj, defaults);
    }
    if (Array.isArray(candidateObj.suites) && !Array.isArray(candidateObj.cases)) {
      return parsePlaywrightJsonReport(candidateObj, defaults);
    }
  }

  const cases = Array.isArray(payload.cases)
    ? payload.cases
    : isPlainRecord(candidateObj) && Array.isArray(candidateObj.cases)
      ? (candidateObj.cases as ExternalIngestCasePayload[])
      : null;

  if (!cases) {
    throw new ReportParseError('Ingest payload requires cases[], CTRF JSON, Playwright JSON, or JUnit XML');
  }

  return {
    format: 'native',
    cases,
    ...(payload.runnerError ? { runnerError: payload.runnerError } : {}),
  };
}
