// SPDX-License-Identifier: Apache-2.0

import { isRecord } from './contracts';

export const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'findings', 'coverage'],
  properties: {
    verdict: { type: 'string', enum: ['findings', 'no_findings'] },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'severity', 'file', 'line', 'description', 'recommendation'],
        properties: {
          title: { type: 'string' },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
          file: { type: 'string' },
          line: { type: 'integer', minimum: 1 },
          description: { type: 'string' },
          recommendation: { type: 'string' },
        },
      },
    },
    coverage: {
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'limitations'],
      properties: { summary: { type: 'string' }, limitations: { type: 'array', items: { type: 'string' } } },
    },
  },
};

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];

export type Finding = {
  title: string;
  severity: string;
  file: string;
  line: number;
  description: string;
  recommendation: string;
};
export type StructuredReview = {
  verdict: 'findings' | 'no_findings';
  findings: Finding[];
  coverage: { summary: string; limitations: string[] };
};

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function lineNumber(value: unknown): number | null {
  const line = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  return typeof line === 'number' && Number.isSafeInteger(line) && line >= 1 ? line : null;
}

/**
 * Parse an LLM review into a fresh, normalized object. Unknown keys are dropped (never rendered), the verdict is derived
 * from the findings, and blank limitations are ignored, so harmless provider deviations do not fail the review.
 */
export function parseReview(value: unknown): StructuredReview {
  if (!isRecord(value) || !Array.isArray(value.findings) || !isRecord(value.coverage)) {
    throw new Error('Review output must be structured and include findings and coverage');
  }
  const { findings, coverage } = value;
  if (!nonempty(coverage.summary) || (coverage.limitations != null && !Array.isArray(coverage.limitations))) {
    throw new Error('Review coverage and limitations are required');
  }
  const limitations = Array.isArray(coverage.limitations)
    ? coverage.limitations.filter(nonempty).map((item) => item.trim())
    : [];
  const normalized = findings.map((finding: unknown): Finding => {
    const severity =
      isRecord(finding) && typeof finding.severity === 'string' ? finding.severity.trim().toLowerCase() : '';
    const line = isRecord(finding) ? lineNumber(finding.line) : null;
    if (
      !isRecord(finding) ||
      !nonempty(finding.title) ||
      !nonempty(finding.file) ||
      !nonempty(finding.description) ||
      !nonempty(finding.recommendation) ||
      line === null ||
      !SEVERITIES.includes(severity)
    ) {
      throw new Error('Each finding requires severity, file, line, description, and recommendation');
    }
    return {
      title: finding.title.trim(),
      severity,
      file: finding.file.trim(),
      line,
      description: finding.description.trim(),
      recommendation: finding.recommendation.trim(),
    };
  });
  return {
    verdict: normalized.length ? 'findings' : 'no_findings',
    findings: normalized,
    coverage: { summary: coverage.summary.trim(), limitations },
  };
}

