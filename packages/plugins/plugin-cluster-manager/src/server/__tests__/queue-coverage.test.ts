/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ConsumerState } from '../../shared/queue-coverage';
import { observeQueues, summarizeQueues } from '../services/queue-coverage';

const processName = 'workflow:process';
const required = new Set([processName]);
function snapshot(nodeId: string, state?: ConsumerState) {
  return {
    nodeId,
    node: { hostname: nodeId },
    queueConsumers: state && { [processName]: { required: true, state } },
  };
}

describe('Doctor queue coverage', () => {
  it('uses a live receiver even with incomplete discovery and a legacy peer', () => {
    const result = summarizeQueues(new Set(), [snapshot('app1', 'receiving'), snapshot('old')], false);
    expect(result.covered).toEqual([processName]);
    expect(result.processes[0].nodes.map((node) => node.state)).toEqual(['receiving', 'unverified']);
  });

  it('warns only with a complete inventory and an explicit negative from every node', () => {
    const a = snapshot('app1', 'stopped');
    const b = snapshot('app2', 'stopped');
    expect(summarizeQueues(required, [a, b], true).missing).toEqual([processName]);
    for (const incomplete of [
      [a, snapshot('old')],
      [a, { ...b, error: 'timeout' }],
      [],
      [snapshot('app1', 'unverified')],
    ]) {
      expect(summarizeQueues(required, incomplete, true).unverified).toEqual([processName]);
    }
    expect(summarizeQueues(required, [a, b], false).missing).toEqual([]);
  });

  it('uses the active workflow and its local instructions for managed queues', () => {
    const instructions = new Map([['file-ocr', {}]]);
    const pm = new Map<string, unknown>([
      ['workflow', { enabledCache: new Map([[1, { key: 'file-ocr', sync: false }]]), instructions }],
      ['plugin-file-preview-auth', {}],
      ['plugin-build-guide-block', {}],
    ]);
    const app = {
      pm,
      eventQueue: {
        events: new Map([['workflow.pendingExecution', {}]]),
        getFullChannel: (name: string) => 'main.' + name,
        adapter: { getConsumerState: () => 'receiving' },
      },
    };
    const observations = observeQueues(app);
    expect(observations['file-preview-auth:ocr']).toMatchObject({
      state: 'receiving',
      route: 'workflow:process / file-ocr',
    });
    expect(observations['build-guide:process'].state).toBe('unverified');
    instructions.clear();
    expect(observeQueues(app)['file-preview-auth:ocr'].state).toBe('stopped');
    expect(observeQueues({ ...app, serving: () => false })[processName].state).toBe('stopped');
    expect(observeQueues({ pm, eventQueue: { ...app.eventQueue, adapter: {} } })[processName].state).toBe('unverified');
  });

  it('requires a running local poller for File Search and Agent Loop', () => {
    const pm = new Map<string, unknown>([
      ['plugin-file-search', {}],
      ['plugin-agent-orchestrator', { loopWorker: { running: true } }],
    ]);
    const stopped = observeQueues({ pm }, () => ({ running: false, processing: false }));
    expect(stopped['file-search:index'].state).toBe('stopped');
    expect(stopped['agent-loop:worker'].state).toBe('receiving');
    expect(observeQueues({ pm }, () => ({ running: true }))['file-search:index'].state).toBe('receiving');
    pm.set('plugin-agent-orchestrator', {});
    const missingData = observeQueues({ pm }, () => undefined);
    expect(missingData['file-search:index'].state).toBe('unverified');
    expect(missingData['agent-loop:worker'].state).toBe('unverified');
  });
});
