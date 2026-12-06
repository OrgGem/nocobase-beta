/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * Kubernetes Adapter
 *
 * Manages worker Deployments/Pods via the K8s API and isolated one-shot CI runners
 * via `batch/v1 Job` (`restartPolicy: Never`, `backoffLimit: 0`, `activeDeadlineSeconds`,
 * `ttlSecondsAfterFinished`, `automountServiceAccountToken: false`).
 *
 * Prerequisites:
 *   - ServiceAccount with RBAC: get/list/create/patch/update on Deployments, Deployments/scale, and batch/v1 Jobs
 *   - get/list/delete on Pods and get on Pods/log
 *   - Or KUBECONFIG env var pointing to a valid kubeconfig file
 */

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

interface K8sMetadata {
  name?: string;
  namespace?: string;
  labels?: Record<string, string>;
  creationTimestamp?: string;
  resourceVersion?: string;
}

interface K8sContainerStatus {
  state?: {
    waiting?: { reason?: string; message?: string };
    terminated?: { exitCode?: number; reason?: string; message?: string };
  };
}

interface K8sPodBody {
  metadata?: K8sMetadata;
  spec?: {
    containers?: Array<{
      name?: string;
      image?: string;
      resources?: { limits?: { memory?: string; cpu?: string } };
    }>;
  };
  status?: {
    phase?: string;
    containerStatuses?: K8sContainerStatus[];
  };
}

interface K8sDeploymentBody {
  metadata?: K8sMetadata;
  spec?: {
    replicas?: number;
    template?: { metadata?: K8sMetadata };
  };
}

interface K8sJobBody {
  metadata?: K8sMetadata;
  status?: {
    active?: number;
    succeeded?: number;
    failed?: number;
    conditions?: Array<{
      type?: string;
      status?: string;
      reason?: string;
      message?: string;
    }>;
  };
}

export interface K8sAppsApiLike {
  readNamespacedDeployment(name: string, namespace: string): Promise<{ body: K8sDeploymentBody }>;
  createNamespacedDeployment(namespace: string, body: Record<string, unknown>): Promise<unknown>;
  replaceNamespacedDeployment(name: string, namespace: string, body: Record<string, unknown>): Promise<unknown>;
}

export interface K8sCoreApiLike {
  listNamespacedPod(
    namespace: string,
    pretty?: string,
    allowWatchBookmarks?: boolean,
    _continue?: string,
    fieldSelector?: string,
    labelSelector?: string,
    limit?: number,
  ): Promise<{ body: { items?: K8sPodBody[] } }>;
  readNamespacedPod(name: string, namespace: string): Promise<{ body: K8sPodBody }>;
  deleteNamespacedPod(name: string, namespace: string): Promise<unknown>;
  readNamespacedPodLog(
    name: string,
    namespace: string,
    container?: string,
    follow?: boolean,
    insecureSkipTLSVerifyBackend?: boolean,
    limitBytes?: number,
    pretty?: string,
    previous?: boolean,
    sinceSeconds?: number,
    tailLines?: number,
    timestamps?: boolean,
  ): Promise<{ body?: string }>;
}

export interface K8sBatchApiLike {
  createNamespacedJob(namespace: string, body: Record<string, unknown>): Promise<{ body?: K8sJobBody }>;
  readNamespacedJob(name: string, namespace: string): Promise<{ body: K8sJobBody }>;
  deleteNamespacedJob(
    name: string,
    namespace: string,
    pretty?: string,
    dryRun?: string,
    gracePeriodSeconds?: number,
    orphanDependents?: boolean,
    propagationPolicy?: string,
  ): Promise<unknown>;
}

interface K8sLibraryLike {
  KubeConfig: new () => {
    loadFromString(cfg: string): void;
    loadFromFile(file: string): void;
    loadFromCluster(): void;
    setCurrentContext(ctx: string): void;
    makeApiClient<T>(ctor: unknown): T;
  };
  AppsV1Api: unknown;
  CoreV1Api: unknown;
  BatchV1Api: unknown;
}

