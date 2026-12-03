/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Transaction } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  EXECUTION_STATUS,
  Instruction,
  JOB_STATUS,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import {
  CHANNELS,
  COLLECTIONS,
  INSTRUCTION_TYPES,
  RUN_DIRECTIONS,
  RUN_STATUS,
  WORKFLOW_KEYS,
  type MigrationChannel,
} from '../../../shared/constants';
import type {
  EntityId,
  ExportSelection,
  ImportOptions,
  MigrationExportInstructionConfig,
  MigrationImportInstructionConfig,
  MigrationValidateInstructionConfig,
  TransportArtifactMeta,
  TransportConfig,
} from '../../../shared/types';
import type { MigrationBundleService } from '../MigrationBundleService';
import type { MigrationTransportManager } from '../transports/MigrationTransportManager';

const RECONCILE_INTERVAL_MS = 30_000;
const DISPATCH_GRACE_MS = 15_000;

interface LockManagerLike {
  tryAcquire?: (
    key: string,
    ttl?: number,
  ) => Promise<{ runExclusive: <T>(fn: () => Promise<T>, ttl?: number) => Promise<T> } | null>;
  runExclusive?: <T>(key: string, fn: () => Promise<T>, ttl?: number) => Promise<T>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toPlain(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== 'object') return {};
  const r = row as { toJSON?: () => Record<string, unknown>; get?: () => unknown };
  if (typeof r.toJSON === 'function') return r.toJSON();
  if (typeof r.get === 'function') {
    const v = r.get();
    if (v && typeof v === 'object') return { ...(v as Record<string, unknown>) };
  }
  return { ...(row as Record<string, unknown>) };
}

function extractContextRunData(processor: Processor): Record<string, unknown> | null {
  const ctx = (processor as unknown as { execution?: { context?: unknown } }).execution?.context;
  if (isPlainRecord(ctx) && isPlainRecord(ctx.data)) {
    return ctx.data;
  }
  return null;
}

async function executeInstructionStep(ignoreFail: boolean, work: () => Promise<Record<string, unknown>>) {
  try {
    const result = await work();
    return { status: JOB_STATUS.RESOLVED, result };
  } catch (err) {
    const errorMessage = String((err as Error).message || err);
    return {
      status: ignoreFail ? JOB_STATUS.RESOLVED : JOB_STATUS.FAILED,
      result: { ok: false, errorMessage },
    };
  }
}

class MigrationExportInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: MigrationWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, _prevJob: JobModel | null, processor: Processor) {
    const rawConfig = (processor.getParsedValue(node.config ?? {}, node.id) ?? {}) as MigrationExportInstructionConfig;
    const runData = extractContextRunData(processor);
    return await executeInstructionStep(Boolean(rawConfig.ignoreFail), () =>
      this.service.executeExportStep(rawConfig, runData, processor.execution?.id),
    );
  }
}

class MigrationValidateInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: MigrationWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, _prevJob: JobModel | null, processor: Processor) {
    const rawConfig = (processor.getParsedValue(node.config ?? {}, node.id) ??
      {}) as MigrationValidateInstructionConfig;
    const runData = extractContextRunData(processor);
    return await executeInstructionStep(Boolean(rawConfig.ignoreFail), () =>
      this.service.executeValidateStep(rawConfig, runData, processor.execution?.id),
    );
  }
}

class MigrationImportInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: MigrationWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, _prevJob: JobModel | null, processor: Processor) {
    const rawConfig = (processor.getParsedValue(node.config ?? {}, node.id) ?? {}) as MigrationImportInstructionConfig;
    const runData = extractContextRunData(processor);
    return await executeInstructionStep(Boolean(rawConfig.ignoreFail), () =>
      this.service.executeImportStep(rawConfig, runData, processor.execution?.id),
    );
  }
}

export class MigrationWorkflowService {
  private workflowPlugin?: WorkflowPlugin;
  private timer?: NodeJS.Timeout;
  private stopping = false;
  private executionSaveHook?: (execution: ModelWithGet, options?: { transaction?: Transaction }) => Promise<void>;

