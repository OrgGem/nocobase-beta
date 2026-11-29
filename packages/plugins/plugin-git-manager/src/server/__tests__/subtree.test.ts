/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import {
  requiresSubtreeApproval,
  SUBTREE_EXECUTION_MODE,
  subtreeRunRefName,
  validateApproverIds,
  validateRemoteName,
  validateRunAgainstPreview,
  validateSubtreeApprovalMode,
  validateSubtreeConfigInput,
  validateSubtreePolicy,
  validateSubtreePrefix,
  validateSubtreePrefixes,
} from '../actions/subtree';

describe('Git subtree validation', () => {
  it('accepts and normalizes one relative source folder', () => {
    expect(validateSubtreePrefix('./apps/admin/')).toBe('apps/admin');
  });

  it.each(['../admin', 'apps/../admin', '/apps/admin', 'C:/apps/admin', ''])('rejects unsafe prefix %s', (prefix) => {
    expect(() => validateSubtreePrefix(prefix)).toThrow();
  });

  it('accepts, normalizes, de-duplicates, and sorts multiple source folders', () => {
    expect(validateSubtreePrefixes(['./packages/plugin-b/', 'packages/plugin-a', 'packages/plugin-b'])).toEqual([
      'packages/plugin-a',
      'packages/plugin-b',
    ]);
  });

  it('rejects overlapping parent and child source folders', () => {
    expect(() => validateSubtreePrefixes(['packages', 'packages/plugin-a'])).toThrow('overlapping');
  });

  it('requires different source and target branches', () => {
    expect(() =>
      validateSubtreeConfigInput({
        sourceBranch: 'main',
        targetBranch: 'main',
        sourcePrefix: 'apps/admin',
        remoteName: 'origin',
        defaultPolicy: 'fastForward',
      }),
    ).toThrow('Source branch and target branch must be different');
  });

  it.each(['fastForward', 'replace', 'merge'])('accepts the %s policy', (policy) => {
    expect(validateSubtreePolicy(policy)).toBe(policy);
  });

  it.each(['none', 'replaceOnly', 'always'])('accepts the %s approval mode', (mode) => {
    expect(validateSubtreeApprovalMode(mode)).toBe(mode);
  });

  it('validates approver IDs and enforces approvers when approval is enabled', () => {
    expect(validateApproverIds([1, '2', 1])).toEqual([1, 2]);
    expect(() => validateApproverIds(['bad'])).toThrow('Invalid subtree approver list');
    expect(() =>
      validateSubtreeConfigInput({
        sourceBranch: 'main',
        targetBranch: 'deploy',
        sourcePrefixes: ['apps/admin'],
        approvalMode: 'replaceOnly',
        approverIds: [],
      }),
    ).toThrow('At least one approver is required');
  });

  it('computes whether a run requires approval from config mode and policy', () => {
    expect(requiresSubtreeApproval('none', 'replace')).toBe(false);
    expect(requiresSubtreeApproval('replaceOnly', 'fastForward')).toBe(false);
    expect(requiresSubtreeApproval('replaceOnly', 'replace')).toBe(true);
    expect(requiresSubtreeApproval('always', 'fastForward')).toBe(true);
  });

  it('builds safe temporary git ref names for subtree runs', () => {
    expect(subtreeRunRefName(42)).toBe('refs/nocobase/subtree-runs/42');
    expect(() => subtreeRunRefName('../bad')).toThrow('Invalid subtree run identifier');
  });

  it('rejects option injection in the remote name', () => {
    expect(() => validateRemoteName('--upload-pack=evil')).toThrow('Invalid Git remote name');
  });

  it.each(['feature..bad', 'feature.lock', '.hidden', 'feature//bad'])('rejects invalid Git branch %s', (branch) => {
    expect(() =>
      validateSubtreeConfigInput({ sourceBranch: branch, targetBranch: 'deploy', sourcePrefix: 'apps/admin' }),
    ).toThrow('Invalid branch name');
  });
});

describe('Git subtree update policy', () => {
  it('executes asynchronously through NocoBase Workflow', () => {
    expect(SUBTREE_EXECUTION_MODE).toBe('workflow');
  });

  it('blocks fast-forward when the target has diverged', () => {
    expect(() => validateRunAgainstPreview('fastForward', { relationship: 'diverged', targetSha: 'old' })).toThrow(
      'Target branch cannot be fast-forwarded',
    );
  });

  it('requires the exact preview SHA before replacing an existing target', () => {
    expect(() => validateRunAgainstPreview('replace', { relationship: 'diverged', targetSha: 'old' })).toThrow(
      'requires the preview target SHA',
    );
    expect(() =>
      validateRunAgainstPreview('replace', { relationship: 'diverged', targetSha: 'old' }, 'changed'),
    ).toThrow('Target branch changed after preview');
    expect(() =>
      validateRunAgainstPreview('replace', { relationship: 'diverged', targetSha: 'old' }, 'old'),
    ).not.toThrow();
  });

  it('allows merge for unrelated or diverged histories', () => {
    expect(() => validateRunAgainstPreview('merge', { relationship: 'diverged', targetSha: 'old' })).not.toThrow();
  });
});
