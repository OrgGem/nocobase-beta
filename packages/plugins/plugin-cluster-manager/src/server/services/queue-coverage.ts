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

import type { ConsumerState, QueueCoverageRow, QueueObservation } from '../../shared/queue-coverage';
import type { Application } from '@nocobase/server';
import { getCommonWorkerProcesses, resolveWorkerProcessName } from '../../shared/worker-processes';

interface QueueRuntime {
  events?: Map<string, { shared?: boolean }>;
  getFullChannel?(channel: string, shared?: boolean): string;
  adapter?: { getConsumerState?(channel: string): ConsumerState };
}

interface WorkflowRuntime {
  instructions?: { get(key: string): unknown };
  enabledCache?: Map<number, { key: string; sync?: boolean }>;
}

const workflows: Record<string, [key: string, ...instructions: string[]]> = {
  'build-guide:process': [
    'workflow-build-guide-managed',
    'guide-build-prepare',
    'guide-build-llm',
    'guide-build-publish',
  ],
  'build-visualization:process': [
    'build-visualization',
    'visualization-analyze',
    'visualization-validate',
    'visualization-generate',
  ],
  'build-ui-template:process': ['build-ui-template', 'build-ui-template-generate'],
  'file-preview-auth:ocr': ['file-ocr', 'file-ocr'],
  'file-search:index': ['file-search-index', 'file-search-index'],
};

const corePlugins: Record<string, string> = {
  'workflow:process': 'workflow',
  'async-task:process': 'async-task-manager',
  'notification:send': 'notification-manager',
};

type PollerStatus = { running?: boolean; processing?: boolean };

function legacyFileSearchStatus(plugin: unknown): PollerStatus | undefined {
  // Read the already-loaded instance. Importing the module would create a stopped poller of our own.
  try {
    const file = require.resolve('plugin-file-search/dist/server/queue');
    const owner = require.cache[require.resolve('plugin-file-search/dist/server/plugin')];
    const module = require.cache[file];
    if (module && owner?.exports?.default === plugin?.constructor && owner?.children.includes(module)) {
      return module.exports?.getFileSearchQueueStatus?.();
    }
  } catch {
    return undefined;
  }
}

function pollerState(active?: boolean): ConsumerState {
  return active === true ? 'receiving' : active === false ? 'stopped' : 'unverified';
}

function combine(states: ConsumerState[]): ConsumerState {
  if (states.includes('receiving')) return 'receiving';
  return states.length && states.every((state) => state === 'stopped') ? 'stopped' : 'unverified';
}