  constructor(
    readonly app: Application,
    private readonly bundleService: MigrationBundleService,
    private readonly transports: MigrationTransportManager,
  ) {}

  isStopping(): boolean {
    return this.stopping;
  }

  isAvailable(): boolean {
    return Boolean(this.workflowPlugin);
  }

  private resolveWorkflowPlugin(): WorkflowPlugin | undefined {
    try {
      const wf = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
        | (WorkflowPlugin & { enabled?: boolean })
        | undefined;
      if (wf && wf.enabled !== false && typeof wf.registerInstruction === 'function') {
        return wf;
      }
    } catch {
      // Optional workflow plugin
    }
    return undefined;
  }

  private hasManualPlugin(): boolean {
    try {
      const manual = (this.app.pm.get('workflow-manual') || this.app.pm.get('@nocobase/plugin-workflow-manual')) as
        | { enabled?: boolean }
        | undefined;
      return Boolean(manual && manual.enabled !== false);
    } catch {
      return false;
    }
  }

  registerInstructions(): void {
    const wf = this.resolveWorkflowPlugin();
    if (!wf) {
      return;
    }
    this.workflowPlugin = wf;
    wf.registerInstruction(INSTRUCTION_TYPES.export, new MigrationExportInstruction(wf, this));
    wf.registerInstruction(INSTRUCTION_TYPES.validate, new MigrationValidateInstruction(wf, this));
    wf.registerInstruction(INSTRUCTION_TYPES.import, new MigrationImportInstruction(wf, this));

    // Synchronize terminal migrationRuns status after Processor.exit() finishes persisting jobs & execution
    this.executionSaveHook = async (executionModel: ModelWithGet, options?: { transaction?: Transaction }) => {
      const rawStatus = executionModel.get('status');
      if (rawStatus == null) return;
      const status = Number(rawStatus);
      if (status === EXECUTION_STATUS.STARTED) {
        return;
      }
      const executionId = executionModel.get('id') as EntityId | undefined;
      if (executionId == null) return;

      const runsRepo = this.safeRunsRepo();
      if (!runsRepo) return;

      try {
        if (status === EXECUTION_STATUS.RESOLVED) {
          await runsRepo.update({
            filter: { executionId, status: { $ne: RUN_STATUS.completed } },
            values: { status: RUN_STATUS.completed, errorMessage: null },
            transaction: options?.transaction,
          });
        } else if (status === EXECUTION_STATUS.REJECTED || status === EXECUTION_STATUS.CANCELED) {
          await runsRepo.update({
            filter: { executionId, status: { $ne: RUN_STATUS.rejected } },
            values: { status: RUN_STATUS.rejected, errorMessage: 'Migration approval was rejected.' },
            transaction: options?.transaction,
          });
        } else if (status < 0) {
          await runsRepo.update({
            filter: { executionId, status: { $nin: [RUN_STATUS.failed, RUN_STATUS.rejected] } },
            values: { status: RUN_STATUS.failed },
            transaction: options?.transaction,
          });
        }
      } catch {
        // Ignore if runs table unavailable during teardown
      }
    };
    this.app.db.on('executions.afterSave', this.executionSaveHook);
  }

  async start(): Promise<void> {
    this.stopping = false;
    if (!this.workflowPlugin) {
      this.workflowPlugin = this.resolveWorkflowPlugin();
    }
    if (!this.workflowPlugin) {
      return;
    }
    await this.provisionManagedWorkflows().catch((err) => {
      this.app.logger?.warn?.('[plugin-migration-manager] workflow provisioning skipped', { error: String(err) });
    });

    if (!this.timer) {
      this.timer = setInterval(() => {
        this.reconcile().catch((err) => {
          this.app.logger?.warn?.('[plugin-migration-manager] reconcile error', { error: String(err) });
        });
      }, RECONCILE_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.executionSaveHook) {
      this.app.db.off('executions.afterSave', this.executionSaveHook);
      this.executionSaveHook = undefined;
    }
  }

  private async runWithLock<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
    const lockManager = (this.app as unknown as { lockManager?: LockManagerLike }).lockManager;
    if (lockManager?.tryAcquire) {
      const handle = await lockManager.tryAcquire(key, 30_000);
      if (!handle) {
        return null;
      }
      return await handle.runExclusive(fn, 60_000);
    }
    if (lockManager?.runExclusive) {
      return await lockManager.runExclusive(key, fn, 60_000);
    }
    return await fn();
  }

