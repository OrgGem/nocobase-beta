/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type RollingRestartMode = 'soft' | 'hard';
export type RollingRestartRole = 'app' | 'worker' | 'sandbox';

export interface RollingRestartNode {
  id: string;
  generationId?: string;
  name?: string;
  hostname?: string;
  role: RollingRestartRole;
  status?: string;
  lastHeartbeatAt?: number;
  url?: string | null;
  probeUrl?: string | null;
  appPort?: string;
}

export type RollingRestartErrorCode = 'generation-unavailable' | 'no-ready-peer' | 'node-recovery-timeout';

export class RollingRestartError extends Error {
  constructor(
    public readonly code: RollingRestartErrorCode,
    public readonly node?: RollingRestartNode,
  ) {
    super(code);
    this.name = 'RollingRestartError';
  }
}

export interface RollingRestartDependencies {
  listNodes: () => Promise<RollingRestartNode[]>;
  probeNode: (node: RollingRestartNode) => Promise<boolean>;
  restartNode: (node: RollingRestartNode, mode: RollingRestartMode, restartId: string) => Promise<void>;
  sleep: (milliseconds: number) => Promise<void>;
  now: () => number;
  onProgress?: (progress: {
    current: RollingRestartNode | null;
    published: RestartedNodeResult[];
  }) => Promise<void> | void;
}

export interface RollingRestartOptions {
  restartId: string;
  mode: RollingRestartMode;
  nodes: RollingRestartNode[];
  coordinatorId: string;
  stabilizationMs: number;
  recoveryTimeoutMs: number;
  pollIntervalMs: number;
  heartbeatMaxAgeMs: number;
  allowSingleAppNode?: boolean;
}

export interface RestartedNodeResult {
  id: string;
  name?: string;
  hostname?: string;
  role: RollingRestartRole;
  mode: RollingRestartMode;
  generationId: string;
  restartedAt: string;
  readyAt: string;
}

export interface RollingRestartResult {
  published: RestartedNodeResult[];
  coordinator?: RollingRestartNode;
  singleNodeWarning?: boolean;
}

function isFreshOnline(node: RollingRestartNode, now: number, heartbeatMaxAgeMs: number): boolean {
  if (node.status === 'offline' || !node.lastHeartbeatAt) return false;
  return now - node.lastHeartbeatAt <= heartbeatMaxAgeMs;
}

function matchesNode(candidate: RollingRestartNode, target: RollingRestartNode): boolean {
  if (candidate.hostname && target.hostname) {
    return candidate.hostname === target.hostname && candidate.role === target.role;
  }
  return candidate.id === target.id;
}

function orderNodes(nodes: RollingRestartNode[], coordinatorId: string): RollingRestartNode[] {
  return [...nodes].sort((left, right) => {
    if (left.id === coordinatorId) return 1;
    if (right.id === coordinatorId) return -1;
    return String(left.name || left.hostname || left.id).localeCompare(
      String(right.name || right.hostname || right.id),
    );
  });
}

async function hasReadyAppPeer(
  target: RollingRestartNode,
  options: RollingRestartOptions,
  dependencies: RollingRestartDependencies,
): Promise<boolean> {
  const now = dependencies.now();
  const peers = (await dependencies.listNodes()).filter(
    (node) => node.role === 'app' && !matchesNode(node, target) && isFreshOnline(node, now, options.heartbeatMaxAgeMs),
  );

  for (const peer of peers) {
    if (await dependencies.probeNode(peer)) return true;
  }
  return false;
}

async function waitForReplacement(
  target: RollingRestartNode,
  previousGenerationId: string,
  restartedAt: number,
  options: RollingRestartOptions,
  dependencies: RollingRestartDependencies,
): Promise<RollingRestartNode> {
  const deadline = restartedAt + options.recoveryTimeoutMs;

  while (dependencies.now() <= deadline) {
    const now = dependencies.now();
    const replacement = (await dependencies.listNodes()).find(
      (node) =>
        matchesNode(node, target) &&
        node.generationId !== undefined &&
        node.generationId !== previousGenerationId &&
        isFreshOnline(node, now, options.heartbeatMaxAgeMs),
    );

    if (replacement && (await dependencies.probeNode(replacement))) {
      if (options.stabilizationMs > 0) {
        await dependencies.sleep(options.stabilizationMs);
      }

      const stableNow = dependencies.now();
      const stableReplacement = (await dependencies.listNodes()).find(
        (node) =>
          matchesNode(node, replacement) &&
          node.generationId === replacement.generationId &&
          isFreshOnline(node, stableNow, options.heartbeatMaxAgeMs),
      );
      if (stableReplacement && (await dependencies.probeNode(stableReplacement))) {
        return stableReplacement;
      }
    }

    await dependencies.sleep(options.pollIntervalMs);
  }

  throw new RollingRestartError('node-recovery-timeout', target);
}

