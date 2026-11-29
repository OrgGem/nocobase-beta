// SPDX-License-Identifier: Apache-2.0

import crypto from 'node:crypto';
import type { Model } from '@nocobase/database';
import WorkflowPlugin, {
  EXECUTION_STATUS,
  Instruction,
  JOB_STATUS,
  type FlowNodeModel,
  type JobModel,
  type Processor,
} from '@nocobase/plugin-workflow';
import { COLLECTIONS, PLUGIN_NAME, TRANSFER_OPERATIONS } from '../../shared/constants';
import { isConnectionStringOverride, normalizeRemoteSubPath } from '../../shared/fs-guard';
import type {
  RcloneTransferJobState,
  RcloneTransferNodeConfig,
  RcloneTransferOperation,
  RcloneWorkflowJobMeta,
} from '../../shared/types';
import type PluginRcloneManagerServer from '../plugin';
import { RcloneRcError } from '../services/rclone-rc-client';
import { traceWorkflowContinuation, type FlowNodeLike } from './continuation-tracker';

function isValidOperation(op: string): op is RcloneTransferOperation {
  return (TRANSFER_OPERATIONS as readonly string[]).includes(op);
}

function joinFsWithSubPath(fs: string, subPath: string): string {
  const cleanFs = fs.trim();
  const cleanSub = normalizeRemoteSubPath(subPath);
  if (!cleanSub) {
    return cleanFs;
  }
  if (cleanFs.endsWith(':') || cleanFs.endsWith('/') || cleanFs.endsWith('\\')) {
    return `${cleanFs}${cleanSub}`;
  }
  return `${cleanFs}/${cleanSub}`;
}

