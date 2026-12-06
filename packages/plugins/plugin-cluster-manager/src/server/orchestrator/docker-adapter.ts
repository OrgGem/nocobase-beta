/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * Docker Adapter — Worker & Isolated One-Shot Runner implementation
 *
 * Uses dockerode to communicate with the Docker daemon via unix socket or TCP.
 * Worker containers are tagged with label `orchestrator.stack=<stackName>`, while
 * isolated one-shot CI runners are tagged with `orchestrator.oneshot=true` and
 * NEVER inherit host app environment variables, volumes, or Docker socket mounts.
 *
 * Security: Docker socket = root on host. Only admin users should access
 * orchestrator actions (enforced by ACL in plugin.ts).
 */

import * as os from 'os';
import type {
  ContainerInfo,
  ContainerStats,
  IOrchestratorAdapter,
  OneShotRunnerLaunchResult,
  OneShotRunnerSpec,
  OneShotRunnerStatus,
  ScaleResult,
  StackConfig,
} from './types';

interface DockerContainerSummary {
  Id: string;
  Names?: string[];
  State: string;
  Image: string;
  Created: number;
  Labels?: Record<string, string>;
}

interface DockerContainerInspectInfo {
  Config?: {
    Image?: string;
    Env?: string[];
    Labels?: Record<string, string>;
  };
  HostConfig?: {
    Binds?: string[];
  };
  NetworkSettings?: {
    Networks?: Record<string, unknown>;
  };
  State?: {
    Status?: string;
    Running?: boolean;
    ExitCode?: number;
    OOMKilled?: boolean;
    Error?: string;
  };
}

interface DockerContainerStatsPayload {
  cpu_stats: {
    cpu_usage: { total_usage: number; percpu_usage?: number[] };
    system_cpu_usage: number;
    online_cpus?: number;
  };
  precpu_stats: {
    cpu_usage: { total_usage: number };
    system_cpu_usage: number;
  };
  memory_stats: {
    usage?: number;
    limit?: number;
  };
  networks?: Record<string, { rx_bytes?: number; tx_bytes?: number }>;
}

interface DockerContainerHandle {
  id: string;
  inspect(): Promise<DockerContainerInspectInfo>;
  start(): Promise<void>;
  stop(opts?: { t?: number }): Promise<void>;
  remove(opts?: { force?: boolean }): Promise<void>;
  stats(opts: { stream: false }): Promise<DockerContainerStatsPayload>;
  logs(opts: { stdout: boolean; stderr: boolean; tail: number; timestamps: boolean }): Promise<Buffer | string>;
}

export interface DockerClientLike {
  ping(): Promise<unknown>;
  listContainers(opts: { all?: boolean; filters?: { label?: string[] } }): Promise<DockerContainerSummary[]>;
  getContainer(id: string): DockerContainerHandle;
  createContainer(opts: Record<string, unknown>): Promise<DockerContainerHandle>;
  getNetwork(name: string): { connect(opts: { Container: string }): Promise<unknown> };
  listNetworks(): Promise<Array<{ Id: string; Name: string }>>;
}

type DockerodeConstructor = new (opts: { socketPath?: string; host?: string; port?: number }) => DockerClientLike;

// Lazy-load dockerode to avoid hard dependency when adapter is not used
let DockerodeCtor: DockerodeConstructor | null = null;
function getDockerode(): DockerodeConstructor {
  if (!DockerodeCtor) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      DockerodeCtor = require('dockerode') as DockerodeConstructor;
    } catch {
      throw new Error('[DockerAdapter] "dockerode" package not found. Install it: yarn add dockerode');
    }
  }
  return DockerodeCtor;
}

const LABEL_STACK = 'orchestrator.stack';
const LABEL_MANAGED = 'orchestrator.managed';
export const LABEL_ONESHOT = 'orchestrator.oneshot';
export const LABEL_DEADLINE_MS = 'orchestrator.deadline-ms';

function isDockerNotFound(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { statusCode?: number; reason?: string; message?: string };
  return (
    candidate.statusCode === 404 ||
    String(candidate.reason || '')
      .toLowerCase()
      .includes('no such container') ||
    String(candidate.message || '')
      .toLowerCase()
      .includes('no such container')
  );
}

// The app container mounts the Docker socket to manage workers; a worker or sandbox inheriting it would get root on the host.
export function inheritableBinds(binds: string[]): string[] {
  return binds.filter((bind) => !bind.includes('docker.sock'));
}

