/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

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

function decodeXmlEntities(text: string): string {
  const unwrapped = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return unwrapped
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function parseXmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  const len = attrText.length;

  while (i < len) {
    while (i < len && /\s/.test(attrText[i])) i += 1;
    if (i >= len) break;

    const keyStart = i;
    while (i < len && /[a-zA-Z0-9_.:-]/.test(attrText[i])) i += 1;
    const key = attrText.slice(keyStart, i);
    if (!key) {
      throw new ReportParseError(`Unexpected character "${attrText[i]}" in XML attribute list`);
    }

    while (i < len && /\s/.test(attrText[i])) i += 1;
    if (attrText[i] !== '=') {
      attrs[key] = '';
      continue;
    }
    i += 1;
    while (i < len && /\s/.test(attrText[i])) i += 1;
    const quote = attrText[i];
    if (quote !== '"' && quote !== "'") {
      throw new ReportParseError(`Unquoted attribute value for "${key}" in XML`);
    }
    i += 1;
    const valStart = i;
    while (i < len && attrText[i] !== quote) i += 1;
    if (i >= len) {
      throw new ReportParseError(`Unterminated XML attribute quote for "${key}"`);
    }
    attrs[key] = decodeXmlEntities(attrText.slice(valStart, i));
    i += 1;
  }

  return attrs;
}

interface ScannedXmlElement {
  attrs: Record<string, string>;
  innerXml: string;
}

