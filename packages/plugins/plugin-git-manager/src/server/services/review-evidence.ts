// SPDX-License-Identifier: Apache-2.0

import { posix } from 'path';

export type ReviewPatch = { oldPath: string; path: string; patch: string | null };
export type EvidenceReader = {
  read(path: string, sha: string): Promise<string | null>;
  related(path: string, symbols: string[]): Promise<string[]>;
};

const sourceFile = /\.(?:[cm]?[jt]sx?|py|go|rs|cs|java|vb|php|rb|cpp|h|xaml|xml|ya?ml|json)$/i;
const testFile = /(?:__tests__\/|(?:^|\/)(?:tests?\/|test_)|[._](?:test|spec)\.|tests?\.[^.]+$)/i;
export function evidencePath(path: string) {
  return (
    sourceFile.test(path) &&
    !path.includes('\\') &&
    !Array.from(path).some((character) => character < ' ' || character.charCodeAt(0) === 127) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..') &&
    !/(?:^|\/)(?:node_modules|dist|vendor|build|\.git)\/|(?:\.min\.[jt]s|[-.]lock\.json)$/i.test(path)
  );
}

export function patchText(file: ReviewPatch) {
  return file.patch === null
    ? `Binary files a/${file.oldPath} and b/${file.path} differ (patch omitted by provider)`
    : `--- a/${file.oldPath}\n+++ b/${file.path}\n${file.patch}`;
}

function splitLargeHunk(hunk: string) {
  if (Buffer.byteLength(hunk) <= 48_000) return [hunk];
  const [header, ...rows] = hunk.split('\n');
  const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(header);
  if (!range) return [hunk];
  const section = range[5];
  let oldLine = Number(range[1]) + Number(range[2] === '0');
  let newLine = Number(range[3]) + Number(range[4] === '0');
  let oldCount = 0;
  let newCount = 0;
  let bytes = 0;
  let body: string[] = [];
  const parts: string[] = [];
  function flush() {
    if (!body.length) return;
    parts.push(
      `@@ -${oldLine - Number(!oldCount)},${oldCount} +${
        newLine - Number(!newCount)
      },${newCount} @@${section}\n${body.join('\n')}\n`,
    );
    oldLine += oldCount;
    newLine += newCount;
    body = [];
    oldCount = 0;
    newCount = 0;
    bytes = 0;
  }
  for (const row of rows) {
    if (!row.length) continue;
    const size = Buffer.byteLength(row) + 1;
    if (bytes + size > 48_000 && row[0] !== '\\') flush();
    body.push(row);
    bytes += size;
    if (row[0] === ' ' || row[0] === '-') oldCount++;
    if (row[0] === ' ' || row[0] === '+') newCount++;
  }
  flush();
  return parts;
}

/** Take one bounded hunk per file in turn, interleaving directories so early files cannot consume the entire input. */
export function budgetReviewDiff(files: ReviewPatch[], budget = 200_000) {
  const directories = new Map<string, ReviewPatch[]>();
  for (const file of files) {
    const dir = posix.dirname(file.path);
    const group = directories.get(dir);
    if (group) group.push(file);
    else directories.set(dir, [file]);
  }
  const ordered: ReviewPatch[] = [];
  let groups = [...directories.values()];
  for (let index = 0; groups.length; index++) {
    for (const group of groups) ordered.push(group[index]);
    groups = groups.filter((group) => group.length > index + 1);
  }
  const entries = ordered.map((file) => ({
    file,
    hunks: (file.patch || '')
      .split(/(?=^@@ )/m)
      .filter((hunk) => hunk.startsWith('@@ '))
      .flatMap(splitLargeHunk),
    selected: [] as string[],
  }));
  let remaining = budget;
  let pending = entries.filter((entry) => entry.hunks.length);
  for (let round = 0; pending.length && remaining > 0; round++) {
    for (const entry of pending) {
      const hunk = entry.hunks[round];
      if (!hunk) continue;
      const cost =
        Buffer.byteLength(hunk) +
        (entry.selected.length ? 0 : Buffer.byteLength(patchText({ ...entry.file, patch: '' })) + 1);
      if (cost > remaining) continue;
      remaining -= cost;
      entry.selected.push(hunk);
    }
    pending = pending.filter((entry) => entry.hunks.length > round + 1);
  }
  const selected = entries.filter((e) => e.selected.length).map((e) => ({ ...e.file, patch: e.selected.join('') }));
  const limitations = entries.flatMap(({ file, hunks, selected: kept }) => {
    if (!hunks.length) return [`${file.path}: provider supplied no readable hunks.`];
    return kept.length === hunks.length
      ? []
      : [`${file.path}: reviewed ${kept.length}/${hunks.length} hunks within the input budget.`];
  });
  return { diff: selected.map(patchText).join('\n'), selected, limitations };
}

