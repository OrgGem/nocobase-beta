/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
  CaseArtifactBundle,
  ExternalIngestCasePayload,
  NocoBaseEvidencePayload,
  PlaywrightJsonAttachment,
  PlaywrightJsonReport,
  PlaywrightJsonResult,
  PlaywrightJsonSuite,
  TestRunManifest,
  TestRunManifestCaseItem,
  TestSuiteKind,
} from './types';

export const NOCOBASE_EVIDENCE_CONTENT_TYPE = 'application/vnd.nocobase.evidence+json';

const BRACKETED_CASE_CODE_RE = /\[([A-Za-z0-9][A-Za-z0-9._:-]{1,120})\]/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function sanitizeCaseCode(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 180);
  return cleaned || 'unnamed-case';
}

export function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface ResolvedPlaywrightSelection {
  grep?: string;
  specFiles: string[];
  hasDeclarativeApiCases: boolean;
}

export function buildPlaywrightFilterFromManifest(params: {
  manifest: TestRunManifest | null;
  explicitGrep?: string;
  selectiveFilterEnabled: boolean;
  projectRoot: string;
}): ResolvedPlaywrightSelection {
  if (params.explicitGrep && params.explicitGrep.trim()) {
    return {
      grep: params.explicitGrep.trim(),
      specFiles: [],
      hasDeclarativeApiCases: Boolean(
        params.manifest?.cases.some((c) => c.suiteKind === 'api' && Boolean(c.endpointPath)),
      ),
    };
  }

  const cases = params.manifest?.cases ?? [];
  if (!params.selectiveFilterEnabled || cases.length === 0) {
    return {
      grep: undefined,
      specFiles: [],
      hasDeclarativeApiCases: cases.some((c) => c.suiteKind === 'api' && Boolean(c.endpointPath)),
    };
  }

  const hasDeclarativeApiCases = cases.some((c) => c.suiteKind === 'api' && Boolean(c.endpointPath));
  const grepParts = new Set<string>();
  const specFiles = new Set<string>();

  for (const item of cases) {
    if (item.gitFilePath && item.gitFilePath.trim()) {
      const candidate = path.resolve(params.projectRoot, item.gitFilePath.trim());
      if (candidate.startsWith(params.projectRoot) && fs.existsSync(candidate)) {
        specFiles.add(path.relative(params.projectRoot, candidate).replace(/\\/g, '/'));
      }
    }

    if (item.playwrightGrep && item.playwrightGrep.trim()) {
      grepParts.add(`(?:${item.playwrightGrep.trim()})`);
    } else if (item.suiteKind === 'api' && item.endpointPath) {
      grepParts.add(escapeRegExp(`[${item.caseCode}]`));
    } else if (item.caseCode && !item.autoDiscovered) {
      grepParts.add(escapeRegExp(item.caseCode));
    }
  }

  if (hasDeclarativeApiCases && specFiles.size > 0) {
    const declarativeSpec = 'tests/catalog/manifest-driven.spec.ts';
    if (fs.existsSync(path.resolve(params.projectRoot, declarativeSpec))) {
      specFiles.add(declarativeSpec);
    }
  }

  return {
    grep: grepParts.size > 0 ? [...grepParts].join('|') : undefined,
    specFiles: [...specFiles],
    hasDeclarativeApiCases,
  };
}

function readEvidenceAttachment(att: PlaywrightJsonAttachment): NocoBaseEvidencePayload | null {
  try {
    let rawJson = '';
    if (typeof att.body === 'string' && att.body.length > 0) {
      rawJson = Buffer.from(att.body, 'base64').toString('utf8');
    } else if (typeof att.path === 'string' && att.path && fs.existsSync(att.path)) {
      rawJson = fs.readFileSync(att.path, 'utf8');
    }
    if (!rawJson) return null;
    const parsed = JSON.parse(rawJson) as unknown;
    return isPlainObject(parsed) ? (parsed as unknown as NocoBaseEvidencePayload) : null;
  } catch {
    return null;
  }
}

