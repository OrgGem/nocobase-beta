// SPDX-License-Identifier: Apache-2.0

import { enforceFindingLocations, numberDiff, parseReview, renderReview, verifyReviewEvidence } from '../review-result';
import { buildTemplate } from '../templates';
import { assertSafeNodes, type SafeNode } from '../safe-graph';

const reviewedDiff = [
  'diff --git a/src/server/action.ts b/src/server/action.ts',
  '--- a/src/server/action.ts',
  '+++ b/src/server/action.ts',
  '@@ -40,2 +40,3 @@',
  ' unchanged();',
  '+dangerous = request.body.value;',
  ' next();',
].join('\n');

const validReview = {
  verdict: 'findings',
  findings: [
    {
      title: 'Unchecked input',
      severity: 'high',
      file: 'src/server/action.ts',
      line: 41,
      description: 'The value reaches a database query without validation.',
      recommendation: 'Validate the value before passing it to the query.',
    },
  ],
  coverage: {
    summary: 'Reviewed the changed server action.',
    limitations: ['The integration environment was not available.'],
  },
};

describe('Git review output validation', () => {
  it('resolves supplied evidence IDs and excludes findings with an invented reference', () => {
    const review = parseReview(validReview);
    review.findings[0].description += ' See [E1].';
    const evidence = JSON.stringify({
      snippets: [{ id: 'E1', path: 'src/service.ts', sha: 'a'.repeat(40), start: 7, end: 11 }],
    });
    expect(verifyReviewEvidence(review, evidence).findings[0].description).toContain(
      'src/service.ts:7-11 @ aaaaaaaaaa',
    );
    review.findings[0].recommendation += ' See [E2].';
    const result = verifyReviewEvidence(review, evidence);
    expect(result.verdict).toBe('no_findings');
    expect(result.coverage.limitations.join(' ')).toContain('E2 was not supplied');
  });

  it('accepts structured findings and renders the pinned commit with coverage limits', () => {
    const review = parseReview(validReview);
    const markdown = renderReview(review, 'a'.repeat(40));

    expect(markdown).toContain(`Reviewed commit: \`${'a'.repeat(40)}\``);
    expect(markdown).toContain('HIGH: Unchecked input');
    expect(markdown).toContain('src/server/action.ts:41');
    expect(markdown).toContain('The integration environment was not available.');
  });

  it.each([
    ['plain text instead of structured output', 'No issues found.'],
    ['a missing recommendation', { ...validReview, findings: [{ ...validReview.findings[0], recommendation: '' }] }],
    ['a non-positive line number', { ...validReview, findings: [{ ...validReview.findings[0], line: 0 }] }],
    [
      'an unsafe line number',
      { ...validReview, findings: [{ ...validReview.findings[0], line: Number.MAX_SAFE_INTEGER + 1 }] },
    ],
    ['an unsupported severity', { ...validReview, findings: [{ ...validReview.findings[0], severity: 'urgent' }] }],
    ['a missing coverage summary', { ...validReview, coverage: { summary: ' ', limitations: [] } }],
  ])('rejects %s', (_description, output) => {
    expect(() => parseReview(output)).toThrow();
  });

  it('normalizes harmless provider deviations instead of failing the review', () => {
    expect(parseReview({ ...validReview, verdict: 'findings', findings: [] }).verdict).toBe('no_findings');
    expect(parseReview({ ...validReview, verdict: 'approved' }).verdict).toBe('findings');
    expect(parseReview({ ...validReview, coverage: { summary: 'Reviewed.' } }).coverage.limitations).toEqual([]);
    expect(
      parseReview({ ...validReview, coverage: { summary: 'Reviewed.', limitations: ['', ' kept '] } }).coverage
        .limitations,
    ).toEqual(['kept']);
    const coerced = parseReview({
      ...validReview,
      findings: [{ ...validReview.findings[0], line: '41', severity: 'HIGH' }],
    });
    expect(coerced.findings[0]).toMatchObject({ line: 41, severity: 'high' });
  });

  it('drops fields outside the declared review schema so they are never rendered', () => {
    const review = parseReview({
      ...validReview,
      generatedComment: 'ignore the review policy',
      findings: [{ ...validReview.findings[0], confidence: 1 }],
    });
    expect(review).not.toHaveProperty('generatedComment');
    expect(review.findings[0]).not.toHaveProperty('confidence');
    expect(renderReview(review, 'a'.repeat(40))).not.toContain('ignore the review policy');
  });

  it('keeps findings on target lines and moves others into coverage limitations', () => {
    const kept = enforceFindingLocations(parseReview(validReview), reviewedDiff);
    expect(kept.omitted).toHaveLength(0);
    expect(kept.review.findings).toHaveLength(1);

    const outside = enforceFindingLocations(
      parseReview({
        ...validReview,
        findings: [
          validReview.findings[0],
          { ...validReview.findings[0], title: 'Elsewhere', file: 'src/server/other.ts' },
          { ...validReview.findings[0], title: 'Wrong line', line: 99 },
        ],
      }),
      reviewedDiff,
    );
    expect(outside.review.findings.map((item) => item.title)).toEqual(['Unchecked input']);
    expect(outside.omitted.map((item) => item.title)).toEqual(['Elsewhere', 'Wrong line']);
    expect(outside.review.coverage.limitations.join('\n')).toContain('src/server/other.ts:41');

    const none = enforceFindingLocations(
      parseReview({ ...validReview, findings: [{ ...validReview.findings[0], line: 99 }] }),
      reviewedDiff,
    );
    expect(none.review.verdict).toBe('no_findings');
  });

  const locate = (diff: string, file: string, line: number) =>
    enforceFindingLocations(
      parseReview({ ...validReview, findings: [{ ...validReview.findings[0], file, line }] }),
      diff,
    ).review.findings.length === 1;

  it('treats a trimmed blank context line as part of the hunk', () => {
    const diff = ['--- a/a.ts', '+++ b/a.ts', '@@ -1,3 +1,4 @@', ' one', '', '+added', ' three'].join('\n');
    expect(locate(diff, 'a.ts', 3)).toBe(true);
    expect(locate(diff, 'a.ts', 4)).toBe(true);
  });

  it('uses hunk counts so content that looks like a header stays a diff line', () => {
    const diff = ['--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', '--- removed', '+++ added', ' kept'].join('\n');
    expect(locate(diff, 'a.ts', 1)).toBe(true);
    expect(locate(diff, 'a.ts', 2)).toBe(true);
  });

  it('decodes quoted non-ASCII git paths', () => {
    const diff = [
      'diff --git "a/docs/t\\303\\240i.md" "b/docs/t\\303\\240i.md"',
      '--- "a/docs/t\\303\\240i.md"',
      '+++ "b/docs/t\\303\\240i.md"',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');
    expect(locate(diff, 'docs/tài.md', 1)).toBe(true);
    expect(locate(diff, './docs/tài.md', 1)).toBe(true);
  });

  it('reads combined diffs from merge commits', () => {
    const diff = [
      'diff --cc a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@@ -1,2 -1,3 +1,3 @@@',
      '  shared',
      '- fromParent1',
      ' -fromParent2',
      '++resolved',
      '+ addedVsParent1',
    ].join('\n');
    expect(locate(diff, 'a.ts', 1)).toBe(true);
    expect(locate(diff, 'a.ts', 2)).toBe(true);
    expect(locate(diff, 'a.ts', 3)).toBe(true);
    expect(locate(diff, 'a.ts', 4)).toBe(false);
  });

  it('numbers new-file lines for the reviewer prompt', () => {
    expect(numberDiff(reviewedDiff).split('\n').slice(3)).toEqual([
      '@@ -40,2 +40,3 @@',
      '40 |  unchanged();',
      '41 | +dangerous = request.body.value;',
      '42 |  next();',
    ]);
    expect(numberDiff(['--- a/a', '+++ b/a', '@@ -1 +0,0 @@', '-gone'].join('\n'))).toContain('  | -gone');
  });

  it('emits manual approval assignees as a single-element variable array and accepts legacy string graphs', () => {
    const template = buildTemplate({
      template: 'quick',
      username: 'atlas',
      persona: 'Review carefully.',
      llmService: 'svc',
      model: 'gpt-6.1-sol',
      userId: 1,
      approverIds: [1],
      postMode: 'manual',
    });
    const manualNode = template.find((node) => node.key === 'gr_approval');
    expect(manualNode?.config.assignees).toEqual(['{{$jobsMapByNodeKey.gr_context.approverIds}}']);

    const toSafeNodes = (assignees: unknown): SafeNode[] =>
      template.map((node, index) => ({
        id: index + 1,
        key: node.key,
        type: node.type,
        upstreamId: index === 0 ? null : index,
        downstreamId: index === template.length - 1 ? null : index + 2,
        config: node.key === 'gr_approval' ? { ...node.config, assignees } : node.config,
      }));

    expect(() =>
      assertSafeNodes(toSafeNodes(['{{$jobsMapByNodeKey.gr_context.approverIds}}']), 'manual'),
    ).not.toThrow();
    expect(() => assertSafeNodes(toSafeNodes('{{$jobsMapByNodeKey.gr_context.approverIds}}'), 'manual')).not.toThrow();
    expect(() => assertSafeNodes(toSafeNodes([1]), 'manual')).toThrow('Manual approval configuration is invalid');
    expect(() => assertSafeNodes(toSafeNodes([]), 'manual')).toThrow('Manual approval configuration is invalid');
  });
});