function symbolsFrom(lines: string) {
  const matches = lines.matchAll(
    /(?:\b(?:function|class|def|func|interface|const|async|Sub|Function|public|private)\s+|\.)([A-Za-z_]\w{2,})|\b([A-Za-z_]\w{2,})\s*[:=(]/g,
  );
  const words = Array.from(matches, (m) => m[1] || m[2]);
  return [
    ...new Set(
      words.filter(
        (w) =>
          !/^(?:function|class|const|async|export|return|constructor|catch|filter|map|get|set|push|for|while|switch|else|await|from|then|throw|Error|String|Number|console|true|false)$/.test(
            w,
          ),
      ),
    ),
  ].slice(0, 6);
}

export async function collectReviewEvidence(
  files: ReviewPatch[],
  head: string,
  base: string | null,
  reader: EvidenceReader,
) {
  const snippets: Array<{ path: string; sha: string; start: number; end: number; reason: string; text: string }> = [];
  const limitations: string[] = [];
  let remaining = 18_000;
  function add(path: string, sha: string, lines: string[], at: number, reason: string) {
    if (at < 0 || at >= lines.length) return;
    const start = Math.max(0, at - 8);
    const end = Math.min(lines.length, at + 11);
    const text = lines.slice(start, end).join('\n');
    const bytes = Buffer.byteLength(text);
    if (!text.trim() || snippets.some((s) => s.path === path && s.sha === sha && s.start === start + 1)) return false;
    if (bytes > Math.min(remaining, 4500)) {
      limitations.push(`${path}: excerpt exceeded the supplementary input budget.`);
      return false;
    }
    snippets.push({ path, sha, start: start + 1, end, reason, text });
    remaining -= bytes;
    return true;
  }
  const candidates = files.filter((f) => evidencePath(f.path));
  for (const file of candidates.slice(0, 5)) {
    const hunks = (file.patch || '').split(/(?=^@@ )/m).filter((hunk) => hunk.startsWith('@@ '));
    if (!hunks.length) continue;
    const sampled =
      hunks.length <= 3 ? hunks : [hunks[0], hunks[Math.floor(hunks.length / 2)], hunks[hunks.length - 1]];
    if (sampled.length < hunks.length)
      limitations.push(file.path + ': sampled supporting code for 3 of ' + hunks.length + ' included hunks.');
    if (!remaining) {
      limitations.push(file.path + ': supplementary excerpt budget exhausted.');
      continue;
    }
    const lines = (await reader.read(file.path, head))?.split(/\r?\n/);
    if (!lines) limitations.push(file.path + ': head source unavailable.');
    const symbolsByHunk: string[][] = [];
    const changes: string[] = [];
    for (const hunk of sampled) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/m.exec(hunk);
      if (!header) continue;
      const rows = hunk.split('\n').slice(1);
      const contextLines = rows.findIndex((row) => /^[+-]/.test(row));
      const offset = Math.max(0, contextLines);
      const at = Math.max(0, Number(header[3]) - 1 + offset);
      if (lines && header[4] !== '0') {
        add(file.path, head, lines, at, 'code around the changed hunk');
        const signature = lines
          .slice(Math.max(0, at - 60), at)
          .reverse()
          .findIndex((row) => /^\s*(?:export\s+)?(?:async\s+)?(?:function|def|class|func|public|private)\s+/.test(row));
        if (signature >= 8) add(file.path, head, lines, at - signature - 1, 'enclosing declaration');
      }
      if (base && header[2] !== '0' && Number(header[1]) && evidencePath(file.oldPath)) {
        const before = await reader.read(file.oldPath, base);
        if (before)
          add(file.oldPath, base, before.split(/\r?\n/), Number(header[1]) - 1 + offset, 'previous implementation');
      }
      const changed = rows.filter((line) => /^[+-]/.test(line)).join('\n');
      changes.push(changed);
      symbolsByHunk.push(
        symbolsFrom(
          [header[5], changed.slice(0, 3000), ...(lines?.slice(Math.max(0, at - 4), at + 4) || [])].join('\n'),
        ),
      );
    }
    const changed = changes.join('\n');
    const symbols = [
      ...new Set([...symbolsByHunk.flatMap((group) => group.slice(0, 2)), ...symbolsByHunk.flat()]),
    ].slice(0, 6);
    const stem = posix.basename(file.path, posix.extname(file.path));
    if (/^[A-Za-z_]\w{2,}$/.test(stem) && !/^(index|main|test|config)$/i.test(stem) && !symbols.includes(stem))
      symbols.push(stem);
    for (const match of changed.matchAll(
      /(?:WorkflowFileName\s*=\s*["']|\$schema["']?\s*:\s*["']?)([\w./-]+\.(?:xaml|json))\b/gi,
    )) {
      const path = posix.join(posix.dirname(file.path), match[1]);
      if (!evidencePath(path)) continue;
      const dependency = await reader.read(path, head);
      if (dependency) add(path, head, dependency.split(/\r?\n/), 0, 'referenced workflow or schema');
      break;
    }
    if (!symbols.length) continue;
    const related = [...new Set(await reader.related(file.path, symbols))].filter(
      (p) => p !== file.path && evidencePath(p),
    );
    const kinds = new Set<string>();
    for (const path of related.slice(0, 12)) {
      const reason = testFile.test(path) ? 'related test' : 'symbol reference';
      if (kinds.has(reason)) continue;
      const body = await reader.read(path, head);
      if (!body) continue;
      const rows = body.split(/\r?\n/);
      const re = new RegExp(`\\b(?:${symbols.join('|')})\\b`);
      const line = rows.findIndex((row) => re.test(row) && !/^\s*(?:import\b|from\b)/.test(row));
      if (line >= 0 && add(path, head, rows, line, reason)) kinds.add(reason);
      if (kinds.size === 2 || !remaining) break;
    }
    if (kinds.size < 2)
      limitations.push(
        `${file.path}: supplementary search found ${
          [...kinds].join(' and ') || 'no matching caller or test'
        } within budget.`,
      );
  }
  if (candidates.length > 5)
    limitations.push(`Supplementary lookup covered the first 5 of ${candidates.length} eligible changed files.`);
  return { snippets, limitations };
}