function extractResultStreamLines(entries: Array<{ text?: string; buffer?: string }> | undefined): string[] {
  if (!Array.isArray(entries)) return [];
  const lines: string[] = [];
  for (const entry of entries) {
    if (typeof entry?.text === 'string' && entry.text.trim()) {
      lines.push(entry.text.trimEnd());
    } else if (typeof entry?.buffer === 'string' && entry.buffer) {
      const decoded = Buffer.from(entry.buffer, 'base64').toString('utf8').trimEnd();
      if (decoded) lines.push(decoded);
    }
  }
  return lines;
}

function matchManifestCase(
  manifestCases: TestRunManifestCaseItem[],
  candidateCodes: string[],
  fullTitle: string,
): TestRunManifestCaseItem | undefined {
  for (const candidate of candidateCodes) {
    const exact = manifestCases.find((c) => c.caseCode === candidate);
    if (exact) return exact;
  }

  for (const item of manifestCases) {
    if (fullTitle.includes(`[${item.caseCode}]`)) {
      return item;
    }
    if (item.playwrightGrep && item.playwrightGrep.trim()) {
      try {
        const re = new RegExp(item.playwrightGrep.trim());
        if (re.test(fullTitle)) {
          return item;
        }
      } catch {
        if (fullTitle.includes(item.playwrightGrep.trim())) {
          return item;
        }
      }
    }
  }

  return undefined;
}

function resolvePlaywrightOutcome(
  expectedStatusRaw: string | undefined,
  declaredOutcomeRaw: string | undefined,
  results: PlaywrightJsonResult[],
  specOk: boolean | undefined,
): 'passed' | 'failed' | 'flaky' | 'skipped' {
  const expectedStatus = String(expectedStatusRaw || 'passed').toLowerCase();
  const declaredOutcome = String(declaredOutcomeRaw || '').toLowerCase();
  const lastResult = results.length > 0 ? results[results.length - 1] : undefined;
  const lastRunStatus = String(lastResult?.status || '').toLowerCase();

  if (declaredOutcome === 'skipped' || expectedStatus === 'skipped' || lastRunStatus === 'skipped') {
    return 'skipped';
  }
  if (declaredOutcome === 'unexpected') {
    return 'failed';
  }
  if (declaredOutcome === 'flaky') {
    return 'flaky';
  }
  if (declaredOutcome === 'expected') {
    const hadRetryFailure =
      results.length > 1 &&
      results.slice(0, -1).some((r) => String(r.status || '').toLowerCase() !== expectedStatus);
    return hadRetryFailure ? 'flaky' : 'passed';
  }
  if (lastRunStatus) {
    if (lastRunStatus === 'interrupted' || lastRunStatus !== expectedStatus) {
      return 'failed';
    }
    const hadPriorMismatch =
      results.length > 1 &&
      results.slice(0, -1).some((r) => String(r.status || '').toLowerCase() !== expectedStatus);
    return hadPriorMismatch ? 'flaky' : 'passed';
  }
  return specOk === false ? 'failed' : 'passed';
}