// Lazy-load to avoid hard dependency
let k8sLibCache: K8sLibraryLike | null = null;
function getK8sClient(): K8sLibraryLike {
  if (!k8sLibCache) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      k8sLibCache = require('@kubernetes/client-node') as K8sLibraryLike;
    } catch {
      throw new Error(
        '[K8sAdapter] "@kubernetes/client-node" package not found. Install it: yarn add @kubernetes/client-node',
      );
    }
  }
  return k8sLibCache;
}

export const K8S_LABEL_ONESHOT = 'orchestrator.oneshot';
export const K8S_LABEL_RUNNER_NAME = 'orchestrator.runner-name';

function sanitizeK8sDnsName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
  return cleaned || `ci-runner-${Date.now().toString(36)}`;
}

export class K8sAdapter implements IOrchestratorAdapter {
  readonly name = 'kubernetes';
  private appsApi: K8sAppsApiLike;
  private coreApi: K8sCoreApiLike;
  private batchApi: K8sBatchApiLike;
  private namespace: string;
  private workerLabelSelector: string;
  private workerLabels: Record<string, string>;

  constructor(options?: {
    kubeconfig?: string;
    context?: string;
    namespace?: string;
    workerLabelSelector?: string;
    appsApi?: K8sAppsApiLike;
    coreApi?: K8sCoreApiLike;
    batchApi?: K8sBatchApiLike;
  }) {
    this.namespace = options?.namespace || 'nocobase';
    this.workerLabelSelector = options?.workerLabelSelector || 'role=worker';
    this.workerLabels = this.parseLabelSelector(this.workerLabelSelector);

    if (options?.appsApi && options?.coreApi && options?.batchApi) {
      this.appsApi = options.appsApi;
      this.coreApi = options.coreApi;
      this.batchApi = options.batchApi;
      return;
    }

    const k8sLib = getK8sClient();
    const kc = new k8sLib.KubeConfig();

    if (options?.kubeconfig?.trim()) {
      const kubeconfig = options.kubeconfig.trim();
      if (kubeconfig.includes('\n') || kubeconfig.startsWith('apiVersion:')) {
        kc.loadFromString(kubeconfig);
      } else {
        kc.loadFromFile(kubeconfig);
      }
    } else if (process.env.KUBECONFIG) {
      kc.loadFromFile(process.env.KUBECONFIG);
    } else {
      kc.loadFromCluster();
    }

    if (options?.context) {
      kc.setCurrentContext(options.context);
    }

    this.appsApi = options?.appsApi ?? kc.makeApiClient<K8sAppsApiLike>(k8sLib.AppsV1Api);
    this.coreApi = options?.coreApi ?? kc.makeApiClient<K8sCoreApiLike>(k8sLib.CoreV1Api);
    this.batchApi = options?.batchApi ?? kc.makeApiClient<K8sBatchApiLike>(k8sLib.BatchV1Api);
  }

  async ping(): Promise<boolean> {
    try {
      await this.coreApi.listNamespacedPod(
        this.namespace,
        undefined,
        undefined,
        undefined,
        undefined,
        this.workerLabelSelector || undefined,
        1,
      );
      return true;
    } catch {
      return false;
    }
  }

