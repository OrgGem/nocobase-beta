/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const WORKFLOW_KEY = 'workflow-knowledge-base-managed';
export const WORKFLOW_MARKER = 'workflowKnowledgeBase';
export type TemplateNode = {
  key: string;
  title: string;
  type: string;
  config: Record<string, unknown>;
  branchIndex?: number | null;
};
export function buildTemplate(): TemplateNode[] {
  return [
    { key: 'kb_prepare', title: 'Prepare vectorization', type: 'kb-vectorize-prepare', config: {} },
    { key: 'kb_extract', title: 'Extract document text', type: 'kb-vectorize-extract', config: {} },
    { key: 'kb_split', title: 'Split document text', type: 'kb-vectorize-split', config: {} },
    {
      key: 'kb_batches',
      title: 'Process embedding batches',
      type: 'loop',
      config: { target: '{{$jobsMapByNodeKey.kb_split.batches}}' },
    },
    {
      key: 'kb_batch',
      title: 'Embed and upsert batch',
      type: 'kb-vectorize-batch',
      branchIndex: 0,
      config: { batch: '{{$scopes.kb_batches.item}}' },
    },
    { key: 'kb_activate', title: 'Activate index revision', type: 'kb-vectorize-activate', config: {} },
    { key: 'kb_finalize', title: 'Finalize vectorization', type: 'kb-vectorize-finalize', config: {} },
  ];
}