export function mapPlaywrightJsonToIngestCases(
  rawReport: PlaywrightJsonReport,
  options?: {
    manifest?: TestRunManifest | null;
    defaultSuiteKey?: string;
    defaultSuiteKind?: TestSuiteKind;
    inlineEvidence?: boolean;
  },
): { cases: ExternalIngestCasePayload[]; runnerError?: string } {
  const manifestCases = options?.manifest?.cases ?? [];
  const cases: ExternalIngestCasePayload[] = [];
  const usedManifestCaseCodes = new Set<string>();

  const visitSuite = (suiteObj: PlaywrightJsonSuite, ancestors: string[], parentFile?: string) => {
    const title = typeof suiteObj.title === 'string' ? suiteObj.title.trim() : '';
    const file = typeof suiteObj.file === 'string' && suiteObj.file.trim() ? suiteObj.file.trim() : parentFile;
    const nextAncestors = title && title !== file ? [...ancestors, title] : ancestors;

    if (Array.isArray(suiteObj.specs)) {
      for (const specItem of suiteObj.specs) {
        const specTitle = String(specItem.title || '').trim() || 'spec';
        const specFile = typeof specItem.file === 'string' && specItem.file.trim() ? specItem.file.trim() : file;
        const tests = Array.isArray(specItem.tests) ? specItem.tests : [];

        for (const testItem of tests) {
          const projectName =
            typeof testItem.projectName === 'string' && testItem.projectName.trim()
              ? testItem.projectName.trim()
              : '';
          const results = Array.isArray(testItem.results) ? testItem.results : [];
          const lastResult = results.length > 0 ? results[results.length - 1] : undefined;

          const status = resolvePlaywrightOutcome(
            testItem.expectedStatus,
            testItem.status,
            results,
            specItem.ok,
          );

          const totalDuration = results.reduce(
            (acc, r) => acc + (typeof r.duration === 'number' && Number.isFinite(r.duration) ? r.duration : 0),
            0,
          );

          const primaryErr =
            lastResult?.error ??
            (Array.isArray(lastResult?.errors) && lastResult.errors.length > 0 ? lastResult.errors[0] : undefined);
          const errorMessage =
            typeof primaryErr?.message === 'string' && primaryErr.message.trim()
              ? primaryErr.message.trim()
              : undefined;
          const stackTrace =
            typeof primaryErr?.stack === 'string' && primaryErr.stack.trim() ? primaryErr.stack.trim() : undefined;

          const screenshots: string[] = [];
          let traceUrl: string | null = null;
          let videoUrl: string | null = null;
          let evidence: NocoBaseEvidencePayload | null = null;

          for (const att of lastResult?.attachments ?? []) {
            const ct = String(att.contentType || '');
            if (ct === NOCOBASE_EVIDENCE_CONTENT_TYPE || att.name === 'nocobase-evidence') {
              evidence = readEvidenceAttachment(att);
              if (!evidence) throw new Error('Invalid nocobase-evidence attachment');
              continue;
            }
            const attPath = typeof att.path === 'string' ? att.path.trim() : '';
            if (!attPath) continue;
            if (ct.startsWith('image/')) {
              screenshots.push(attPath);
            } else if (ct.includes('zip') || String(att.name || '').includes('trace')) {
              traceUrl = attPath;
            } else if (ct.startsWith('video/')) {
              videoUrl = attPath;
            }
          }

          const streamLogs = [
            ...extractResultStreamLines(lastResult?.stdout),
            ...extractResultStreamLines(lastResult?.stderr),
            ...(evidence?.logs ?? []),
          ];

          const fullTitle = [...nextAncestors, specTitle].join(' > ') || specTitle;
          const bracketMatch = BRACKETED_CASE_CODE_RE.exec(specTitle) ?? BRACKETED_CASE_CODE_RE.exec(fullTitle);
          const defaultPathCode = sanitizeCaseCode(
            [
              ...(projectName ? [`[${projectName}]`] : []),
              ...(specFile ? [specFile] : []),
              ...nextAncestors,
              specTitle,
            ].join(' > '),
          );

          const candidateCodes = [
            ...(evidence?.caseCode ? [evidence.caseCode.trim()] : []),
            ...(bracketMatch?.[1] ? [bracketMatch[1].trim()] : []),
            defaultPathCode,
          ];

          const availableManifest = manifestCases.filter((m) => !usedManifestCaseCodes.has(m.caseCode));
          const matchedManifest = matchManifestCase(availableManifest, candidateCodes, fullTitle);
          if (matchedManifest) {
            usedManifestCaseCodes.add(matchedManifest.caseCode);
          }

          const resolvedCode = sanitizeCaseCode(
            evidence?.caseCode || matchedManifest?.caseCode || bracketMatch?.[1] || defaultPathCode,
          );

          const artifacts: CaseArtifactBundle = {};
          let hasArtifacts = false;
          if (screenshots.length > 0) {
            artifacts.screenshots = screenshots;
            hasArtifacts = true;
          }
          if (traceUrl) {
            artifacts.traceUrl = traceUrl;
            hasArtifacts = true;
          }
          if (videoUrl) {
            artifacts.videoUrl = videoUrl;
            hasArtifacts = true;
          }
          if (evidence?.steps && evidence.steps.length > 0) {
            artifacts.steps = evidence.steps;
            hasArtifacts = true;
          }
          if (evidence?.consoleErrors && evidence.consoleErrors.length > 0) {
            artifacts.consoleErrors = evidence.consoleErrors;
            hasArtifacts = true;
          }
          if (evidence?.networkErrors && evidence.networkErrors.length > 0) {
            artifacts.networkErrors = evidence.networkErrors;
            hasArtifacts = true;
          }
          if (streamLogs.length > 0) {
            artifacts.logs = streamLogs;
            hasArtifacts = true;
          }

          const mapped: ExternalIngestCasePayload = {
            caseCode: resolvedCode,
            caseTitle: matchedManifest?.title || fullTitle,
            suiteKey:
              evidence?.suiteKey ||
              matchedManifest?.suiteKey ||
              options?.defaultSuiteKey ||
              specFile ||
              nextAncestors[0] ||
              'playwright-e2e',
            suiteName: nextAncestors[0] || specFile || 'Playwright E2E',
            suiteKind:
              evidence?.suiteKind ||
              matchedManifest?.suiteKind ||
              options?.defaultSuiteKind ||
              'e2e_ui',
            filePath: specFile,
            status,
            durationMs: Math.max(0, Math.round(totalDuration)),
            ...(evidence?.actualOutput !== undefined ? { actualOutput: evidence.actualOutput } : {}),
            ...(errorMessage ? { errorMessage } : {}),
            ...(stackTrace ? { stackTrace } : {}),
            ...(hasArtifacts ? { artifacts } : {}),
          };
          cases.push(mapped);

          // A remote parser cannot use runner-local files or resolve the catalog grep without the manifest.
          if (options?.inlineEvidence && lastResult && (evidence || matchedManifest)) {
            const inline = {
              ...evidence,
              caseCode: mapped.caseCode,
              caseTitle: mapped.caseTitle,
              suiteKey: mapped.suiteKey,
              suiteKind: mapped.suiteKind,
            };
            lastResult.attachments = (lastResult.attachments ?? []).filter(
              (att) => att.contentType !== NOCOBASE_EVIDENCE_CONTENT_TYPE && att.name !== 'nocobase-evidence',
            );
            lastResult.attachments.push({
              name: 'nocobase-evidence',
              contentType: NOCOBASE_EVIDENCE_CONTENT_TYPE,
              body: Buffer.from(JSON.stringify(inline), 'utf8').toString('base64'),
            });
          }
        }
      }
    }

    if (Array.isArray(suiteObj.suites)) {
      for (const child of suiteObj.suites) {
        visitSuite(child, nextAncestors, file);
      }
    }
  };

  for (const topSuite of rawReport.suites ?? []) {
    visitSuite(topSuite, []);
  }

  let runnerError: string | undefined;
  if (Array.isArray(rawReport.errors) && rawReport.errors.length > 0) {
    const firstMsg = rawReport.errors.map((e) => e.message).find((m): m is string => Boolean(m && m.trim()));
    if (firstMsg && cases.length === 0) {
      runnerError = firstMsg.trim();
    }
  }

  return {
    cases,
    ...(runnerError ? { runnerError } : {}),
  };
}