export class DockerAdapter implements IOrchestratorAdapter {
  readonly name = 'docker';
  private docker: DockerClientLike;
  private workerLabels: Record<string, string>;

  constructor(options?: {
    socketPath?: string;
    host?: string;
    port?: number;
    workerLabelSelector?: string;
    dockerClient?: DockerClientLike;
  }) {
    if (options?.dockerClient) {
      this.docker = options.dockerClient;
    } else {
      const Docker = getDockerode();
      if (options?.host) {
        this.docker = new Docker({ host: options.host, port: options.port || 2376 });
      } else {
        this.docker = new Docker({
          socketPath: options?.socketPath || '/var/run/docker.sock',
        });
      }
    }
    this.workerLabels = this.parseLabelSelector(options?.workerLabelSelector);
  }

  async ping(): Promise<boolean> {
    try {
      await this.docker.ping();
      return true;
    } catch {
      return false;
    }
  }

  async listContainers(stack: StackConfig): Promise<ContainerInfo[]> {
    const containers = await this.docker.listContainers({
      all: true,
      filters: {
        label: [`${LABEL_STACK}=${stack.name}`, `${LABEL_MANAGED}=true`, ...this.buildLabelFilters(this.workerLabels)],
      },
    });

    return containers.map((c) => ({
      id: c.Id.substring(0, 12),
      name: (c.Names?.[0] || '').replace(/^\//, ''),
      status: this.mapState(c.State),
      image: c.Image,
      createdAt: new Date(c.Created * 1000),
      labels: c.Labels || {},
    }));
  }

  async assertManagedByStack(stack: StackConfig, containerId: string): Promise<void> {
    const container = this.docker.getContainer(containerId);
    const info = await container.inspect();
    const labels = info?.Config?.Labels || {};

    if (labels[LABEL_MANAGED] !== 'true' || labels[LABEL_STACK] !== stack.name) {
      throw new Error(`Container ${containerId} is not managed by stack "${stack.name}"`);
    }

    if (!this.labelsMatch(labels, this.workerLabels)) {
      throw new Error(`Container ${containerId} does not match the configured worker label selector`);
    }
  }

  async scale(stack: StackConfig, replicas: number): Promise<ScaleResult> {
    const current = await this.listContainers(stack);
    const running = current.filter((c) => c.status === 'running');
    const diff = replicas - running.length;

    const result: ScaleResult = {
      previousReplicas: running.length,
      currentReplicas: replicas,
      containersCreated: [],
      containersRemoved: [],
    };

    if (diff > 0) {
      let targetNetworks = stack.networks && stack.networks.length > 0 ? stack.networks : [];
      const targetNetworkMode = stack.networkMode;
      let targetEnvVars = this.buildEnvArray(stack.envVars);
      let targetVolumes = stack.volumes || [];
      let targetImage = stack.image;

      // Auto-detect current container's configuration to inherit networks and env vars for workers
      try {
        const myContainerId = os.hostname();
        const myContainer = this.docker.getContainer(myContainerId);
        const myInfo = await myContainer.inspect();

        if (!targetImage && myInfo?.Config?.Image) {
          targetImage = myInfo.Config.Image;
          console.log('[DockerAdapter] Inherited image from app container:', targetImage);
        }

        if (myInfo?.NetworkSettings?.Networks) {
          const inheritedNetworks = Object.keys(myInfo.NetworkSettings.Networks);
          targetNetworks = Array.from(new Set([...inheritedNetworks, ...targetNetworks]));
          console.log('[DockerAdapter] Inherited networks:', targetNetworks);
        }

        if (myInfo?.Config?.Env) {
          const envDict: Record<string, string> = {};
          myInfo.Config.Env.forEach((e: string) => {
            const idx = e.indexOf('=');
            if (idx !== -1) {
              envDict[e.substring(0, idx)] = e.substring(idx + 1);
            }
          });
          Object.assign(envDict, stack.envVars || {});
          targetEnvVars = Object.entries(envDict).map(([k, v]) => `${k}=${v}`);
        }
        if (myInfo?.HostConfig?.Binds) {
          const inheritedBinds = inheritableBinds(myInfo.HostConfig.Binds);
          targetVolumes = Array.from(new Set([...inheritedBinds, ...targetVolumes]));
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[DockerAdapter] Failed to inherit container config:', msg);
      }

      const hasLoggerBase = targetEnvVars.some((e) => e.startsWith('LOGGER_BASE_PATH='));
      if (!hasLoggerBase) {
        targetEnvVars.push(`LOGGER_BASE_PATH=/app/nocobase/storage/logs/${stack.name}`);
      }

      if (!targetImage) {
        throw new Error(
          `[DockerAdapter] No image configured for stack "${stack.name}" and the app container image could not be determined.`,
        );
      }

      for (let i = 0; i < diff; i++) {
        const suffix = `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
        const containerName = `${stack.name}-${suffix}`;

        const hostConfig: Record<string, unknown> = {
          Binds: targetVolumes,
          RestartPolicy: { Name: stack.restartPolicy || 'unless-stopped' },
          SecurityOpt: stack.dockerSecurityOpt ?? ['no-new-privileges:true'],
        };

        if (stack.resourceLimits?.memory) {
          hostConfig.Memory = this.parseMemory(stack.resourceLimits.memory);
        }

        if (targetNetworkMode) {
          hostConfig.NetworkMode = targetNetworkMode;
        } else if (targetNetworks.length > 0) {
          hostConfig.NetworkMode = targetNetworks[0];
        }

        if (stack.dockerCapAdd?.length) {
          hostConfig.CapAdd = stack.dockerCapAdd;
        }
        if (stack.dockerCapDrop?.length) {
          hostConfig.CapDrop = stack.dockerCapDrop;
        }

        const createOpts: Record<string, unknown> = {
          Image: targetImage,
          name: containerName,
          Cmd: ['/bin/sh', '/usr/local/bin/app-runtime-entrypoint.sh'],
          Env: targetEnvVars,
          Labels: {
            [LABEL_STACK]: stack.name,
            [LABEL_MANAGED]: 'true',
            'orchestrator.template-hash': stack.templateHash || 'unknown',
            ...this.workerLabels,
          },
          HostConfig: hostConfig,
        };

        const container = await this.docker.createContainer(createOpts);

        if (targetNetworks.length > 0) {
          const startIndex = targetNetworkMode ? 0 : 1;
          for (let netIdx = startIndex; netIdx < targetNetworks.length; netIdx++) {
            try {
              const net = this.docker.getNetwork(targetNetworks[netIdx]);
              await net.connect({ Container: container.id });
            } catch (err: unknown) {
              const errMsg = err instanceof Error ? err.message : String(err);
              console.warn(
                `[DockerAdapter] Failed to connect container ${container.id} to network ${targetNetworks[netIdx]}: ${errMsg}`,
              );
            }
          }
        }

        await container.start();
        result.containersCreated?.push(container.id.substring(0, 12));
      }
    } else if (diff < 0) {
      const sorted = running.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const toRemove = sorted.slice(0, Math.abs(diff));

      for (const c of toRemove) {
        try {
          const container = this.docker.getContainer(c.id);
          await container.stop({ t: 10 }).catch(() => {});
          await container.remove({ force: true });
          result.containersRemoved?.push(c.id);
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          result.containersRemoved?.push(`${c.id} (error: ${errMsg})`);
        }
      }
    }

    return result;
  }

  /**
   * Launch an isolated one-shot CI runner container.
   * Explicitly forbids inheriting any environment variables, binds, or Docker sockets from the NocoBase host container.
   */
  async launchOneShotRunner(spec: OneShotRunnerSpec): Promise<OneShotRunnerLaunchResult> {
    const image = String(spec.image || '').trim();
    if (!image) {
      throw new Error('[DockerAdapter] One-shot runner requires an explicit container image');
    }
    const rawName = String(spec.name || '').trim();
    if (!rawName) {
      throw new Error('[DockerAdapter] One-shot runner requires a container name');
    }
    const safeName = rawName.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 120);
    const timeoutSeconds = Math.max(10, Number(spec.timeoutSeconds || 600));
    const deadlineMs =
      typeof spec.deadlineMs === 'number' && Number.isFinite(spec.deadlineMs) && spec.deadlineMs > 0
        ? Math.floor(spec.deadlineMs)
        : Date.now() + timeoutSeconds * 1000;

    const envList = this.buildEnvArray(spec.envVars);
    const networks = Array.isArray(spec.networks)
      ? spec.networks.map((n) => String(n || '').trim()).filter(Boolean)
      : [];

    const hostConfig: Record<string, unknown> = {
      Binds: [],
      RestartPolicy: { Name: 'no' },
      SecurityOpt: ['no-new-privileges:true'],
    };
    if (networks.length > 0) {
      hostConfig.NetworkMode = networks[0];
    }
    if (spec.resourceLimits?.memory) {
      const memBytes = this.parseMemory(spec.resourceLimits.memory);
      if (memBytes) hostConfig.Memory = memBytes;
    }

    const createOpts: Record<string, unknown> = {
      Image: image,
      name: safeName,
      ...(spec.command?.trim() ? { Cmd: ['sh', '-lc', spec.command.trim()] } : {}),
      Env: envList,
      Labels: {
        ...(spec.labels || {}),
        [LABEL_ONESHOT]: 'true',
        [LABEL_DEADLINE_MS]: String(deadlineMs),
      },
      HostConfig: hostConfig,
    };

    const container = await this.docker.createContainer(createOpts);
    for (let idx = 1; idx < networks.length; idx += 1) {
      try {
        const net = this.docker.getNetwork(networks[idx]);
        await net.connect({ Container: container.id });
      } catch (err: unknown) {
        await container.remove({ force: true }).catch(() => {});
        throw new Error(
          `[DockerAdapter] Failed attaching one-shot runner ${safeName} to network "${networks[idx]}": ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    try {
      await container.start();
    } catch (err: unknown) {
      await container.remove({ force: true }).catch(() => {});
      throw err;
    }

    return {
      runnerId: String(container.id || safeName),
      runnerName: safeName,
    };
  }

  async inspectOneShotRunner(runnerId: string): Promise<OneShotRunnerStatus> {
    const container = this.docker.getContainer(runnerId);
    let info: DockerContainerInspectInfo;
    try {
      info = await container.inspect();
    } catch (err: unknown) {
      if (isDockerNotFound(err)) {
        return {
          settled: true,
          exitCode: -1,
          errorMessage: `One-shot container ${runnerId} was removed before inspection`,
        };
      }
      throw err;
    }

    const labels = info?.Config?.Labels || {};
    if (labels[LABEL_ONESHOT] !== 'true') {
      throw new Error(`Container ${runnerId} is not an orchestrator one-shot runner`);
    }

    const status = String(info?.State?.Status || '').toLowerCase();
    if (status === 'exited' || status === 'dead') {
      const exitCode = Number(info?.State?.ExitCode ?? -1);
      const oomNote = info?.State?.OOMKilled ? ' (OOMKilled)' : '';
      const rawErr = info?.State?.Error ? `: ${info.State.Error}` : '';
      return {
        settled: true,
        exitCode,
        ...(exitCode !== 0 || info?.State?.OOMKilled
          ? { errorMessage: `One-shot container exited with code ${exitCode}${oomNote}${rawErr}` }
          : {}),
      };
    }

    return { settled: false };
  }

  async readOneShotLogs(runnerId: string, tail = 200): Promise<string> {
    const container = this.docker.getContainer(runnerId);
    const info = await container.inspect();
    const labels = info?.Config?.Labels || {};
    if (labels[LABEL_ONESHOT] !== 'true') {
      throw new Error(`Container ${runnerId} is not an orchestrator one-shot runner`);
    }
    return this.getLogs(runnerId, tail);
  }

  async removeOneShotRunner(runnerId: string): Promise<boolean> {
    const container = this.docker.getContainer(runnerId);
    try {
      const info = await container.inspect();
      const labels = info?.Config?.Labels || {};
      if (labels[LABEL_ONESHOT] !== 'true') {
        throw new Error(`Refusing to remove non-oneshot container ${runnerId}`);
      }
    } catch (err: unknown) {
      if (isDockerNotFound(err)) return true;
      throw err;
    }

    try {
      await container.stop({ t: 5 }).catch(() => {});
      await container.remove({ force: true });
      return true;
    } catch (err: unknown) {
      if (isDockerNotFound(err)) return true;
      return false;
    }
  }

  async reapExpiredOneShotRunners(nowMs = Date.now()): Promise<string[]> {
    const containers = await this.docker.listContainers({
      all: true,
      filters: {
        label: [`${LABEL_ONESHOT}=true`],
      },
    });
    const reaped: string[] = [];
    for (const c of containers) {
      const deadline = Number(c.Labels?.[LABEL_DEADLINE_MS] || 0);
      if (Number.isFinite(deadline) && deadline > 0 && deadline <= nowMs) {
        const removed = await this.removeOneShotRunner(c.Id).catch(() => false);
        if (removed) {
          reaped.push(c.Id);
        }
      }
    }
    return reaped;
  }

  async startContainer(containerId: string): Promise<void> {
    const container = this.docker.getContainer(containerId);
    await container.start();
  }

  async stopContainer(containerId: string, timeoutSecs = 10): Promise<void> {
    const container = this.docker.getContainer(containerId);
    await container.stop({ t: timeoutSecs });
  }

  async removeContainer(containerId: string): Promise<void> {
    const container = this.docker.getContainer(containerId);
    await container.stop({ t: 5 }).catch(() => {});
    await container.remove({ force: true });
  }

  async getStats(containerId: string): Promise<ContainerStats> {
    const container = this.docker.getContainer(containerId);
    const stats = await container.stats({ stream: false });

    const cpuDelta = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage;
    const systemDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage;
    const numCpus = stats.cpu_stats.online_cpus || stats.cpu_stats.cpu_usage.percpu_usage?.length || 1;
    const cpuPercent = systemDelta > 0 ? (cpuDelta / systemDelta) * numCpus * 100 : 0;

    const memUsage = stats.memory_stats.usage || 0;
    const memLimit = stats.memory_stats.limit || 0;

    let netRx = 0;
    let netTx = 0;
    if (stats.networks) {
      for (const iface of Object.values(stats.networks)) {
        netRx += iface.rx_bytes || 0;
        netTx += iface.tx_bytes || 0;
      }
    }

    return {
      cpu: Math.round(cpuPercent * 100) / 100,
      memory: memUsage,
      memoryLimit: memLimit,
      networkRx: netRx,
      networkTx: netTx,
    };
  }

  async getLogs(containerId: string, tail = 200): Promise<string> {
    const container = this.docker.getContainer(containerId);
    const logBuffer = await container.logs({
      stdout: true,
      stderr: true,
      tail,
      timestamps: true,
    });

    return this.demuxDockerLogs(logBuffer);
  }

  async listNetworks(): Promise<{ id: string; name: string }[]> {
    const networks = await this.docker.listNetworks();
    return networks.map((n) => ({
      id: n.Id,
      name: n.Name,
    }));
  }

  // ─── Private helpers ───

  private mapState(state: string): ContainerInfo['status'] {
    switch (state) {
      case 'running':
        return 'running';
      case 'created':
        return 'creating';
      case 'exited':
      case 'dead':
        return 'exited';
      case 'paused':
      case 'restarting':
        return 'stopped';
      default:
        return 'error';
    }
  }

  private buildEnvArray(envVars?: Record<string, string>): string[] {
    if (!envVars) return [];
    return Object.entries(envVars).map(([k, v]) => `${k}=${v}`);
  }

  private buildLabelFilters(labels: Record<string, string>): string[] {
    return Object.entries(labels).map(([k, v]) => `${k}=${v}`);
  }

  private parseLabelSelector(selector?: string): Record<string, string> {
    if (!selector?.trim()) return {};
    return selector
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .reduce(
        (acc, part) => {
          const [key, ...valueParts] = part.split('=');
          const value = valueParts.join('=');
          if (key?.trim() && value?.trim()) {
            acc[key.trim()] = value.trim();
          }
          return acc;
        },
        {} as Record<string, string>,
      );
  }

  private labelsMatch(labels: Record<string, string>, expected: Record<string, string>): boolean {
    return Object.entries(expected).every(([k, v]) => labels[k] === v);
  }

  private parseMemory(mem?: string): number | undefined {
    if (!mem) return undefined;
    const match = mem.match(/^(\d+)(Mi|Gi|Ki)?$/i);
    if (!match) return undefined;
    const val = parseInt(match[1], 10);
    const unit = (match[2] || 'Mi').toLowerCase();
    switch (unit) {
      case 'ki':
        return val * 1024;
      case 'mi':
        return val * 1024 * 1024;
      case 'gi':
        return val * 1024 * 1024 * 1024;
      default:
        return val * 1024 * 1024;
    }
  }

  private demuxDockerLogs(buffer: Buffer | string): string {
    if (typeof buffer === 'string') return buffer;

    const lines: string[] = [];
    let offset = 0;
    while (offset < buffer.length) {
      if (offset + 8 > buffer.length) break;
      const size = buffer.readUInt32BE(offset + 4);
      offset += 8;
      if (offset + size > buffer.length) break;
      lines.push(buffer.toString('utf8', offset, offset + size).trimEnd());
      offset += size;
    }
    return lines.join('\n');
  }
}