function parseRuleLines(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) {
    return [];
  }
  return raw
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export class RcloneTransferInstruction extends Instruction {
  constructor(public workflow: WorkflowPlugin) {
    super(workflow);
  }

  private get rclonePlugin(): PluginRcloneManagerServer {
    const plugin = this.workflow.app.pm.get(PLUGIN_NAME) ?? this.workflow.app.pm.get('rclone-manager');
    if (!plugin) {
      throw new Error('plugin-rclone-manager is not loaded');
    }
    return plugin as PluginRcloneManagerServer;
  }

  async run(node: FlowNodeModel, prevJob: JobModel, processor: Processor) {
    const rawConfig = (node.config ?? {}) as RcloneTransferNodeConfig;
    const failOnError = rawConfig.failOnError !== false;

    if (typeof processor.isInstructionSync === 'function' && processor.isInstructionSync(node)) {
      return {
        status: failOnError ? JOB_STATUS.FAILED : JOB_STATUS.RESOLVED,
        result: {
          success: false,
          error: 'Rclone transfer cannot run inside a synchronous workflow or open transaction scope',
        },
      };
    }

    const parsedTaskId = rawConfig.taskId ? processor.getParsedValue(rawConfig.taskId, node.id) : undefined;
    const taskRepo = this.workflow.app.db.getRepository(COLLECTIONS.tasks);
    let taskModel: Model | null = null;

    if (parsedTaskId !== undefined && parsedTaskId !== null && String(parsedTaskId).trim() !== '') {
      taskModel = await taskRepo.findOne({ filterByTk: Number(parsedTaskId) });
      if (!taskModel) {
        return {
          status: failOnError ? JOB_STATUS.FAILED : JOB_STATUS.RESOLVED,
          result: { success: false, error: `Transfer task #${String(parsedTaskId)} was not found` },
        };
      }
      const existingStatus = String(taskModel.get('status') ?? '');
      if (existingStatus !== 'queued') {
        const errText =
          existingStatus === 'running' || existingStatus === 'starting'
            ? `Transfer task #${String(parsedTaskId)} is already ${existingStatus}`
            : String(taskModel.get('errorText') || `Transfer task #${String(parsedTaskId)} was ${existingStatus}`);
        return {
          status: existingStatus === 'completed' || !failOnError ? JOB_STATUS.RESOLVED : JOB_STATUS.FAILED,
          result: {
            taskId: Number(taskModel.get('id')),
            success: existingStatus === 'completed',
            error: existingStatus === 'completed' ? '' : errText,
          },
        };
      }
    }

    let ownsStartingAttempt = false;
    let runGroup = '';
    let dispatchedToDaemon = false;
    let savedJob: JobModel | null = null;
    let persistedViaExit = false;
    let resolvedClient: {
      stopJobGroup?: (group: string) => Promise<void>;
      findJobByGroup?: (group: string) => Promise<unknown>;
      getStatsGroups?: () => Promise<string[] | null>;
    } | null = null;

    try {
      const connectionId = taskModel
        ? Number(taskModel.get('connectionId'))
        : Number(processor.getParsedValue(rawConfig.connectionId, node.id));
      const rawOperation = String(
        taskModel ? taskModel.get('operation') : processor.getParsedValue(rawConfig.operation ?? 'sync/copy', node.id),
      ).trim();

      if (!isValidOperation(rawOperation)) {
        throw new Error(`Unsupported Rclone transfer operation: ${rawOperation}`);
      }

      const srcFs = String(
        taskModel ? taskModel.get('srcFs') : processor.getParsedValue(rawConfig.srcFs ?? '', node.id),
      ).trim();
      const srcRemote = normalizeRemoteSubPath(
        String(
          taskModel
            ? taskModel.get('srcRemote') ?? ''
            : processor.getParsedValue(rawConfig.srcRemote ?? '', node.id) ?? '',
        ),
      );
      const dstFs = String(
        taskModel ? taskModel.get('dstFs') : processor.getParsedValue(rawConfig.dstFs ?? '', node.id),
      ).trim();
      const dstRemote = normalizeRemoteSubPath(
        String(
          taskModel
            ? taskModel.get('dstRemote') ?? ''
            : processor.getParsedValue(rawConfig.dstRemote ?? '', node.id) ?? '',
        ),
      );

      if (!srcFs || !dstFs) {
        throw new Error('Both source (srcFs) and destination (dstFs) are required');
      }

      const { client } = await this.rclonePlugin.connectionManager.getClient(connectionId, true);
      resolvedClient = client;

      // Privilege escalation guard: local disk paths and ad-hoc connection overrides require explicit authorization.
      const authorized = taskModel ? Boolean(taskModel.get('localAuthorized')) : Boolean(rawConfig.allowLocalPaths);
      let touchesLocal = false;
      if (!authorized) {
        if (isConnectionStringOverride(srcFs) || isConnectionStringOverride(dstFs)) {
          throw new Error(
            'On-the-fly Rclone connection strings and parameter overrides are blocked unless explicitly authorized',
          );
        }
        touchesLocal = (await client.isFsLocal(srcFs)) || (await client.isFsLocal(dstFs));
        if (touchesLocal) {
          throw new Error('Local filesystem paths are blocked unless authorized by high-privilege local-fs permission');
        }
      } else {
        touchesLocal =
          isConnectionStringOverride(srcFs) ||
          isConnectionStringOverride(dstFs) ||
          (await client.isFsLocal(srcFs)) ||
          (await client.isFsLocal(dstFs));
      }

      const dryRun = taskModel ? Boolean(taskModel.get('dryRun')) : Boolean(rawConfig.dryRun);
      const createEmptySrcDirs = taskModel
        ? Boolean(taskModel.get('createEmptySrcDirs'))
        : Boolean(rawConfig.createEmptySrcDirs);
      const deleteEmptySrcDirs = taskModel
        ? Boolean(taskModel.get('deleteEmptySrcDirs'))
        : Boolean(rawConfig.deleteEmptySrcDirs);

      let filterPayload = (taskModel?.get('filterRules') as Record<string, unknown> | null) ?? null;
      if (!filterPayload) {
        const includeRules = parseRuleLines(
          rawConfig.filterInclude ? processor.getParsedValue(rawConfig.filterInclude, node.id) : '',
        );
        const excludeRules = parseRuleLines(
          rawConfig.filterExclude ? processor.getParsedValue(rawConfig.filterExclude, node.id) : '',
        );
        if (includeRules.length > 0 || excludeRules.length > 0) {
          filterPayload = {
            ...(includeRules.length > 0 ? { IncludeRule: includeRules } : {}),
            ...(excludeRules.length > 0 ? { ExcludeRule: excludeRules } : {}),
          };
        }
      }

      const rcBody: Record<string, unknown> = {};
      if (rawOperation === 'operations/copyfile' || rawOperation === 'operations/movefile') {
        if (!srcRemote || !dstRemote) {
          throw new Error(`${rawOperation} requires both srcRemote and dstRemote file paths`);
        }
        if (!srcRemote.includes('/') && (await client.isUnrootedBucketFs(srcFs))) {
          throw new Error(`Source "${srcFs}" is bucket-based storage and requires "<bucket>/<file>" in srcRemote`);
        }
        if (!dstRemote.includes('/') && (await client.isUnrootedBucketFs(dstFs))) {
          throw new Error(
            `Destination "${dstFs}" is bucket-based storage and cannot store files at root; specify "<bucket>/<file>" in dstRemote`,
          );
        }
        rcBody.srcFs = srcFs;
        rcBody.srcRemote = srcRemote;
        rcBody.dstFs = dstFs;
        rcBody.dstRemote = dstRemote;
      } else if (rawOperation === 'sync/bisync') {
        rcBody.path1 = joinFsWithSubPath(srcFs, srcRemote);
        rcBody.path2 = joinFsWithSubPath(dstFs, dstRemote);
        if (dryRun) rcBody.dryRun = true;
      } else {
        rcBody.srcFs = joinFsWithSubPath(srcFs, srcRemote);
        rcBody.dstFs = joinFsWithSubPath(dstFs, dstRemote);
        if (createEmptySrcDirs) rcBody.createEmptySrcDirs = true;
        if (rawOperation === 'sync/move' && deleteEmptySrcDirs) rcBody.deleteEmptySrcDirs = true;
      }

      if (dryRun) {
        rcBody._config = {
          ...((taskModel?.get('extraConfig') as Record<string, unknown> | null) ?? {}),
          DryRun: true,
        };
      } else if (taskModel?.get('extraConfig')) {
        rcBody._config = taskModel.get('extraConfig');
      }

      if (filterPayload && Object.keys(filterPayload).length > 0) {
        rcBody._filter = filterPayload;
      }

      const claimStartedAt = new Date();
      const taskCollection = this.workflow.app.db.getCollection?.(COLLECTIONS.tasks);
      const taskModelUpdate = (taskCollection?.model as { update?: typeof Model.update } | undefined)?.update;

      // Claim the task row BEFORE calling processor.saveJob so losing a concurrent claim race never allocates a pending job.
      const baseWorkflowJobMeta: RcloneWorkflowJobMeta = {
        workflowJobId: '',
        workflowId: processor.execution.workflowId,
        executionId: processor.execution.id,
        nodeId: node.id,
        nodeKey: node.key,
        upstreamId: prevJob?.id ?? null,
        failOnError,
        connectionId,
        operation: rawOperation,
        srcFs,
        srcRemote,
        dstFs,
        dstRemote,
      };

      let activeTask: Model;
      if (!taskModel) {
        runGroup = `nb-wf-${String(processor.execution.id)}-${String(node.id)}-${crypto.randomUUID()}`;
        activeTask = (await taskRepo.create({
          values: {
            title: `${rawOperation}: ${joinFsWithSubPath(srcFs, srcRemote)} -> ${joinFsWithSubPath(dstFs, dstRemote)}`,
            connectionId,
            operation: rawOperation,
            srcFs,
            srcRemote,
            dstFs,
            dstRemote,
            createEmptySrcDirs,
            deleteEmptySrcDirs,
            dryRun,
            filterRules: filterPayload,
            triggerSource: 'workflow',
            localAuthorized: touchesLocal,
            status: 'starting',
            rcloneGroup: runGroup,
            workflowId: processor.execution.workflowId,
            executionId: processor.execution.id,
            workflowJobId: null,
            workflowJobMeta: baseWorkflowJobMeta,
            resumePending: false,
            resumeToken: null,
            resumeConsumedToken: null,
            startedAt: claimStartedAt,
          },
        })) as Model;
        taskModel = activeTask;
        ownsStartingAttempt = true;
      } else {
        activeTask = taskModel;
        const taskId = Number(activeTask.get('id'));
        runGroup = `nb-task-${taskId}-${crypto.randomUUID()}`;
        const claimPatch = {
          status: 'starting',
          rcloneGroup: runGroup,
          workflowId: processor.execution.workflowId,
          executionId: processor.execution.id,
          workflowJobId: null,
          workflowJobMeta: baseWorkflowJobMeta,
          resumePending: false,
          resumeToken: null,
          resumeConsumedToken: null,
          startedAt: claimStartedAt,
          errorText: null,
        };
        if (typeof taskModelUpdate === 'function' && Number.isFinite(taskId) && taskId > 0) {
          const [claimedCount] = await taskModelUpdate.call(taskCollection.model, claimPatch, {
            where: { id: taskId, status: 'queued' },
          });
          if (claimedCount === 0) {
            const latestTask = await taskRepo.findOne({ filterByTk: taskId }).catch(() => null);
            const latestStatus = String(latestTask?.get('status') ?? 'running');
            const errText =
              latestStatus === 'running' || latestStatus === 'starting'
                ? `Transfer task #${taskId} is already ${latestStatus}`
                : String(latestTask?.get('errorText') || `Transfer task #${taskId} was ${latestStatus}`);
            return {
              status: latestStatus === 'completed' || !failOnError ? JOB_STATUS.RESOLVED : JOB_STATUS.FAILED,
              result: {
                taskId,
                success: latestStatus === 'completed',
                error: latestStatus === 'completed' ? '' : errText,
              },
            };
          }
          ownsStartingAttempt = true;
          if (typeof (activeTask as { set?: (vals: Record<string, unknown>) => void }).set === 'function') {
            activeTask.set(claimPatch);
          }
        } else {
          await activeTask.update(claimPatch);
          ownsStartingAttempt = true;
        }
      }

      const taskId = Number(activeTask.get('id'));
      const initialJobState: RcloneTransferJobState = {
        taskId,
        connectionId,
        rcloneJobId: 0,
        rcloneGroup: runGroup,
        operation: rawOperation,
        srcFs,
        srcRemote,
        dstFs,
        dstRemote,
        failOnError,
      };

      savedJob = processor.saveJob({
        status: JOB_STATUS.PENDING,
        result: initialJobState,
        nodeId: node.id,
        nodeKey: node.key,
        upstreamId: prevJob?.id ?? null,
      });

      const wfJobId = String(savedJob.id);
      const workflowJobMeta: RcloneWorkflowJobMeta = {
        ...baseWorkflowJobMeta,
        workflowJobId: wfJobId,
      };

      // Link the allocated workflowJobId onto the claimed task row BEFORE persisting jobs and calling RC, so
      // recovery and job rows always share the exact same ID.
      const preDispatchPatch = {
        workflowJobId: wfJobId,
        workflowJobMeta,
      };
      if (typeof taskModelUpdate === 'function' && Number.isFinite(taskId) && taskId > 0) {
        const [preUpdatedCount] = await taskModelUpdate.call(taskCollection.model, preDispatchPatch, {
          where: { id: taskId, status: 'starting', rcloneGroup: runGroup },
        });
        if (preUpdatedCount === 0) {
          const latestTask = await taskRepo.findOne({ filterByTk: taskId }).catch(() => null);
          const latestStatus = String(latestTask?.get('status') ?? 'stopped');
          const errText = String(latestTask?.get('errorText') || `Transfer task #${taskId} was ${latestStatus}`);
          savedJob.set({
            status: latestStatus === 'completed' || !failOnError ? JOB_STATUS.RESOLVED : JOB_STATUS.FAILED,
            result: {
              ...initialJobState,
              success: latestStatus === 'completed',
              error: latestStatus === 'completed' ? '' : errText,
            },
          });
          return savedJob;
        }
        if (typeof (activeTask as { set?: (vals: Record<string, unknown>) => void }).set === 'function') {
          activeTask.set(preDispatchPatch);
        }
      } else {
        await activeTask.update(preDispatchPatch);
      }

      // Flush prevJob and savedJob to the jobs table through the public Processor contract before sending RC work.
      if (typeof processor.exit === 'function') {
        await processor.exit();
        persistedViaExit = true;
      }

      dispatchedToDaemon = true;
      const { jobid, executeId } = await client.postAsync(`/${rawOperation}`, rcBody, { group: runGroup });

      const jobState: RcloneTransferJobState = {
        ...initialJobState,
        rcloneJobId: jobid,
        ...(executeId ? { rcloneExecuteId: executeId } : {}),
      };
      if (persistedViaExit) {
        // Update the persisted PENDING job row conditionally in DB without dirtying savedJob in memory so a subsequent
        // Processor.end() -> Processor.exit() cannot overwrite a fast concurrent reconciler update.
        const jobCollection = this.workflow.app.db.getCollection?.('jobs');
        const jobModelUpdate = (jobCollection?.model as { update?: typeof Model.update } | undefined)?.update;
        if (typeof jobModelUpdate === 'function') {
          await jobModelUpdate
            .call(jobCollection.model, { result: jobState }, { where: { id: savedJob.id, status: JOB_STATUS.PENDING } })
            .catch(() => {});
        }
      } else {
        savedJob.set({ result: jobState });
      }

      const taskPatch = {
        status: 'running',
        rcloneJobId: jobid,
        rcloneExecuteId: executeId ?? null,
        rcloneGroup: runGroup,
        workflowId: processor.execution.workflowId,
        executionId: processor.execution.id,
        workflowJobId: wfJobId,
        workflowJobMeta,
        startedAt: claimStartedAt,
        errorText: null,
      };
      if (typeof taskModelUpdate === 'function' && Number.isFinite(taskId) && taskId > 0) {
        // Include 'running' alongside 'starting' for the same rcloneGroup so a slow postAsync (>5s) that a peer
        // reconciler already promoted to 'running' attaches its job details cleanly instead of stopping the job.
        const [updatedCount] = await taskModelUpdate.call(taskCollection.model, taskPatch, {
          where: { id: taskId, status: ['starting', 'running'], rcloneGroup: runGroup },
        });
        if (updatedCount === 0) {
          const latestTask = await taskRepo.findOne({ filterByTk: taskId }).catch(() => null);
          const latestStatus = String(latestTask?.get('status') ?? 'stopped');
          const latestGroup = String(latestTask?.get('rcloneGroup') ?? '');

          if (latestGroup === runGroup && latestStatus !== 'stopped') {
            if (!String(latestTask?.get('workflowJobId') ?? '').trim()) {
              await taskModelUpdate
                .call(
                  taskCollection.model,
                  {
                    rcloneJobId: jobid,
                    rcloneExecuteId: executeId ?? null,
                    workflowJobId: wfJobId,
                    workflowJobMeta,
                    resumePending: true,
                  },
                  { where: { id: taskId, rcloneGroup: runGroup } },
                )
                .catch(() => {});
            }
            this.rclonePlugin.reconciler.kick(50);
            return savedJob;
          }

          if (latestGroup === runGroup) {
            await client.stopJob(jobid, { executeId, group: runGroup }).catch(() => {});
          }
          const errText = String(latestTask?.get('errorText') || `Transfer task #${taskId} was ${latestStatus}`);
          savedJob.set({
            status: latestStatus === 'completed' || !failOnError ? JOB_STATUS.RESOLVED : JOB_STATUS.FAILED,
            result: {
              ...jobState,
              success: latestStatus === 'completed',
              error: latestStatus === 'completed' ? '' : errText,
            },
          });
          return savedJob;
        }
        if (typeof (activeTask as { set?: (vals: Record<string, unknown>) => void }).set === 'function') {
          activeTask.set(taskPatch);
        }
      } else {
        await activeTask.update(taskPatch);
      }

      this.rclonePlugin.reconciler.kick(400);
      return savedJob;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (ownsStartingAttempt && dispatchedToDaemon && runGroup && savedJob) {
        // Once the RC request has been sent, a network drop/timeout/5xx does NOT prove the daemon rejected it:
        // the transfer may already be running under runGroup. Only fail immediately if a 4xx error is paired
        // with positive verification from the reachable daemon that runGroup is absent; otherwise keep 'starting'
        // so RcloneJobReconciler tracks runGroup to its true outcome.
        const isClient4xx = error instanceof RcloneRcError && error.status >= 400 && error.status < 500;
        let verifiedAbsentOnDaemon = false;
        if (
          isClient4xx &&
          resolvedClient &&
          typeof resolvedClient.findJobByGroup === 'function' &&
          typeof resolvedClient.getStatsGroups === 'function'
        ) {
          try {
            const matched = await resolvedClient.findJobByGroup(runGroup);
            if (!matched) {
              const groups = await resolvedClient.getStatsGroups();
              verifiedAbsentOnDaemon = groups === null || !groups.includes(runGroup);
            }
          } catch {
            verifiedAbsentOnDaemon = false;
          }
        }

        if (!verifiedAbsentOnDaemon) {
          this.rclonePlugin.reconciler.kick(500);
          return savedJob;
        }
      }

      if (taskModel) {
        const failedTaskId = Number(taskModel.get('id'));
        const failedPatch = {
          status: 'failed',
          errorText: message,
          resumePending: false,
          completedAt: new Date(),
        };
        const taskCollection = this.workflow.app.db.getCollection?.(COLLECTIONS.tasks);
        const taskModelUpdate = (taskCollection?.model as { update?: typeof Model.update } | undefined)?.update;
        if (typeof taskModelUpdate === 'function' && Number.isFinite(failedTaskId) && failedTaskId > 0) {
          const whereClause: Record<string, unknown> = ownsStartingAttempt
            ? { id: failedTaskId, status: 'starting', rcloneGroup: runGroup }
            : { id: failedTaskId, status: 'queued' };
          const [updatedFailedCount] = await taskModelUpdate.call(taskCollection.model, failedPatch, {
            where: whereClause,
          });
          if (
            updatedFailedCount > 0 &&
            typeof (taskModel as { set?: (vals: Record<string, unknown>) => void }).set === 'function'
          ) {
            taskModel.set(failedPatch);
          }
        } else if (ownsStartingAttempt || String(taskModel.get('status') ?? '') === 'queued') {
          await taskModel.update(failedPatch);
        }
      }

      if (savedJob) {
        const prevResult = (savedJob.result && typeof savedJob.result === 'object' ? savedJob.result : {}) as Record<
          string,
          unknown
        >;
        savedJob.set({
          status: failOnError ? JOB_STATUS.FAILED : JOB_STATUS.RESOLVED,
          result: {
            ...prevResult,
            taskId: taskModel ? Number(taskModel.get('id')) : 0,
            success: false,
            error: message,
          },
        });
        return savedJob;
      }

      return {
        status: failOnError ? JOB_STATUS.FAILED : JOB_STATUS.RESOLVED,
        result: {
          taskId: taskModel ? Number(taskModel.get('id')) : 0,
          success: false,
          error: message,
        },
      };
    }
  }

  async resume(node: FlowNodeModel, job: JobModel, processor: Processor) {
    if (processor?.execution?.status != null && processor.execution.status !== EXECUTION_STATUS.STARTED) {
      return undefined as unknown as JobModel;
    }

    const jobResult = (
      job?.result && typeof job.result === 'object' ? job.result : {}
    ) as Partial<RcloneTransferJobState>;
    const taskId = Number(jobResult.taskId);
    const effectiveJobToken = String(jobResult.resumeToken || `wfjob:${String(job?.id ?? '')}`).trim();
    const jobMeta = (job?.meta && typeof job.meta === 'object' ? job.meta : {}) as Record<string, unknown>;

    const db = this.workflow?.app?.db;
    const clearTaskPendingFlag = async () => {
      if (db && Number.isFinite(taskId) && taskId > 0 && db.getCollection?.(COLLECTIONS.tasks)) {
        const taskCollection = db.getCollection(COLLECTIONS.tasks);
        const taskModelUpdate = (taskCollection?.model as { update?: typeof Model.update } | undefined)?.update;
        if (typeof taskModelUpdate === 'function') {
          await taskModelUpdate
            .call(
              taskCollection.model,
              { resumePending: false, ...(effectiveJobToken ? { resumeConsumedToken: effectiveJobToken } : {}) },
              { where: { id: taskId } },
            )
            .catch(() => {});
        }
      }
    };

    const executionId = processor?.execution?.id ?? (job as unknown as { executionId?: number | string })?.executionId;
    let execJobs: JobModel[] | null = null;

    if (db?.getCollection?.('jobs') && executionId != null) {
      const jobsRepo = db.getRepository?.('jobs') as
        | { find?: (opts: { filter: Record<string, unknown> }) => Promise<JobModel[]> }
        | undefined;
      if (typeof jobsRepo?.find === 'function') {
        execJobs = await jobsRepo.find({ filter: { executionId } }).catch(() => null);
      }
    }
    if (!execJobs && Array.isArray(processor?.execution?.jobs)) {
      execJobs = processor.execution.jobs as JobModel[];
    }

    if (!execJobs && db?.getCollection?.('jobs') && executionId != null && job?.id != null) {
      const jobsRepo = db.getRepository?.('jobs') as
        | { count?: (opts: { filter: Record<string, unknown> }) => Promise<number> }
        | undefined;
      if (typeof jobsRepo?.count === 'function') {
        const byUpstream = await jobsRepo.count({ filter: { executionId, upstreamId: job.id } }).catch(() => 0);
        if (byUpstream > 0) {
          await clearTaskPendingFlag();
          return undefined as unknown as JobModel;
        }
      }
    }

    const explicitNodes =
      Array.isArray(processor?.nodes) && processor.nodes.length > 0
        ? (processor.nodes as unknown as FlowNodeLike[])
        : processor?.nodesMap && processor.nodesMap.size > 0
          ? ([...processor.nodesMap.values()] as unknown as FlowNodeLike[])
          : null;
    const consumedMatches = Boolean(
      effectiveJobToken && String(jobMeta.consumedResumeToken ?? '') === effectiveJobToken,
    );

    if (execJobs && job) {
      const trace = traceWorkflowContinuation(node, job, execJobs, explicitNodes, consumedMatches);
      if (trace.kind === 'parked') {
        await clearTaskPendingFlag();
        return undefined as unknown as JobModel;
      }
      if (trace.kind === 'needs_exit') {
        if (processor?.execution?.status === EXECUTION_STATUS.STARTED && typeof processor.exit === 'function') {
          await processor.exit(trace.status);
        }
        await clearTaskPendingFlag();
        return undefined as unknown as JobModel;
      }
      if (String(trace.tailJob.id) !== String(job.id)) {
        const resolvedTailNode =
          (trace.tailNode ? processor?.nodesMap?.get(trace.tailNode.id) : undefined) ??
          (trace.tailNode as FlowNodeModel | undefined) ??
          node;
        if (resolvedTailNode?.type === 'end' && typeof processor?.exit === 'function') {
          await processor.exit(trace.tailJob.status);
        } else if (
          trace.tailJob.status === JOB_STATUS.RESOLVED &&
          resolvedTailNode?.downstream &&
          typeof processor?.run === 'function'
        ) {
          await processor.run(resolvedTailNode.downstream, trace.tailJob);
        } else if (typeof processor?.end === 'function') {
          await processor.end(resolvedTailNode, trace.tailJob);
        }
        await clearTaskPendingFlag();
        return undefined as unknown as JobModel;
      }
    } else if (consumedMatches) {
      const downstreamNodeId =
        node?.downstream?.id ??
        (node as unknown as { downstreamId?: number | string | null } | undefined)?.downstreamId ??
        null;
      const expectsDownstreamRun = job?.status === JOB_STATUS.RESOLVED && downstreamNodeId != null;
      if (!expectsDownstreamRun) {
        if (processor?.execution?.status === EXECUTION_STATUS.STARTED) {
          const parentNode =
            typeof processor?.findBranchParentNode === 'function' ? processor.findBranchParentNode(node) : null;
          if (!parentNode && typeof processor.exit === 'function') {
            await processor.exit(job.status);
          } else if (parentNode && typeof processor.end === 'function') {
            await processor.end(node, job);
          }
        }
        await clearTaskPendingFlag();
        return undefined as unknown as JobModel;
      }
    }

    await clearTaskPendingFlag();
    if (typeof job?.set === 'function') {
      job.set({ meta: { ...jobMeta, consumedResumeToken: effectiveJobToken, orphanResumePending: false } });
    }
    return job;
  }
}

export default RcloneTransferInstruction;