  async listContainers(stack: StackConfig): Promise<ContainerInfo[]> {
    const ns = stack.namespace || this.namespace;
    const deploymentName = stack.deploymentName || stack.name;
    const labelSelector = this.joinSelectors(`app=${deploymentName}`, this.workerLabelSelector);

    try {
      const pods = await this.coreApi.listNamespacedPod(ns, undefined, undefined, undefined, undefined, labelSelector);

      return (pods.body.items || []).map((pod) => ({
        id: `${ns}/${pod.metadata?.name || 'unknown'}`,
        name: pod.metadata?.name || 'unknown',
        status: this.mapPodPhase(pod.status?.phase, pod.status?.containerStatuses),
        image: pod.spec?.containers?.[0]?.image || '',
        createdAt: new Date(pod.metadata?.creationTimestamp || Date.now()),
        labels: pod.metadata?.labels || {},
      }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to list pods for ${deploymentName} in ${ns}: ${msg}`);
    }
  }

  async scale(stack: StackConfig, replicas: number): Promise<ScaleResult> {
    const ns = stack.namespace || this.namespace;
    const deploymentName = stack.deploymentName || stack.name;

    try {
      let deployment: { body: K8sDeploymentBody };
      try {
        deployment = await this.appsApi.readNamespacedDeployment(deploymentName, ns);
      } catch (err: unknown) {
        if (!this.isNotFound(err)) {
          throw err;
        }
        if (replicas === 0) {
          return { previousReplicas: 0, currentReplicas: 0 };
        }

        await this.appsApi.createNamespacedDeployment(ns, this.buildDeployment(stack, replicas));
        return { previousReplicas: 0, currentReplicas: replicas };
      }

      this.assertDeploymentManagedByStack(stack, deployment.body);
      const previousReplicas = deployment.body.spec?.replicas || 0;

      await this.appsApi.replaceNamespacedDeployment(
        deploymentName,
        ns,
        this.buildDeployment(stack, replicas, deployment.body.metadata?.resourceVersion),
      );

      return {
        previousReplicas,
        currentReplicas: replicas,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to scale ${deploymentName}: ${msg}`);
    }
  }

  /**
   * Launch an isolated Kubernetes `batch/v1 Job` for a one-shot CI runner.
   * Uses `restartPolicy: Never`, `backoffLimit: 0`, `activeDeadlineSeconds`, `ttlSecondsAfterFinished`,
   * `automountServiceAccountToken: false`, and zero inherited worker secrets or volumes.
   */
  async launchOneShotRunner(spec: OneShotRunnerSpec): Promise<OneShotRunnerLaunchResult> {
    const image = String(spec.image || '').trim();
    if (!image) {
      throw new Error('[K8sAdapter] One-shot runner requires an explicit container image');
    }
    const rawName = String(spec.name || '').trim();
    if (!rawName) {
      throw new Error('[K8sAdapter] One-shot runner requires a job name');
    }
    const ns = spec.namespace?.trim() || this.namespace;
    const jobName = sanitizeK8sDnsName(rawName);
    const activeDeadlineSeconds = Math.max(10, Math.floor(Number(spec.timeoutSeconds || 600)));

    const labels: Record<string, string> = {
      ...(spec.labels || {}),
      [K8S_LABEL_ONESHOT]: 'true',
      [K8S_LABEL_RUNNER_NAME]: jobName,
    };

    const env = Object.entries(spec.envVars || {})
      .filter(([name]) => Boolean(name?.trim()))
      .map(([name, value]) => ({ name: name.trim(), value: String(value) }));

    const resources = this.buildResourceLimits(spec.resourceLimits);

    const containerSpec: Record<string, unknown> = {
      name: 'ci-runner',
      image,
      imagePullPolicy: 'IfNotPresent',
      ...(spec.command?.trim() ? { command: ['sh', '-lc', spec.command.trim()] } : {}),
      env,
      securityContext: {
        allowPrivilegeEscalation: false,
      },
      ...(resources ? { resources } : {}),
    };

    const jobBody: Record<string, unknown> = {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: {
        name: jobName,
        namespace: ns,
        labels,
      },
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds,
        ttlSecondsAfterFinished: 300,
        template: {
          metadata: {
            labels,
          },
          spec: {
            restartPolicy: 'Never',
            automountServiceAccountToken: false,
            containers: [containerSpec],
          },
        },
      },
    };

    await this.batchApi.createNamespacedJob(ns, jobBody);
    return {
      runnerId: `${ns}/${jobName}`,
      runnerName: jobName,
    };
  }