function scanTopLevelElementsByTag(xml: string, targetTag: string, skipSubtreeTags?: Set<string>): ScannedXmlElement[] {
  const results: ScannedXmlElement[] = [];
  const lowerTarget = targetTag.toLowerCase();
  const len = xml.length;
  let i = 0;

  const findTagOpenClose = (startIdx: number): { endIdx: number; selfClosing: boolean; attrRaw: string } => {
    let pos = startIdx;
    let inQuote: string | null = null;
    while (pos < len) {
      const ch = xml[pos];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
        pos += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        pos += 1;
        continue;
      }
      if (ch === '>') {
        const rawSlice = xml.slice(startIdx, pos);
        const trimmed = rawSlice.trimEnd();
        const selfClosing = trimmed.endsWith('/');
        const attrRaw = selfClosing ? trimmed.slice(0, -1) : rawSlice;
        return { endIdx: pos + 1, selfClosing, attrRaw };
      }
      pos += 1;
    }
    throw new ReportParseError(`Unterminated opening <${targetTag}> tag in XML`);
  };

  while (i < len) {
    const openAngle = xml.indexOf('<', i);
    if (openAngle === -1) break;

    if (xml.startsWith('<!--', openAngle)) {
      const closeComment = xml.indexOf('-->', openAngle + 4);
      if (closeComment === -1) throw new ReportParseError('Unterminated XML comment');
      i = closeComment + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', openAngle)) {
      const closeCdata = xml.indexOf(']]>', openAngle + 9);
      if (closeCdata === -1) throw new ReportParseError('Unterminated XML CDATA section');
      i = closeCdata + 3;
      continue;
    }
    if (xml.startsWith('<?', openAngle)) {
      const closePi = xml.indexOf('?>', openAngle + 2);
      if (closePi === -1) throw new ReportParseError('Unterminated XML processing instruction');
      i = closePi + 2;
      continue;
    }

    let nameEnd = openAngle + 1;
    if (xml[nameEnd] === '/') {
      const closeBracket = xml.indexOf('>', nameEnd);
      if (closeBracket === -1) throw new ReportParseError('Unterminated closing XML tag');
      i = closeBracket + 1;
      continue;
    }

    while (nameEnd < len && /[a-zA-Z0-9_.:-]/.test(xml[nameEnd])) {
      nameEnd += 1;
    }
    const tagName = xml.slice(openAngle + 1, nameEnd).toLowerCase();
    const afterChar = xml[nameEnd] || '';

    if (tagName !== lowerTarget || (afterChar && !/[\s/>]/.test(afterChar))) {
      const skipHeader = findTagOpenClose(nameEnd);
      if (!skipHeader.selfClosing && skipSubtreeTags?.has(tagName) && (!afterChar || /[\s/>]/.test(afterChar))) {
        let skipDepth = 1;
        let skipCursor = skipHeader.endIdx;
        while (skipCursor < len && skipDepth > 0) {
          const nextAng = xml.indexOf('<', skipCursor);
          if (nextAng === -1) break;
          if (xml.startsWith('<!--', nextAng)) {
            const cc = xml.indexOf('-->', nextAng + 4);
            if (cc === -1) throw new ReportParseError('Unterminated XML comment');
            skipCursor = cc + 3;
            continue;
          }
          if (xml.startsWith('<![CDATA[', nextAng)) {
            const cd = xml.indexOf(']]>', nextAng + 9);
            if (cd === -1) throw new ReportParseError('Unterminated XML CDATA section');
            skipCursor = cd + 3;
            continue;
          }
          if (xml[nextAng + 1] === '/') {
            let cEnd = nextAng + 2;
            while (cEnd < len && /[a-zA-Z0-9_.:-]/.test(xml[cEnd])) cEnd += 1;
            const cName = xml.slice(nextAng + 2, cEnd).toLowerCase();
            const cb = xml.indexOf('>', cEnd);
            if (cb === -1) throw new ReportParseError(`Unterminated </${cName}> tag in XML`);
            if (cName === tagName) skipDepth -= 1;
            skipCursor = cb + 1;
            continue;
          }
          let chEnd = nextAng + 1;
          while (chEnd < len && /[a-zA-Z0-9_.:-]/.test(xml[chEnd])) chEnd += 1;
          const chName = xml.slice(nextAng + 1, chEnd).toLowerCase();
          const chAfter = xml[chEnd] || '';
          const chHdr = findTagOpenClose(chEnd);
          if (chName === tagName && (!chAfter || /[\s/>]/.test(chAfter)) && !chHdr.selfClosing) {
            skipDepth += 1;
          }
          skipCursor = chHdr.endIdx;
        }
        i = skipCursor;
        continue;
      }
      i = skipHeader.endIdx;
      continue;
    }

    const openHeader = findTagOpenClose(nameEnd);
    const attrs = parseXmlAttributes(openHeader.attrRaw);
    if (openHeader.selfClosing) {
      results.push({ attrs, innerXml: '' });
      i = openHeader.endIdx;
      continue;
    }

    // Scan until matching </targetTag> accounting for nested same-name elements, comments, and CDATA
    let depth = 1;
    let cursor = openHeader.endIdx;
    let bodyEnd = -1;
    let afterCloseIdx = -1;

    while (cursor < len && depth > 0) {
      const nextAngle = xml.indexOf('<', cursor);
      if (nextAngle === -1) break;

      if (xml.startsWith('<!--', nextAngle)) {
        const closeComment = xml.indexOf('-->', nextAngle + 4);
        if (closeComment === -1) throw new ReportParseError('Unterminated XML comment');
        cursor = closeComment + 3;
        continue;
      }
      if (xml.startsWith('<![CDATA[', nextAngle)) {
        const closeCdata = xml.indexOf(']]>', nextAngle + 9);
        if (closeCdata === -1) throw new ReportParseError('Unterminated XML CDATA section');
        cursor = closeCdata + 3;
        continue;
      }

      if (xml[nextAngle + 1] === '/') {
        let closeNameEnd = nextAngle + 2;
        while (closeNameEnd < len && /[a-zA-Z0-9_.:-]/.test(xml[closeNameEnd])) {
          closeNameEnd += 1;
        }
        const closeName = xml.slice(nextAngle + 2, closeNameEnd).toLowerCase();
        const closeBracket = xml.indexOf('>', closeNameEnd);
        if (closeBracket === -1) throw new ReportParseError(`Unterminated </${closeName}> tag in XML`);
        if (closeName === lowerTarget) {
          depth -= 1;
          if (depth === 0) {
            bodyEnd = nextAngle;
            afterCloseIdx = closeBracket + 1;
            break;
          }
        }
        cursor = closeBracket + 1;
        continue;
      }

      let childNameEnd = nextAngle + 1;
      while (childNameEnd < len && /[a-zA-Z0-9_.:-]/.test(xml[childNameEnd])) {
        childNameEnd += 1;
      }
      const childTag = xml.slice(nextAngle + 1, childNameEnd).toLowerCase();
      const childChar = xml[childNameEnd] || '';
      const childHeader = findTagOpenClose(childNameEnd);
      if (childTag === lowerTarget && (!childChar || /[\s/>]/.test(childChar)) && !childHeader.selfClosing) {
        depth += 1;
      }
      cursor = childHeader.endIdx;
    }

    if (depth !== 0 || bodyEnd === -1 || afterCloseIdx === -1) {
      throw new ReportParseError(`Unclosed <${targetTag}> element in JUnit XML`);
    }

    results.push({
      attrs,
      innerXml: xml.slice(openHeader.endIdx, bodyEnd),
    });
    i = afterCloseIdx;
  }

  return results;
}