  async provisionManagedWorkflows(): Promise<void> {
    if (!this.workflowPlugin) return;

    await this.runWithLock('migration-manager:provision', async () => {
      const wfRepo = this.app.db.getRepository('workflows');

      const ensureFlow = async (
        key: string,
        title: string,
        nodes: Array<{ key: string; title: string; type: string; config: Record<string, unknown> }>,
      ) => {
        const existing = await wfRepo.findOne({ filter: { key } });
        if (existing) {
          return;
        }
        await this.app.db.sequelize.transaction(async (transaction: Transaction) => {
          const flow = (await wfRepo.create({
            values: {
              key,
              title,
              type: 'collection',
              sync: false,
              enabled: false,
              config: {
                collection: COLLECTIONS.runs,
                mode: 1,
                appends: [],
                condition: {
                  $and: [{ workflowKey: { $eq: key } }],
                },
              },
              options: {
                migrationManager: { managed: true, version: 1 },
              },
            },
            transaction,
          })) as WorkflowModel;

          let previous: Awaited<ReturnType<WorkflowModel['createNode']>> | null = null;
          for (const def of nodes) {
            const created = await flow.createNode({ ...def, upstreamId: previous?.id ?? null }, { transaction });
            if (previous) {
              await previous.update({ downstreamId: created.id }, { transaction });
            }
            previous = created;
          }

          await flow.update({ enabled: true }, { transaction });
        });
      };

      await ensureFlow(WORKFLOW_KEYS.exportRun, 'Migration Manager: Export Package', [
        {
          key: 'migration_export',
          title: 'Export Migration Bundle',
          type: INSTRUCTION_TYPES.export,
          config: {},
        },
      ]);

      await ensureFlow(WORKFLOW_KEYS.importDirect, 'Migration Manager: Validate & Import', [
        {
          key: 'migration_validate',
          title: 'Validate Migration Bundle',
          type: INSTRUCTION_TYPES.validate,
          config: {},
        },
        {
          key: 'migration_import',
          title: 'Apply Migration Bundle',
          type: INSTRUCTION_TYPES.import,
          config: {},
        },
      ]);

      if (this.hasManualPlugin()) {
        await ensureFlow(WORKFLOW_KEYS.importApproval, 'Migration Manager: Approval & Import', [
          {
            key: 'migration_validate',
            title: 'Validate Migration Bundle',
            type: INSTRUCTION_TYPES.validate,
            config: {},
          },
          {
            key: 'migration_approval',
            title: '{{$jobsMapByNodeKey.migration_validate.taskTitle}}',
            type: 'manual',
            config: {
              mode: 0,
              title: '{{$jobsMapByNodeKey.migration_validate.taskTitle}}',
              assignees: ['{{$jobsMapByNodeKey.migration_validate.approverIds}}'],
              forms: {
                approval: {
                  type: 'custom',
                  actions: [
                    { key: 'approve', status: 1 },
                    { key: 'reject', status: -5 },
                  ],
                },
              },
            },
          },
          {
            key: 'migration_import',
            title: 'Apply Approved Migration Bundle',
            type: INSTRUCTION_TYPES.import,
            config: {},
          },
        ]);
      }
    });
  }