  async inspectOneShotRunner(runnerId: string): Promise<OneShotRunnerStatus> {
    const { ns, podName: jobName } = this.parsePodRef(runnerId, this.namespace);
    let job: K8sJobBody;
    try {
      const resp = await this.batchApi.readNamespacedJob(jobName, ns);
      job = resp.body;
    } catch (err: unknown) {
      if (this.isNotFound(err)) {
        return {
          settled: true,
          exitCode: -1,
          errorMessage: `One-shot Job ${ns}/${jobName} was removed before inspection`,
        };
      }
      throw err;
    }

    if (job.metadata?.labels?.[K8S_LABEL_ONESHOT] !== 'true') {
      throw new Error(`Kubernetes Job ${ns}/${jobName} is not an orchestrator one-shot runner`);
    }

    if ((job.status?.succeeded || 0) >= 1) {
      return { settled: true, exitCode: 0 };
    }

    const failedCond = (job.status?.conditions || []).find((c) => c.type === 'Failed' && c.status === 'True');
    if ((job.status?.failed || 0) >= 1 || failedCond) {
      let exitCode = 1;
      let detail = failedCond?.message || failedCond?.reason || 'Kubernetes one-shot Job failed';
      try {
        const pods = await this.coreApi.listNamespacedPod(
          ns,
          undefined,
          undefined,
          undefined,
          undefined,
          `job-name=${jobName}`,
        );
        const terminated = pods.body.items?.[0]?.status?.containerStatuses?.[0]?.state?.terminated;
        if (terminated && typeof terminated.exitCode === 'number') {
          exitCode = terminated.exitCode;
        }
        if (terminated?.reason || terminated?.message) {
          detail = `${terminated.reason || 'Failed'}${terminated.message ? `: ${terminated.message}` : ''}`;
        }
      } catch {
        // Keep Job-level condition summary when pod listing fails
      }
      return {
        settled: true,
        exitCode,
        errorMessage: detail,
      };
    }

    return { settled: false };
  }

  async readOneShotLogs(runnerId: string, tail = 200): Promise<string> {
    const { ns, podName: jobName } = this.parsePodRef(runnerId, this.namespace);
    const jobResp = await this.batchApi.readNamespacedJob(jobName, ns);
    if (jobResp.body.metadata?.labels?.[K8S_LABEL_ONESHOT] !== 'true') {
      throw new Error(`Kubernetes Job ${ns}/${jobName} is not an orchestrator one-shot runner`);
    }

    const pods = await this.coreApi.listNamespacedPod(
      ns,
      undefined,
      undefined,
      undefined,
      undefined,
      `job-name=${jobName}`,
    );
    const podName = pods.body.items?.[0]?.metadata?.name;
    if (!podName) {
      return '';
    }

    const logs = await this.coreApi.readNamespacedPodLog(
      podName,
      ns,
      'ci-runner',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      tail,
      true,
    );
    return logs.body || '';
  }

  async removeOneShotRunner(runnerId: string): Promise<boolean> {
    const { ns, podName: jobName } = this.parsePodRef(runnerId, this.namespace);
    try {
      const jobResp = await this.batchApi.readNamespacedJob(jobName, ns);
      if (jobResp.body.metadata?.labels?.[K8S_LABEL_ONESHOT] !== 'true') {
        throw new Error(`Refusing to delete non-oneshot Kubernetes Job ${ns}/${jobName}`);
      }
    } catch (err: unknown) {
      if (this.isNotFound(err)) return true;
      throw err;
    }

    try {
      await this.batchApi.deleteNamespacedJob(jobName, ns, undefined, undefined, undefined, undefined, 'Background');
      return true;
    } catch (err: unknown) {
      if (this.isNotFound(err)) return true;
      return false;
    }
  }

  async startContainer(_containerId: string): Promise<void> {
    throw new Error('K8s does not support starting individual pods. Use scale to add replicas.');
  }

  async stopContainer(_containerId: string): Promise<void> {
    throw new Error(
      'K8s does not support stopping individual pods. Use scale to reduce replicas, or use removePod to delete a specific pod.',
    );
  }