const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/** Decode a C-style quoted git path (`"b/t\303\240i.md"`), which git emits for non-ASCII names by default. */
function unquoteGitPath(value: string): string {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
  const body = value.slice(1, -1);
  const bytes: number[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const char = String.fromCodePoint(body.codePointAt(index) ?? 0);
    if (char !== '\\' || index + 1 >= body.length) {
      bytes.push(...Buffer.from(char, 'utf8'));
      index += char.length - 1;
      continue;
    }
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(index + 1, index + 4));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      index += 3;
    } else if (body[index + 1] in ESCAPES) {
      bytes.push(ESCAPES[body[index + 1]]);
      index += 1;
    } else {
      bytes.push(92);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function normalizePath(value: string): string {
  const path = unquoteGitPath(value.trim()).replace(/^(?:\.\/|\/)+/, '');
  return path.startsWith('b/') ? path.slice(2) : path;
}

function headerPath(row: string): string | null {
  const raw = row.slice(4);
  const path = raw.startsWith('"') ? raw.slice(0, raw.lastIndexOf('"') + 1) : raw.split('\t')[0];
  return path === '/dev/null' ? null : normalizePath(path);
}

type DiffRow = { kind: 'meta' } | { kind: 'removed' } | { kind: 'line'; file: string | null; line: number };

const HUNK = /^(@{2,}) ((?:-\d+(?:,\d+)? )+)\+(\d+)(?:,(\d+))? \1/;

/**
 * Walk a unified or combined (`@@@`) diff, tracking the hunk line counts so blank context lines, `+++`-looking content
 * and trailing removals are classified correctly.
 */
function walkDiff(diff: string, visit: (row: string, info: DiffRow) => void): void {
  let file: string | null = null;
  let parents = 0;
  let oldRemaining: number[] = [];
  let newRemaining = 0;
  let line = 0;
  for (const row of diff.split(/\r?\n/)) {
    if (parents > 0 && (newRemaining > 0 || oldRemaining.some((count) => count > 0))) {
      if (row.startsWith('\\')) {
        visit(row, { kind: 'meta' });
        continue;
      }
      const prefix = row.slice(0, parents).padEnd(parents, ' ');
      if (/^[ +-]+$/.test(prefix)) {
        // A removed line belongs to the parents marked '-'; a result line belongs to the parents marked ' '.
        const removed = prefix.includes('-');
        for (let index = 0; index < parents; index += 1) {
          if (prefix[index] === (removed ? '-' : ' ')) oldRemaining[index] -= 1;
        }
        if (removed) {
          visit(row, { kind: 'removed' });
        } else {
          visit(row, { kind: 'line', file, line });
          line += 1;
          newRemaining -= 1;
        }
        continue;
      }
      parents = 0;
    }
    if (row.startsWith('+++ ')) {
      file = headerPath(row);
      parents = 0;
    } else if (row.startsWith('diff ')) {
      file = null;
      parents = 0;
    } else {
      const hunk = HUNK.exec(row);
      const ranges = hunk ? [...hunk[2].matchAll(/-\d+(?:,(\d+))?/g)] : [];
      if (hunk && ranges.length === hunk[1].length - 1) {
        parents = ranges.length;
        oldRemaining = ranges.map((range) => Number(range[1] ?? 1));
        line = Number(hunk[3]);
        newRemaining = Number(hunk[4] ?? 1);
      }
    }
    visit(row, { kind: 'meta' });
  }
}

function diffLocations(diff: string): Map<string, Set<number>> {
  const locations = new Map<string, Set<number>>();
  walkDiff(diff, (_row, info) => {
    if (info.kind !== 'line' || !info.file) return;
    if (!locations.has(info.file)) locations.set(info.file, new Set());
    locations.get(info.file)?.add(info.line);
  });
  return locations;
}

/** Prefix every line that exists in the new file with its line number, so the model can cite exact locations. */
export function numberDiff(diff: string): string {
  let max = 0;
  walkDiff(diff, (_row, info) => {
    if (info.kind === 'line') max = Math.max(max, info.line);
  });
  const width = String(max || 1).length;
  const rows: string[] = [];
  walkDiff(diff, (row, info) => {
    if (info.kind === 'line') rows.push(`${String(info.line).padStart(width)} | ${row}`);
    else if (info.kind === 'removed') rows.push(`${' '.repeat(width)} | ${row}`);
    else rows.push(row);
  });
  return rows.join('\n');
}

/**
 * Keep only findings that point at a line present in the new side of the reviewed diff. Others are omitted from the
 * findings and recorded as coverage limitations, so one mis-cited line never fails the whole review.
 */
export function enforceFindingLocations(
  review: StructuredReview,
  diff: string,
): { review: StructuredReview; omitted: Finding[] } {
  const locations = diffLocations(diff);
  const findings: Finding[] = [];
  const omitted: Finding[] = [];
  for (const finding of review.findings) {
    const file = normalizePath(finding.file);
    if (locations.get(file)?.has(finding.line)) findings.push({ ...finding, file });
    else omitted.push(finding);
  }
  const limitations = [...review.coverage.limitations];
  for (const finding of omitted) {
    const note = `Omitted finding "${finding.title}" (${finding.severity}) at ${finding.file}:${finding.line}: that line is not part of the reviewed diff.`;
    if (!limitations.includes(note)) limitations.push(note);
  }
  return {
    review: {
      verdict: findings.length ? 'findings' : 'no_findings',
      findings,
      coverage: { summary: review.coverage.summary, limitations },
    },
    omitted,
  };
}

/** Resolve citations against the excerpts collected for this execution before rendering the public review. */
export function verifyReviewEvidence(review: StructuredReview, evidence?: string): StructuredReview {
  if (!evidence) return review;
  let bundle: unknown;
  try {
    bundle = JSON.parse(evidence);
  } catch {
    // The manual test form also accepts plain-text context.
    return review;
  }
  if (!isRecord(bundle) || !Array.isArray(bundle.snippets)) return review;
  const locations = new Map<string, string>();
  for (const snippet of bundle.snippets) {
    if (
      isRecord(snippet) &&
      typeof snippet.id === 'string' &&
      typeof snippet.path === 'string' &&
      typeof snippet.sha === 'string'
    ) {
      locations.set(snippet.id, `${snippet.path}:${snippet.start}-${snippet.end} @ ${snippet.sha.slice(0, 10)}`);
    }
  }
  const limitations = [...review.coverage.limitations];
  const findings = review.findings.flatMap((finding) => {
    let missing: string | undefined;
    function resolve(text: string) {
      return text.replace(/\[(E\d+)\]/g, (match, id: string) => {
        const location = locations.get(id);
        if (!location) missing = id;
        return location ? `(${location})` : match;
      });
    }
    const candidate = {
      ...finding,
      title: resolve(finding.title),
      description: resolve(finding.description),
      recommendation: resolve(finding.recommendation),
    };
    if (!missing) return [candidate];
    limitations.push(
      `Omitted finding at ${finding.file}:${finding.line}: supporting excerpt ${missing} was not supplied.`,
    );
    return [];
  });
  return {
    verdict: findings.length ? 'findings' : 'no_findings',
    findings,
    coverage: { ...review.coverage, limitations },
  };
}

export function renderReview(review: StructuredReview, headSha: string): string {
  const lines = [`# Code review`, ``, `Reviewed commit: \`${headSha}\``, ``, `## Findings`];
  if (!review.findings.length) lines.push('', 'No findings reported.');
  for (const finding of review.findings) {
    lines.push(
      '',
      `### ${finding.severity.toUpperCase()}: ${finding.title}`,
      '',
      `Location: \`${finding.file}:${finding.line}\``,
      '',
      finding.description,
      '',
      `Recommendation: ${finding.recommendation}`,
    );
  }
  lines.push('', '## Coverage', '', review.coverage.summary, '', '### Limitations');
  lines.push(
    ...(review.coverage.limitations.length
      ? review.coverage.limitations.map((item) => `- ${item}`)
      : ['- None reported.']),
  );
  return lines.join('\n');
}