  async enqueueRun(params: {
    title: string;
    direction: 'export' | 'import';
    channel: MigrationChannel;
    profileId?: EntityId | null;
    requireApproval?: boolean;
    approverIds?: EntityId[];
    selection?: ExportSelection;
    transportConfig: TransportConfig;
    importOptions?: ImportOptions;
    createdById?: EntityId | null;
  }): Promise<Record<string, unknown>> {
    await this.provisionManagedWorkflows().catch(() => undefined);

    const useApproval =
      params.direction === RUN_DIRECTIONS.import && Boolean(params.requireApproval) && this.hasManualPlugin();
    const workflowKey =
      params.direction === RUN_DIRECTIONS.export
        ? WORKFLOW_KEYS.exportRun
        : useApproval
          ? WORKFLOW_KEYS.importApproval
          : WORKFLOW_KEYS.importDirect;

    const runsRepo = this.app.db.getRepository(COLLECTIONS.runs);
    const created = await runsRepo.create({
      values: {
        title: params.title,
        direction: params.direction,
        channel: params.channel,
        profileId: params.profileId ?? null,
        workflowKey,
        status: RUN_STATUS.queued,
        requireApproval: useApproval,
        approverIds: Array.isArray(params.approverIds) ? params.approverIds : [],
        selection: params.selection ?? {},
        transportConfig: params.transportConfig,
        importOptions: params.importOptions ?? {},
        createdById: params.createdById ?? null,
      },
    });
    const plain = toPlain(created);

    // Fallback inline execution when workflow plugin is not enabled in the environment
    if (!this.workflowPlugin) {
      if (params.direction === RUN_DIRECTIONS.export) {
        await this.executeExportStep({}, plain);
      } else {
        await this.executeValidateStep({}, plain);
        await this.executeImportStep({}, plain);
      }
      const updated = await runsRepo.findOne({ filterByTk: plain.id as EntityId });
      return toPlain(updated ?? created);
    }

    return plain;
  }

  private async resolveTransportFromConfigOrRun(
    config: {
      channel?: MigrationChannel;
      artifactPath?: string;
      local?: TransportConfig['local'];
      externalStorage?: TransportConfig['externalStorage'];
      git?: TransportConfig['git'];
    },
    runData: Record<string, unknown> | null,
  ): Promise<TransportConfig> {
    if (runData && isPlainRecord(runData.transportConfig) && typeof runData.transportConfig.channel === 'string') {
      return runData.transportConfig as unknown as TransportConfig;
    }
    const channel = (config.channel ||
      (runData?.channel as MigrationChannel | undefined) ||
      CHANNELS.local) as MigrationChannel;
    if (channel === CHANNELS.local) {
      return {
        channel,
        local: {
          ...(config.local || {}),
          filename: config.artifactPath || config.local?.filename,
        },
      };
    }
    if (channel === CHANNELS.externalStorage) {
      return {
        channel,
        externalStorage: {
          provider: config.externalStorage?.provider || 'directory',
          ...config.externalStorage,
          remotePath: config.artifactPath || config.externalStorage?.remotePath,
        },
      };
    }
    return {
      channel: CHANNELS.git,
      git: {
        repositoryId: config.git?.repositoryId ?? 0,
        ...config.git,
        targetPath: config.artifactPath || config.git?.targetPath,
      },
    };
  }