async function ensureAppPeerOrSingleNodeAllowed(
  target: RollingRestartNode,
  orderedNodes: RollingRestartNode[],
  options: RollingRestartOptions,
  dependencies: RollingRestartDependencies,
): Promise<boolean> {
  if (await hasReadyAppPeer(target, options, dependencies)) {
    return false;
  }

  if (options.allowSingleAppNode) {
    const now = dependencies.now();
    const otherOnlineAppNodes = (await dependencies.listNodes()).filter(
      (node) =>
        node.role === 'app' && !matchesNode(node, target) && isFreshOnline(node, now, options.heartbeatMaxAgeMs),
    );
    const appTargetCount = orderedNodes.filter((node) => node.role === 'app').length;
    if (appTargetCount <= 1 && otherOnlineAppNodes.length === 0) {
      return true;
    }
  }

  throw new RollingRestartError('no-ready-peer', target);
}

export async function validateRollingRestartPreflight(
  options: RollingRestartOptions,
  dependencies: Pick<RollingRestartDependencies, 'listNodes' | 'probeNode' | 'now'>,
): Promise<{
  orderedNodes: RollingRestartNode[];
  remoteNodes: RollingRestartNode[];
  coordinator?: RollingRestartNode;
  singleNodeWarning: boolean;
}> {
  const orderedNodes = orderNodes(options.nodes, options.coordinatorId);
  const coordinator = orderedNodes.find((node) => node.id === options.coordinatorId);
  const remoteNodes = orderedNodes.filter((node) => node.id !== options.coordinatorId);

  for (const target of remoteNodes) {
    if (!target.generationId) {
      throw new RollingRestartError('generation-unavailable', target);
    }
  }

  let singleNodeWarning = false;
  const firstAppTarget =
    remoteNodes.find((node) => node.role === 'app') || (coordinator?.role === 'app' ? coordinator : undefined);
  if (firstAppTarget) {
    singleNodeWarning = await ensureAppPeerOrSingleNodeAllowed(
      firstAppTarget,
      orderedNodes,
      options,
      dependencies as RollingRestartDependencies,
    );
  }

  return { orderedNodes, remoteNodes, coordinator, singleNodeWarning };
}

export async function runRollingRestartSequence(
  options: RollingRestartOptions,
  dependencies: RollingRestartDependencies,
): Promise<RollingRestartResult> {
  const orderedNodes = orderNodes(options.nodes, options.coordinatorId);
  const coordinator = orderedNodes.find((node) => node.id === options.coordinatorId);
  const remoteNodes = orderedNodes.filter((node) => node.id !== options.coordinatorId);
  const published: RestartedNodeResult[] = [];
  let singleNodeWarning = false;

  for (const target of remoteNodes) {
    if (!target.generationId) {
      throw new RollingRestartError('generation-unavailable', target);
    }
    if (target.role === 'app') {
      singleNodeWarning =
        (await ensureAppPeerOrSingleNodeAllowed(target, orderedNodes, options, dependencies)) || singleNodeWarning;
    }

    await dependencies.onProgress?.({ current: target, published: [...published] });
    const restartedAt = dependencies.now();
    await dependencies.restartNode(target, options.mode, options.restartId);
    const replacement = await waitForReplacement(target, target.generationId, restartedAt, options, dependencies);

    published.push({
      id: replacement.id,
      name: replacement.name,
      hostname: replacement.hostname,
      role: replacement.role,
      mode: options.mode,
      generationId: replacement.generationId as string,
      restartedAt: new Date(restartedAt).toISOString(),
      readyAt: new Date(dependencies.now()).toISOString(),
    });
    await dependencies.onProgress?.({ current: null, published: [...published] });
  }

  if (coordinator?.role === 'app') {
    singleNodeWarning =
      (await ensureAppPeerOrSingleNodeAllowed(coordinator, orderedNodes, options, dependencies)) || singleNodeWarning;
  }

  return { published, coordinator, ...(singleNodeWarning ? { singleNodeWarning: true } : {}) };
}