export function observeQueues(
  app: { eventQueue?: unknown; pm?: { get(name: string): unknown }; serving?(key: string): boolean },
  fileSearchStatus = legacyFileSearchStatus,
): Record<string, QueueObservation> {
  const queue = app.eventQueue as QueueRuntime | undefined;
  const result: Record<string, QueueObservation> = {};
  const direct = new Map<string, { route: string; state: ConsumerState }[]>();
  for (const [channel, options] of queue?.events || []) {
    const process = resolveWorkerProcessName(channel);
    const route = queue?.getFullChannel?.(channel, options.shared) ?? channel;
    const observations = direct.get(process) || [];
    // These three handlers explicitly gate their idle callback with app.serving(process).
    const gated = ['workflow:process', 'async-task:process', 'knowledge-base:document-vectorize'].includes(process);
    try {
      const state = gated && app.serving?.(process) === false ? 'stopped' : queue?.adapter?.getConsumerState?.(route);
      observations.push({ route, state: state ?? 'unverified' });
    } catch {
      observations.push({ route, state: 'unverified' });
    }
    direct.set(process, observations);
  }
  for (const { name, pluginName } of getCommonWorkerProcesses()) {
    const paths = [...(direct.get(name) ?? [])];
    const directRequired = paths.length > 0;
    let required = directRequired;
    try {
      const plugin = app.pm?.get(pluginName ?? corePlugins[name]);
      required ||= Boolean(plugin);
      const workflow = app.pm?.get('workflow') as WorkflowRuntime | undefined;
      const managed = workflows[name];
      const activeWorkflow =
        managed && Array.from(workflow?.enabledCache?.values() ?? []).find((flow) => flow.key === managed[0]);
      if (activeWorkflow) {
        required = true;
        const hasInstructions = managed.slice(1).every((key) => workflow.instructions?.get(key));
        const consumers = direct.get('workflow:process') ?? [];
        let state = combine(consumers.map((item) => item.state));
        if (activeWorkflow.sync !== false) state = 'unverified';
        else if (app.serving?.('workflow:process') === false) state = 'stopped';
        else if (!hasInstructions) state = workflow.instructions?.get ? 'stopped' : 'unverified';
        paths.push({ route: 'workflow:process / ' + managed[0], state });
      }
      if (name === 'file-search:index' && plugin) {
        const status = fileSearchStatus(plugin);
        if (status)
          paths.push({ route: 'file-search:queue-poller', state: pollerState(status.processing || status.running) });
      }
      if (name === 'agent-loop:worker' && plugin) {
        const worker = (plugin as { loopWorker?: { running?: boolean } }).loopWorker;
        paths.push({ route: 'LoopWorkerService', state: pollerState(worker?.running) });
      }
      // No subscription on a node with a known native handler, or no local provider for an optional process.
      // An installed plugin with an unrecognized custom dispatch path needs runtime evidence.
      const native = Boolean(corePlugins[name]) || name === 'knowledge-base:document-vectorize';
      const absent = app.pm && queue?.events instanceof Map && (!plugin || native);
      const state = paths.length ? combine(paths.map((p) => p.state)) : absent ? 'stopped' : 'unverified';
      result[name] = {
        required,
        state,
        route:
          paths
            .filter((p) => p.state === state)
            .map((p) => p.route)
            .join(', ') || undefined,
      };
    } catch {
      result[name] = { required, state: paths.some((p) => p.state === 'receiving') ? 'receiving' : 'unverified' };
    }
  }
  return result;
}

export async function collectQueueObservations(app: Application) {
  const observations = observeQueues(app);
  const loop = observations['agent-loop:worker'];
  if (loop.state === 'receiving') {
    try {
      const control = await app.db
        .getRepository('agentLoopControlSettings')
        .findOne({ filter: { key: 'global' }, fields: ['state'] });
      if (control?.get('state') !== 'running') loop.state = 'unverified';
    } catch {
      loop.state = 'unverified';
    }
  }
  return observations;
}

interface CoverageSnapshot {
  nodeId: string;
  node: { hostname: string };
  error?: string;
  queueConsumers?: Record<string, QueueObservation>;
}

export function summarizeQueues(required: Set<string>, snapshots: CoverageSnapshot[], completeInventory: boolean) {
  const names = new Set(required);
  for (const snapshot of snapshots) {
    if (snapshot.error) continue;
    for (const [name, obs] of Object.entries(snapshot.queueConsumers ?? {})) {
      if (obs.required) names.add(name);
    }
  }
  const processes: QueueCoverageRow[] = Array.from(names)
    .sort()
    .map((process) => {
      const nodes = snapshots.map(({ nodeId, node, queueConsumers, error }) => {
        const obs = error ? undefined : queueConsumers?.[process];
        return { nodeId, hostname: node.hostname, state: obs?.state ?? 'unverified', route: obs?.route };
      });
      const states = nodes.map((n) => n.state);
      if (!completeInventory) states.push('unverified');
      return { process, nodes, state: combine(states) };
    });
  const withState = (state: ConsumerState) => processes.filter((p) => p.state === state).map((p) => p.process);
  return {
    processes,
    required: processes.map((p) => p.process),
    covered: withState('receiving'),
    missing: withState('stopped'),
    unverified: withState('unverified'),
  };
}
