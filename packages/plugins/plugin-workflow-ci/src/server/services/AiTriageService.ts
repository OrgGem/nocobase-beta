/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import type Application from '@nocobase/server';
import {
  AGENT_LOOP_PATTERNS_COLLECTION,
  AGENT_LOOP_RUNS_COLLECTION,
  TEST_CASE_RESULTS_COLLECTION,
} from '../../shared/constants';
import type { CiGateRunRecord, CiPipelineRecord, CiTriageSummary } from '../../shared/types';

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function extractSuspectedFilesFromTraces(traces: string[]): string[] {
  const files = new Set<string>();
  const pathRegex = /(?:^|[\s(])((?:packages|src|apps|tests?)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)(?::\d+)?/gm;
  for (const trace of traces) {
    let match = pathRegex.exec(trace);
    while (match) {
      if (match[1] && !match[1].includes('node_modules')) {
        files.add(match[1]);
      }
      if (files.size >= 8) break;
      match = pathRegex.exec(trace);
    }
  }
  return [...files];
}

const INFRA_FLAKY_REGEX =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket hang up|Timeout \d+ms exceeded|Target page, context or browser has been closed|HTTP 50[234]|Container exited with non-zero/i;

export class AiTriageService {
  constructor(private readonly app: Application) {}

  private hasCollection(name: string): boolean {
    try {
      return Boolean(this.app.db.getCollection(name));
    } catch {
      return false;
    }
  }

  async analyzeFailedRun(params: {
    pipeline: CiPipelineRecord;
    gateRun: CiGateRunRecord;
    testRun: Record<string, unknown>;
  }): Promise<CiTriageSummary | null> {
    const verdict = String(params.testRun.verdict || '');
    if (verdict !== 'failed' && verdict !== 'diff_mismatch' && verdict !== 'error') {
      return null;
    }

    const testRunId = Number(params.testRun.id || params.gateRun.testRunId || 0);
    const tmPlugin = (this.app.pm.get('plugin-test-manager') || this.app.pm.get('test-manager')) as
      | {
          workflowService?: {
            listCaseResultsForRun?: (
              runId: number,
              extraFilter?: Record<string, unknown>,
            ) => Promise<Array<Record<string, unknown>>>;
          };
        }
      | undefined;

    let problems: Array<Record<string, unknown>> = [];
    if (testRunId > 0 && typeof tmPlugin?.workflowService?.listCaseResultsForRun === 'function') {
      const allMatched = await tmPlugin.workflowService.listCaseResultsForRun(testRunId, {
        status: { $in: ['failed', 'diff_mismatch'] },
      });
      problems = allMatched.slice(0, 30);
    } else if (testRunId > 0 && this.hasCollection(TEST_CASE_RESULTS_COLLECTION)) {
      const problemModels = (await this.app.db.getRepository(TEST_CASE_RESULTS_COLLECTION).find({
        filter: {
          runId: testRunId,
          status: { $in: ['failed', 'diff_mismatch'] },
        },
        limit: 30,
      })) as Model[];
      problems = problemModels.map((m) => m.toJSON() as Record<string, unknown>);
    }
    const failedItems = problems.filter((p) => p.status === 'failed');
    const diffItems = problems.filter((p) => p.status === 'diff_mismatch');

    const errorTexts = problems
      .flatMap((p) => [String(p.errorMessage || ''), String(p.stackTrace || '')])
      .filter((s) => s.trim().length > 0);
    if (typeof params.testRun.errorMessage === 'string' && params.testRun.errorMessage.trim()) {
      errorTexts.push(params.testRun.errorMessage.trim());
    }

    const suspectedFiles = extractSuspectedFilesFromTraces(errorTexts);

    let classification: CiTriageSummary['classification'] = 'unknown';
    let confidence = 0.72;
    let rootCause = 'Test run reported failures.';
    let suggestedAction = 'Inspect failed test case stack traces and recent commit changes.';

    if (failedItems.length === 0 && diffItems.length > 0 && verdict === 'diff_mismatch') {
      classification = 'baseline_change';
      confidence = 0.9;
      const sampleCase = String(diffItems[0]?.caseCode || 'case');
      const diffReport = isPlainRecord(diffItems[0]?.diffReport) ? diffItems[0].diffReport : {};
      const layers = Array.isArray(diffReport.checkedLayers) ? diffReport.checkedLayers.join(', ') : 'output/database';
      rootCause = `${diffItems.length} case(s) (including "${sampleCase}") completed without runtime errors, but actual ${layers} state diverged from the stored dataset baseline.`;
      suggestedAction =
        'Review the Expected vs Actual Diff in Test Manager; approve the new baseline if this API/DB change is intentional, or revert the unintended payload/schema mutation.';
    } else if (errorTexts.some((txt) => INFRA_FLAKY_REGEX.test(txt))) {
      classification = 'flaky_or_infra';
      confidence = 0.84;
      const firstErr = (errorTexts[0] || 'Transient network/browser timeout').split('\n')[0].slice(0, 180);
      rootCause = `Detected infrastructure or transient connectivity/timeout signature: "${firstErr}".`;
      suggestedAction =
        'Verify preview/target service health and network reachability, then trigger Re-run Failed Cases (or enable Flaky Auto-Retry on the tenant).';
    } else if (failedItems.length > 0) {
      classification = 'code_regression';
      confidence = suspectedFiles.length > 0 ? 0.88 : 0.78;
      const firstCase = String(failedItems[0]?.caseCode || 'test case');
      const firstMsg = String(failedItems[0]?.errorMessage || 'Assertion failed')
        .split('\n')[0]
        .slice(0, 180);
      rootCause = `${failedItems.length} assertion/execution failure(s) led by "${firstCase}": ${firstMsg}`;
      suggestedAction =
        suspectedFiles.length > 0
          ? `Inspect commit ${params.gateRun.commitSha.slice(0, 8)} changes around ${suspectedFiles
              .slice(0, 3)
              .join(', ')} and fix the failing assertion/handler.`
          : `Inspect commit ${params.gateRun.commitSha.slice(0, 8)} diff and stack traces for "${firstCase}".`;
    } else if (verdict === 'error') {
      classification = 'flaky_or_infra';
      confidence = 0.8;
      rootCause = String(params.testRun.errorMessage || 'Runner workflow or container terminated abnormally.');
      suggestedAction = 'Check CI runner container logs, image availability, and callback token configuration.';
    }

    const dispatchOutcome = await this.enqueueAgentOrchestratorTriage({
      pipeline: params.pipeline,
      gateRun: params.gateRun,
      testRunId,
      classification,
      rootCause,
      suspectedFiles,
    });

    return {
      classification,
      confidence,
      rootCause,
      suggestedAction,
      ...(suspectedFiles.length > 0 ? { suspectedFiles } : {}),
      agentDispatched: dispatchOutcome.agentDispatched,
      ...(dispatchOutcome.agentLoopRunId ? { agentLoopRunId: dispatchOutcome.agentLoopRunId } : {}),
      ...(dispatchOutcome.triageError ? { triageError: dispatchOutcome.triageError } : {}),
      analyzedAt: new Date().toISOString(),
    };
  }

  private async enqueueAgentOrchestratorTriage(params: {
    pipeline: CiPipelineRecord;
    gateRun: CiGateRunRecord;
    testRunId: number;
    classification: string;
    rootCause: string;
    suspectedFiles: string[];
  }): Promise<{ agentDispatched: boolean; agentLoopRunId?: number | null; triageError?: string | null }> {
    const patternKey = String(params.pipeline.agentLoopPatternKey || '').trim();
    if (!patternKey) {
      return { agentDispatched: false };
    }
    if (!this.hasCollection(AGENT_LOOP_PATTERNS_COLLECTION) || !this.hasCollection(AGENT_LOOP_RUNS_COLLECTION)) {
      return {
        agentDispatched: false,
        triageError: `Agent Orchestrator collections are not installed for pattern "${patternKey}"`,
      };
    }

    const patternModel = (await this.app.db.getRepository(AGENT_LOOP_PATTERNS_COLLECTION).findOne({
      filter: { key: patternKey, enabled: true },
    })) as Model | null;
    if (!patternModel) {
      return {
        agentDispatched: false,
        triageError: `Enabled Agent Loop pattern "${patternKey}" was not found`,
      };
    }

    const patternId = Number(patternModel.get('id'));
    const goal = [
      `Triage CI Test Run #${params.testRunId} on branch "${params.gateRun.branch}" commit ${params.gateRun.commitSha}.`,
      `Initial classification: ${params.classification}.`,
      `Summary: ${params.rootCause}`,
      params.suspectedFiles.length > 0 ? `Suspected files: ${params.suspectedFiles.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const workflowPlugin = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | { instructions?: { get?: (name: string) => unknown } }
      | undefined;
    const loopEnqueueInstruction = workflowPlugin?.instructions?.get?.('agent-loop-enqueue') as
      | {
          owner?: {
            triggers?: { enqueue?: (input: Record<string, unknown>) => Promise<{ run?: Record<string, unknown> }> };
          };
        }
      | undefined;

    if (typeof loopEnqueueInstruction?.owner?.triggers?.enqueue !== 'function') {
      return {
        agentDispatched: false,
        triageError: 'plugin-agent-orchestrator trigger service is not active on this node',
      };
    }

    try {
      const res = await loopEnqueueInstruction.owner.triggers.enqueue({
        patternId,
        triggerType: 'event',
        triggerKey: `workflow-ci:triage:${params.gateRun.id}:${params.testRunId}`,
        triggerPayload: {
          source: 'plugin-workflow-ci',
          ciGateRunId: params.gateRun.id,
          testRunId: params.testRunId,
          commitSha: params.gateRun.commitSha,
          branch: params.gateRun.branch,
          mrIid: params.gateRun.mrIid ?? null,
        },
        goal,
      });
      const id = Number(res?.run?.id || 0);
      if (Number.isFinite(id) && id > 0) {
        return { agentDispatched: true, agentLoopRunId: id };
      }
      return {
        agentDispatched: false,
        triageError: 'Agent Orchestrator enqueue did not return a valid run ID',
      };
    } catch (error) {
      return {
        agentDispatched: false,
        triageError: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