function extractFirstChildElement(
  innerXml: string,
  tagName: string,
): { attrs: Record<string, string>; body: string } | null {
  const matches = scanTopLevelElementsByTag(innerXml, tagName);
  if (matches.length === 0) return null;
  return {
    attrs: matches[0].attrs,
    body: decodeXmlEntities(matches[0].innerXml).trim(),
  };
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
          const errObj = lastResult && isPlainRecord(lastResult.error) ? lastResult.error : undefined;
          let errorMessage = errObj && typeof errObj.message === 'string' ? errObj.message : undefined;
          if (!errorMessage && status === 'failed' && expectedStatus === 'failed' && lastRunStatus === 'passed') {
            errorMessage = 'Expected test to fail (expectedStatus="failed"), but it unexpectedly passed';
          }
          const stackTrace = errObj && typeof errObj.stack === 'string' ? errObj.stack : undefined;

          const screenshots: string[] = [];
          let traceUrl: string | null = null;
          let videoUrl: string | null = null;
          if (lastResult && Array.isArray(lastResult.attachments)) {
            for (const att of lastResult.attachments) {
              if (!isPlainRecord(att)) continue;
              const p = typeof att.path === 'string' ? att.path : '';
              const ct = typeof att.contentType === 'string' ? att.contentType : '';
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
          const fullCode = sanitizeCaseCode(pathParts.join(' > '));

          cases.push({
            caseCode: fullCode,
            caseTitle: [...nextAncestors, specTitle].join(' > ') || specTitle,
            suiteKey: defaults?.suiteKey || specFile || nextAncestors[0] || 'playwright-e2e',
            suiteName: nextAncestors[0] || specFile || 'Playwright E2E',
            suiteKind: defaults?.suiteKind || 'e2e_ui',
            filePath: specFile,
            status,
            durationMs: Math.max(0, Math.round(totalDuration)),
            errorMessage,
            stackTrace,
            ...(screenshots.length > 0 || traceUrl || videoUrl
              ? {
                  artifacts: {
                    ...(screenshots.length > 0 ? { screenshots } : {}),
                    ...(traceUrl ? { traceUrl } : {}),
                    ...(videoUrl ? { videoUrl } : {}),
                  },
                }
              : {}),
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

  const collectTestCasesFromNodes = (caseNodes: ScannedXmlElement[], suiteName?: string, suiteFile?: string): void => {
    for (const node of caseNodes) {
      const attrs = node.attrs;
      const inner = node.innerXml;
      const rawName = (attrs.name || '').trim() || 'testcase';
      const classname = (attrs.classname || suiteName || '').trim();
      const filePath = (attrs.file || attrs.filepath || suiteFile || '').trim() || undefined;
      const timeSec = Number.parseFloat(attrs.time || '0');
      const durationMs = Number.isFinite(timeSec) && timeSec > 0 ? Math.round(timeSec * 1000) : 0;

      const failureEl = extractFirstChildElement(inner, 'failure');
      const errorEl = extractFirstChildElement(inner, 'error');
      const skippedEl = extractFirstChildElement(inner, 'skipped');
      const flakyEl =
        extractFirstChildElement(inner, 'flakyFailure') ||
        extractFirstChildElement(inner, 'flakyError') ||
        extractFirstChildElement(inner, 'rerunFailure');
      const sysOut = extractFirstChildElement(inner, 'system-out');
      const sysErr = extractFirstChildElement(inner, 'system-err');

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
    }
  };

  const NESTED_SUITE_SKIP = new Set(['testsuite']);
  const visitSuiteElements = (suiteElements: ScannedXmlElement[], inheritedFile?: string): void => {
    for (const suiteEl of suiteElements) {
      const suiteName = suiteEl.attrs.name;
      const suiteFile = suiteEl.attrs.file || suiteEl.attrs.filepath || inheritedFile;
      const directCases = scanTopLevelElementsByTag(suiteEl.innerXml, 'testcase', NESTED_SUITE_SKIP);
      collectTestCasesFromNodes(directCases, suiteName, suiteFile);

      const nestedSuites = scanTopLevelElementsByTag(suiteEl.innerXml, 'testsuite');
      if (nestedSuites.length > 0) {
        visitSuiteElements(nestedSuites, suiteFile);
      }
    }
  };

  const rootTestSuitesWrappers = scanTopLevelElementsByTag(xml, 'testsuites');
  if (rootTestSuitesWrappers.length > 0) {
    for (const wrapper of rootTestSuitesWrappers) {
      const suitesInWrapper = scanTopLevelElementsByTag(wrapper.innerXml, 'testsuite');
      if (suitesInWrapper.length > 0) {
        visitSuiteElements(suitesInWrapper, wrapper.attrs.file);
      } else {
        const directCases = scanTopLevelElementsByTag(wrapper.innerXml, 'testcase');
        collectTestCasesFromNodes(directCases, wrapper.attrs.name, wrapper.attrs.file);
      }
    }
  } else {
    const topSuites = scanTopLevelElementsByTag(xml, 'testsuite');
    if (topSuites.length > 0) {
      visitSuiteElements(topSuites);
    } else {
      const bareCases = scanTopLevelElementsByTag(xml, 'testcase');
      collectTestCasesFromNodes(bareCases);
    }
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