  async executeExportStep(
    config: MigrationExportInstructionConfig,
    runData: Record<string, unknown> | null,
    executionId?: EntityId,
  ): Promise<Record<string, unknown>> {
    const runId = runData?.id as EntityId | undefined;
    const runsRepo = this.safeRunsRepo();

    if (runId != null && runsRepo) {
      await runsRepo.update({
        filterByTk: runId,
        values: { status: RUN_STATUS.running, ...(executionId != null ? { executionId } : {}) },
      });
    }

    try {
      let selection: ExportSelection | undefined = config.selection;
      let transportCfg: TransportConfig | undefined;

      const profileId = config.profileId ?? (runData?.profileId as EntityId | undefined);
      if (profileId != null) {
        const profileRow = await this.app.db.getRepository(COLLECTIONS.profiles).findOne({ filterByTk: profileId });
        if (profileRow) {
          const pPlain = toPlain(profileRow);
          if (!selection && isPlainRecord(pPlain.selection)) {
            selection = pPlain.selection as ExportSelection;
          }
          if (isPlainRecord(pPlain.transportConfig) && typeof pPlain.transportConfig.channel === 'string') {
            transportCfg = pPlain.transportConfig as unknown as TransportConfig;
          }
        }
      }

      if (!selection && runData && isPlainRecord(runData.selection)) {
        selection = runData.selection as ExportSelection;
      }
      if (!transportCfg) {
        transportCfg = await this.resolveTransportFromConfigOrRun(config, runData);
      }

      const bundle = await this.bundleService.exportBundle(selection ?? {});
      const meta: TransportArtifactMeta = await this.transports.saveToTransport(bundle, transportCfg);

      const counts = {
        collections: bundle.collections?.length || 0,
        workflows: bundle.workflows?.length || 0,
        flowModels: bundle.flowModels?.length || 0,
        uiSchemas: bundle.uiSchemas?.length || 0,
        desktopRoutes: bundle.desktopRoutes?.length || 0,
      };

      if (runId != null && runsRepo) {
        await runsRepo.update({
          filterByTk: runId,
          values: {
            status: executionId != null ? RUN_STATUS.running : RUN_STATUS.completed,
            artifactMeta: meta,
            resultSummary: counts,
            errorMessage: null,
          },
        });
      }

      return {
        ok: true,
        channel: meta.channel,
        artifactPath: meta.path,
        filename: meta.filename ?? null,
        commitSha: meta.commitSha ?? null,
        branch: meta.branch ?? null,
        sha256: meta.sha256,
        sizeBytes: meta.sizeBytes,
        counts,
      };
    } catch (err) {
      const errorMessage = String((err as Error).message || err);
      if (runId != null && runsRepo) {
        await runsRepo.update({
          filterByTk: runId,
          values: {
            status: executionId != null ? RUN_STATUS.running : RUN_STATUS.failed,
            errorMessage,
          },
        });
      }
      throw err;
    }
  }

  async executeValidateStep(
    config: MigrationValidateInstructionConfig,
    runData: Record<string, unknown> | null,
    executionId?: EntityId,
  ): Promise<Record<string, unknown>> {
    const runId = runData?.id as EntityId | undefined;
    const runsRepo = this.safeRunsRepo();

    if (runId != null && runsRepo) {
      await runsRepo.update({
        filterByTk: runId,
        values: { status: RUN_STATUS.running, ...(executionId != null ? { executionId } : {}) },
      });
    }

    try {
      const transportCfg = await this.resolveTransportFromConfigOrRun(config, runData);
      const bundle = await this.transports.loadFromTransport(transportCfg);
      const validation = await this.bundleService.validateBundle(bundle);

      if (!validation.valid) {
        throw new Error(validation.errors.map((e) => e.message).join('; ') || 'Bundle validation failed');
      }
      if (config.failOnConflicts && validation.hasConflicts) {
        throw new Error(`Migration bundle has ${validation.conflicts.length} field conflict(s)`);
      }

      const requireApproval = Boolean(runData?.requireApproval);
      const rawApprovers =
        Array.isArray(runData?.approverIds) && runData.approverIds.length > 0
          ? (runData.approverIds as EntityId[])
          : [1];
      const approverIds = rawApprovers.map((id) => {
        const num = Number(id);
        return Number.isInteger(num) && String(num) === String(id).trim() ? num : id;
      });

      if (runId != null && runsRepo) {
        await runsRepo.update({
          filterByTk: runId,
          values: {
            status: requireApproval ? RUN_STATUS.waitingApproval : RUN_STATUS.running,
            validationSummary: validation,
          },
        });
      }

      return {
        ok: true,
        valid: validation.valid,
        hasConflicts: validation.hasConflicts,
        warningsCount: validation.warnings.length,
        conflictsCount: validation.conflicts.length,
        counts: validation.counts,
        validation,
        approverIds,
        taskTitle: `Approve migration: ${String(runData?.title || transportCfg.channel)}`,
      };
    } catch (err) {
      const errorMessage = String((err as Error).message || err);
      if (runId != null && runsRepo) {
        await runsRepo.update({
          filterByTk: runId,
          values: {
            status: executionId != null ? RUN_STATUS.running : RUN_STATUS.failed,
            errorMessage,
          },
        });
      }
      throw err;
    }
  }