  async removeContainer(containerId: string): Promise<void> {
    const { ns, podName } = this.parsePodRef(containerId, this.namespace);
    try {
      await this.coreApi.deleteNamespacedPod(podName, ns);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to delete pod ${podName} in ${ns}: ${msg}`);
    }
  }

  async getStats(containerId: string): Promise<ContainerStats> {
    const { ns, podName } = this.parsePodRef(containerId, this.namespace);
    try {
      const pod = await this.coreApi.readNamespacedPod(podName, ns);
      const resourceLimits = pod.body.spec?.containers?.[0]?.resources?.limits;

      return {
        cpu: 0,
        memory: 0,
        memoryLimit: this.parseK8sMemory(resourceLimits?.memory) || 0,
        networkRx: 0,
        networkTx: 0,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to get stats for ${podName}: ${msg}`);
    }
  }

  async getLogs(containerId: string, tail = 200): Promise<string> {
    const { ns, podName } = this.parsePodRef(containerId, this.namespace);
    try {
      const logs = await this.coreApi.readNamespacedPodLog(
        podName,
        ns,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        tail,
        true,
      );
      return logs.body || '';
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to get logs for ${podName}: ${msg}`);
    }
  }

  async assertManagedByStack(stack: StackConfig, containerId: string): Promise<void> {
    const { ns, podName } = this.parsePodRef(containerId, stack.namespace || this.namespace);
    const expectedNs = stack.namespace || this.namespace;
    if (ns !== expectedNs) {
      throw new Error(`Pod ${containerId} is in namespace "${ns}", expected "${expectedNs}"`);
    }

    const pod = await this.coreApi.readNamespacedPod(podName, ns);
    const labels = pod.body.metadata?.labels || {};
    const deploymentName = stack.deploymentName || stack.name;
    const stackLabelMatches = labels['orchestrator.stack'] === stack.name;
    const workerSelectorMatches = labels.app === deploymentName && this.labelsMatch(labels, this.workerLabels);

    if (!stackLabelMatches && !workerSelectorMatches) {
      throw new Error(`Pod ${containerId} is not managed by stack "${stack.name}"`);
    }
  }

  // ─── Private ───

  private parsePodRef(containerId: string, defaultNamespace: string): { ns: string; podName: string } {
    const parts = containerId.split('/');
    if (parts.length === 2) {
      return { ns: parts[0], podName: parts[1] };
    }
    return { ns: defaultNamespace, podName: containerId };
  }

  private buildDeployment(stack: StackConfig, replicas: number, resourceVersion?: string): Record<string, unknown> {
    if (!stack.image?.trim()) {
      throw new Error(`Stack "${stack.name}" must define an image before Kubernetes can create a worker deployment`);
    }

    const namespace = stack.namespace || this.namespace;
    const deploymentName = stack.deploymentName || stack.name;
    const selectorLabels = this.buildWorkerLabels(stack);
    const labels = {
      ...selectorLabels,
      'orchestrator.template-hash': stack.templateHash || 'unknown',
    };
    const container: Record<string, unknown> = {
      name: stack.k8sContainerName || 'worker',
      image: stack.image,
      imagePullPolicy: stack.imagePullPolicy || 'IfNotPresent',
      command: ['/bin/sh', '/usr/local/bin/app-runtime-entrypoint.sh'],
      env: this.buildContainerEnv(stack),
      envFrom: this.cleanArray(stack.k8sEnvFrom),
      resources: this.buildResources(stack),
      volumeMounts: this.cleanArray(stack.k8sVolumeMounts),
      securityContext: stack.k8sSecurityContext,
    };

    for (const key of ['envFrom', 'resources', 'volumeMounts', 'securityContext']) {
      if (this.isEmptyValue(container[key])) {
        delete container[key];
      }
    }

    const volumes = this.cleanArray(stack.k8sVolumes);
    const podSpec: Record<string, unknown> = {
      containers: [container],
      ...(volumes.length > 0 ? { volumes } : {}),
    };
    if (stack.serviceAccountName?.trim()) {
      podSpec.serviceAccountName = stack.serviceAccountName.trim();
    }
    if (!this.isEmptyValue(stack.k8sPodSecurityContext)) {
      podSpec.securityContext = stack.k8sPodSecurityContext;
    }

    return {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: deploymentName,
        namespace,
        labels,
        ...(resourceVersion ? { resourceVersion } : {}),
      },
      spec: {
        replicas,
        selector: {
          matchLabels: selectorLabels,
        },
        template: {
          metadata: {
            labels,
          },
          spec: podSpec,
        },
      },
    };
  }

  private buildWorkerLabels(stack: StackConfig): Record<string, string> {
    const deploymentName = stack.deploymentName || stack.name;
    return {
      app: deploymentName,
      'orchestrator.stack': stack.name,
      'orchestrator.managed': 'true',
      ...this.workerLabels,
    };
  }

  private buildContainerEnv(stack: StackConfig): Record<string, unknown>[] {
    const envVars = stack.envVars || {};
    const nativeEnv = this.cleanArray(stack.k8sEnv);
    const names = new Set<string>([
      ...nativeEnv.map((item) => (typeof item.name === 'string' ? item.name : '')).filter(Boolean),
      ...Object.keys(envVars),
    ]);
    const env: Record<string, unknown>[] = [];

    if (!names.has('POD_NAME')) {
      env.push({
        name: 'POD_NAME',
        valueFrom: {
          fieldRef: {
            fieldPath: 'metadata.name',
          },
        },
      });
    }

    env.push(...nativeEnv);

    for (const [name, value] of Object.entries(envVars)) {
      if (!name?.trim() || nativeEnv.some((item) => item?.name === name)) {
        continue;
      }
      env.push({ name, value: String(value) });
    }

    if (!names.has('LOGGER_BASE_PATH')) {
      env.push({
        name: 'LOGGER_BASE_PATH',
        value: '/app/nocobase/storage/logs/$(POD_NAME)',
      });
    }

    return env;
  }

  private buildResourceLimits(
    resourceLimits?: StackConfig['resourceLimits'],
  ): { limits: Record<string, string> } | undefined {
    const limits = Object.entries(resourceLimits || {}).reduce(
      (acc, [key, value]) => {
        if (value) {
          acc[key] = String(value);
        }
        return acc;
      },
      {} as Record<string, string>,
    );
    return Object.keys(limits).length ? { limits } : undefined;
  }

  private buildResources(stack: StackConfig): { limits: Record<string, string> } | undefined {
    return this.buildResourceLimits(stack.resourceLimits);
  }

  private cleanArray(value?: Record<string, unknown>[]): Record<string, unknown>[] {
    return Array.isArray(value) ? value.filter((item) => Boolean(item && typeof item === 'object')) : [];
  }

  private isEmptyValue(value: unknown): boolean {
    if (!value) return true;
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length === 0;
    return false;
  }

  private isNotFound(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const candidate = err as {
      response?: { statusCode?: number };
      statusCode?: number;
      body?: { code?: number };
    };
    return candidate.response?.statusCode === 404 || candidate.statusCode === 404 || candidate.body?.code === 404;
  }

  private assertDeploymentManagedByStack(stack: StackConfig, deployment: K8sDeploymentBody): void {
    const labels = {
      ...(deployment?.metadata?.labels || {}),
      ...(deployment?.spec?.template?.metadata?.labels || {}),
    };
    const stackLabelMatches = labels['orchestrator.stack'] === stack.name;
    const workerSelectorMatches = this.labelsMatch(labels, this.workerLabels);

    if (!stackLabelMatches && !workerSelectorMatches) {
      throw new Error(
        `Deployment ${
          deployment?.metadata?.name || stack.deploymentName || stack.name
        } does not match the configured worker label selector`,
      );
    }
  }

  private joinSelectors(...selectors: Array<string | undefined>): string | undefined {
    const joined = selectors
      .map((s) => s?.trim())
      .filter(Boolean)
      .join(',');
    return joined || undefined;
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
    const entries = Object.entries(expected);
    if (entries.length === 0) return false;
    return entries.every(([k, v]) => labels[k] === v);
  }

  private mapPodPhase(phase?: string, containerStatuses?: K8sContainerStatus[]): ContainerInfo['status'] {
    if (containerStatuses?.length) {
      const cs = containerStatuses[0];
      if (cs.state?.waiting?.reason === 'CrashLoopBackOff') return 'error';
      if (cs.state?.waiting) return 'pending';
      if (cs.state?.terminated) return 'exited';
    }

    switch (phase) {
      case 'Running':
        return 'running';
      case 'Pending':
        return 'pending';
      case 'Succeeded':
        return 'exited';
      case 'Failed':
        return 'error';
      default:
        return 'stopped';
    }
  }

  private parseK8sMemory(mem?: string): number {
    if (!mem) return 0;
    const match = mem.match(/^(\d+)(Ki|Mi|Gi|Ti)?$/);
    if (!match) return parseInt(mem, 10) || 0;
    const val = parseInt(match[1], 10);
    switch (match[2]) {
      case 'Ki':
        return val * 1024;
      case 'Mi':
        return val * 1024 * 1024;
      case 'Gi':
        return val * 1024 * 1024 * 1024;
      case 'Ti':
        return val * 1024 * 1024 * 1024 * 1024;
      default:
        return val;
    }
  }
}