  async executeImportStep(
    config: MigrationImportInstructionConfig,
    runData: Record<string, unknown> | null,
    executionId?: EntityId,
  ): Promise<Record<string, unknown>> {
    const runId = runData?.id as EntityId | undefined;
    const runsRepo = this.safeRunsRepo();

    if (runId != null && runsRepo) {
      await runsRepo.update({
        filterByTk: runId,
        values: { status: RUN_STATUS.running, ...(executionId != null ? { executionId } : {}) },
      });
    }

    try {
      const transportCfg = await this.resolveTransportFromConfigOrRun(config, runData);
      const bundle = await this.transports.loadFromTransport(transportCfg);

      const runImportOpts =
        runData && isPlainRecord(runData.importOptions) ? (runData.importOptions as ImportOptions) : {};
      const importOpts: ImportOptions = {
        preview: false,
        overwrite: config.overwrite ?? Boolean(runImportOpts.overwrite),
        preserveWorkflowEnabled: config.preserveWorkflowEnabled ?? Boolean(runImportOpts.preserveWorkflowEnabled),
      };

      const importResult = await this.bundleService.importBundle(bundle, importOpts);
      if (!importResult.success) {
        throw new Error(importResult.message || 'Migration import failed');
      }

      if (runId != null && runsRepo) {
        await runsRepo.update({
          filterByTk: runId,
          values: {
            status: executionId != null ? RUN_STATUS.running : RUN_STATUS.completed,
            resultSummary: importResult.summary,
            validationSummary: importResult.validation,
            errorMessage: null,
          },
        });
      }

      return {
        ok: true,
        summary: importResult.summary,
        message: importResult.message,
      };
    } catch (err) {
      const errorMessage = String((err as Error).message || err);
      if (runId != null && runsRepo) {
        await runsRepo.update({
          filterByTk: runId,
          values: {
            status: executionId != null ? RUN_STATUS.running : RUN_STATUS.failed,
            errorMessage,
          },
        });
      }
      throw err;
    }
  }

  private safeRunsRepo() {
    try {
      return this.app.db.getRepository(COLLECTIONS.runs);
    } catch {
      return null;
    }
  }

  async reconcile(): Promise<void> {
    if (this.stopping || !this.workflowPlugin) {
      return;
    }
    const wfWithServing = this.workflowPlugin as WorkflowPlugin & { serving?: () => boolean };
    if (typeof wfWithServing.serving === 'function' && !wfWithServing.serving()) {
      return;
    }

    await this.runWithLock('migration-manager:reconcile', async () => {
      const runsRepo = this.safeRunsRepo();
      if (!runsRepo) return;

      const cutoff = new Date(Date.now() - DISPATCH_GRACE_MS);
      const staleQueued = await runsRepo.find({
        filter: {
          status: RUN_STATUS.queued,
          executionId: null,
          createdAt: { $lt: cutoff },
        },
        limit: 20,
      });

      const wfRepo = this.app.db.getRepository('workflows');
      for (const row of staleQueued || []) {
        const plain = toPlain(row);
        const wfKey = String(plain.workflowKey || '');
        if (!wfKey) continue;
        const flow = (await wfRepo.findOne({
          filter: { key: wfKey, current: true, enabled: true },
        })) as WorkflowModel | null;
        if (!flow) continue;
        const wfExec = this.workflowPlugin as WorkflowPlugin & {
          execute?: (
            wf: WorkflowModel,
            ctx: Record<string, unknown>,
            opts: Record<string, unknown>,
          ) => Promise<unknown>;
        };
        if (typeof wfExec.execute === 'function') {
          await wfExec.execute(
            flow,
            { data: plain.id },
            { force: true, eventKey: `migration-run:${String(plain.id)}` },
          );
        }
      }
    });
  }
}

interface ModelWithGet {
  get(key: string): unknown;
}
