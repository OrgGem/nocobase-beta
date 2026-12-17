// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import { Instruction, JOB_STATUS, type FlowNodeModel, type IJob, type Processor } from '@nocobase/plugin-workflow';
import { isRecord, reviewService, type ID } from './contracts';
import { enforceFindingLocations, numberDiff, parseReview, renderReview, verifyReviewEvidence } from './review-result';
import { assertSafeWorkflow, assertSafeNodes, verifyManualDecision, type SafeNode } from './safe-graph';
import { claimPublishStep, claimReviewResultStep } from './checkpoint';
import { lookupVerifiedCiSummary, mergeVerifiedCiInstructions } from './ci-context';
import { reviewTestContext } from './manual-test';

function requestId(processor: Processor): ID {
  const context: unknown = processor.execution.context;
  if (!isRecord(context) || !isRecord(context.data)) throw new Error('Review request context is missing');
  const { id, workflowId } = context.data;
  if (
    (typeof id !== 'number' && typeof id !== 'string') ||
    String(workflowId) !== String(processor.execution.workflowId)
  ) {
    throw new Error('Review request is not bound to this workflow revision');
  }
  return id;
}

function errorJob(params: {
  stage: string;
  code: string;
  error: unknown;
  startedAt: Date;
  logs: string[];
  input?: Record<string, unknown>;
  details?: Record<string, unknown>;
}) {
  const finishedAt = new Date();
  const durationMs = Math.max(0, finishedAt.getTime() - params.startedAt.getTime());
  const message = params.error instanceof Error ? params.error.message : String(params.error);
  const logs = [...params.logs, `${finishedAt.toISOString()} [ERROR:${params.stage}] ${message}`];
  return {
    status: JOB_STATUS.ERROR,
    result: {
      error: message,
      ...(params.input ? { _input: params.input } : {}),
      _meta: {
        phase: 'failed',
        startedAt: params.startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs,
      },
      _error: {
        code: params.code,
        stage: params.stage,
        message,
        ...(params.details ? { details: params.details } : {}),
      },
    },
    log: logs.join('\n'),
  };
}

function logLine(stage: string, message: string): string {
  return `${new Date().toISOString()} [${stage}] ${message}`;
}

function summarizeDiff(diff: string) {
  let fileCount = 0;
  let addedLines = 0;
  let removedLines = 0;
  for (const row of diff.split(/\r?\n/)) {
    if (row.startsWith('+++ ') && !row.startsWith('+++ /dev/null')) {
      fileCount += 1;
    } else if (row.startsWith('+') && !row.startsWith('+++')) {
      addedLines += 1;
    } else if (row.startsWith('-') && !row.startsWith('---')) {
      removedLines += 1;
    }
  }
  return { fileCount, addedLines, removedLines, diffChars: diff.length };
}

function summarizeSeverities(findings: Array<{ severity: string }>) {
  const counts: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const item of findings) {
    counts[item.severity] = (counts[item.severity] ?? 0) + 1;
  }
  return counts;
}

export class ReviewContextInstruction extends Instruction {
  async run(_node: FlowNodeModel, _input: unknown, processor: Processor) {
    const startedAt = new Date();
    const logs: string[] = [];
    let stage = 'init';
    let resolvedRequestId: ID | null = null;
    try {
      const test = reviewTestContext(processor.execution);
      if (test) {
        stage = 'validate_test_graph';
        assertSafeNodes(processor.nodes as unknown as SafeNode[], 'disabled');
        const diffStats = summarizeDiff(test.diff);
        const finishedAt = new Date();
        logs.push(
          logLine(
            'TEST_CONTEXT',
            `Prepared manual test context headSha=${test.headSha} files=${diffStats.fileCount} +${diffStats.addedLines}/-${diffStats.removedLines} chars=${diffStats.diffChars}`,
          ),
        );
        return {
          status: JOB_STATUS.RESOLVED,
          result: {
            ...test,
            numberedDiff: numberDiff(test.diff),
            _input: { mode: 'manual-test', workflowId: processor.execution.workflowId },
            _outputSummary: {
              targetType: 'manual-test',
              postMode: test.postMode,
              headSha: test.headSha,
              coverageComplete: test.coverage.complete,
              limitationsCount: test.coverage.limitations.length,
              ...diffStats,
            },
            _meta: {
              phase: 'completed',
              startedAt: startedAt.toISOString(),
              finishedAt: finishedAt.toISOString(),
              durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
            },
          },
          log: logs.join('\n'),
        };
      }
      stage = 'resolve_request';
      const id = requestId(processor);
      resolvedRequestId = id;
      logs.push(logLine('CLAIM', `Claiming gitReviewRequests #${id} for execution #${processor.execution.id}`));
      stage = 'claim_request';
      const service = reviewService(this.workflow.app);
      if (!(await service.claim(id, processor.execution.id))) throw new Error('Review request is already owned');
      stage = 'prepare_context';
      const workflow = await this.workflow.db
        .getRepository('workflows')
        .findOne({ filterByTk: processor.execution.workflowId });
      const context = await service.prepareContext(
        id,
        processor.execution.id,
        workflow?.options?.gitReview?.mrEvidence ? 'evidence' : undefined,
      );
      stage = 'validate_workflow';
      await assertSafeWorkflow(this.workflow.app, processor.execution.workflowId, context.postMode);
      assertSafeNodes(processor.nodes as unknown as SafeNode[], context.postMode);
      const approvers: unknown = workflow?.options?.gitReview?.approverIds;
      stage = 'validate_context';
      const missingIssues: string[] = [];
      if (!context.headSha) missingIssues.push('headSha');
      if (typeof context.userId !== 'number' && typeof context.userId !== 'string') missingIssues.push('userId');
      if (typeof context.diff !== 'string') missingIssues.push('diff');
      if (!isRecord(context.coverage) || typeof context.coverage.complete !== 'boolean') {
        missingIssues.push('coverage.complete');
      } else if (
        !Array.isArray(context.coverage.limitations) ||
        !context.coverage.limitations.every((item) => typeof item === 'string' && item.trim())
      ) {
        missingIssues.push('coverage.limitations');
      } else if (!context.coverage.complete && !context.coverage.limitations.length) {
        missingIssues.push('coverage.limitations (required when coverage.complete is false)');
      }
      if (missingIssues.length > 0) {
        const err = new Error('Pinned Git context or coverage is incomplete') as Error & { missingFields?: string[] };
        err.missingFields = missingIssues;
        throw err;
      }
      const resolvedApprovers =
        context.targetType === 'mr' && context.postMode === 'manual' && Array.isArray(approvers) ? approvers : [];
      const ciSummary = await lookupVerifiedCiSummary(this.workflow.db, context.repositoryId, context.headSha, context);
      const mergedInstructions = mergeVerifiedCiInstructions(context.instructions, ciSummary, context.headSha);
      const diffStats = summarizeDiff(context.diff);
      const finishedAt = new Date();
      logs.push(
        logLine(
          'READY',
          `Prepared ${context.targetType} context repoId=${context.repositoryId} reviewId=${context.reviewId} headSha=${context.headSha} postMode=${context.postMode} files=${diffStats.fileCount} +${diffStats.addedLines}/-${diffStats.removedLines} chars=${diffStats.diffChars} approvers=${resolvedApprovers.length}`,
        ),
      );
      return {
        status: JOB_STATUS.RESOLVED,
        result: {
          ...context,
          evidence: context.evidence || '',
          numberedDiff: numberDiff(context.diff),
          instructions: mergedInstructions,
          approverIds: resolvedApprovers,
          _input: {
            requestId: id,
            executionId: processor.execution.id,
            workflowId: processor.execution.workflowId,
          },
          _outputSummary: {
            repositoryId: context.repositoryId,
            reviewId: context.reviewId,
            targetType: context.targetType,
            branch: context.branch ?? null,
            headSha: context.headSha,
            baseSha: context.baseSha ?? null,
            postMode: context.postMode,
            approverCount: resolvedApprovers.length,
            coverageComplete: context.coverage.complete,
            limitationsCount: context.coverage.limitations.length,
            ...diffStats,
          },
          _meta: {
            phase: 'completed',
            startedAt: startedAt.toISOString(),
            finishedAt: finishedAt.toISOString(),
            durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
          },
        },
        log: logs.join('\n'),
      };
    } catch (error) {
      const missingFields =
        isRecord(error) && Array.isArray(error.missingFields) ? { missingFields: error.missingFields } : undefined;
      return errorJob({
        stage,
        code: 'GIT_REVIEW_CONTEXT_ERROR',
        error,
        startedAt,
        logs,
        input: {
          requestId: resolvedRequestId,
          executionId: processor.execution.id,
          workflowId: processor.execution.workflowId,
        },
        details: missingFields,
      });
    }
  }

  async resume(_node: FlowNodeModel, job: IJob): Promise<IJob> {
    return job;
  }
}

export class ReviewResultInstruction extends Instruction {
  async run(node: FlowNodeModel, input: unknown, processor: Processor) {
    const startedAt = new Date();
    const logs: string[] = [];
    let stage = 'prepare_context';
    let resolvedRequestId: ID | null = null;
    let activePassKey: string | null = null;
    let activePassNodeId: ID | null = null;
    try {
      const test = reviewTestContext(processor.execution);
      const service = reviewService(this.workflow.app);
      if (!test) {
        resolvedRequestId = requestId(processor);
      }
      const context = test ?? (await service.prepareContext(resolvedRequestId as ID, processor.execution.id, 'saved'));
      stage = 'validate_workflow';
      const nodes = await assertSafeWorkflow(
        this.workflow.app,
        processor.execution.workflowId,
        context.postMode,
        !test,
      );
      assertSafeNodes(processor.nodes as unknown as SafeNode[], context.postMode);
      stage = 'parse_synthesis';
      activePassKey = 'configured_value';
      const value: unknown = processor.getParsedValue(node.config.value, node.id);
      const synthesis = verifyReviewEvidence(parseReview(value), context.evidence);
      stage = 'validate_synthesis_locations';
      const { review, omitted } = enforceFindingLocations(synthesis, context.diff);
      logs.push(
        logLine(
          'SYNTHESIS',
          `Validated primary review output verdict=${review.verdict} findings=${review.findings.length} omitted=${omitted.length}`,
        ),
      );
      for (const finding of omitted) {
        logs.push(logLine('OMITTED', `Finding location is not in the reviewed diff: ${finding.file}:${finding.line}`));
      }
      const perPassSummary: Array<{ nodeKey: string; nodeId: ID; verdict: string; findingsCount: number }> = [];
      for (const llm of nodes.filter((item) => item.type === 'git-review-llm')) {
        stage = 'validate_llm_pass';
        activePassKey = String(llm.key ?? llm.id);
        activePassNodeId = llm.id;
        const jobs = await this.workflow.db.getRepository('jobs').find({
          filter: { executionId: processor.execution.id, nodeId: llm.id },
        });
        if (jobs.length !== 1 || jobs[0].status !== JOB_STATUS.RESOLVED || !isRecord(jobs[0].result)) {
          throw new Error('Every review pass must finish successfully');
        }
        // Passes feed the synthesis; their findings are not re-merged so the synthesis' deduplication stands.
        const pass = parseReview(jobs[0].result.structuredContent);
        perPassSummary.push({
          nodeKey: activePassKey,
          nodeId: llm.id,
          verdict: pass.verdict,
          findingsCount: pass.findings.length,
        });
        for (const limitation of pass.coverage.limitations) {
          if (!review.coverage.limitations.includes(limitation)) review.coverage.limitations.push(limitation);
        }
      }
      activePassKey = null;
      activePassNodeId = null;
      stage = 'validate_coverage';
      if (
        !context.coverage ||
        typeof context.coverage.complete !== 'boolean' ||
        !Array.isArray(context.coverage.limitations)
      ) {
        throw new Error('Source coverage is unavailable');
      }
      for (const limitation of context.coverage.limitations) {
        if (typeof limitation !== 'string' || !limitation.trim()) throw new Error('Source coverage is invalid');
        if (!review.coverage.limitations.includes(limitation)) review.coverage.limitations.push(limitation);
      }
      if (!context.coverage.complete && !context.coverage.limitations.length)
        throw new Error('Source limitations are missing');
      stage = 'render_markdown';
      const markdown = renderReview(review, context.headSha);
      const expected = createHash('sha256').update(markdown, 'utf8').digest('hex');
      const severityCounts = summarizeSeverities(review.findings);
      const upstreamId =
        isRecord(input) && (typeof input.id === 'string' || typeof input.id === 'number') ? input.id : null;
      if (test) {
        const finishedAt = new Date();
        logs.push(
          logLine(
            'TEST_RESULT',
            `Rendered manual test review verdict=${review.verdict} findings=${
              review.findings.length
            } fingerprint=${expected.slice(0, 12)}`,
          ),
        );
        return {
          status: JOB_STATUS.RESOLVED,
          result: {
            markdown,
            fingerprint: expected,
            verdict: review.verdict,
            findingsCount: review.findings.length,
            severityCounts,
            limitationsCount: review.coverage.limitations.length,
            _input: { mode: 'manual-test', headSha: context.headSha },
            _outputSummary: {
              verdict: review.verdict,
              findingsCount: review.findings.length,
              severityCounts,
              perPassSummary,
              omittedFindingsCount: omitted.length,
              markdownChars: markdown.length,
            },
            _meta: {
              phase: 'completed',
              startedAt: startedAt.toISOString(),
              finishedAt: finishedAt.toISOString(),
              durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
            },
          },
          log: logs.join('\n'),
          upstreamId,
        };
      }
      if (!('requestId' in context)) throw new Error('Review request context is missing');
      stage = 'save_result';
      const id = resolvedRequestId ?? requestId(processor);
      const fingerprint = await service.saveResult(id, processor.execution.id, markdown);
      if (fingerprint !== expected) throw new Error('Stored review fingerprint does not match the result');
      await service.markAISettled(id, processor.execution.id);
      stage = 'claim_checkpoint';
      const claimed = await claimReviewResultStep(
        this.workflow,
        processor.execution.id,
        nodes,
        context,
        markdown,
        fingerprint,
      );
      if (!claimed) return;
      const finishedAt = new Date();
      logs.push(
        logLine(
          'SAVED',
          `Saved validated review requestId=${id} verdict=${review.verdict} findings=${review.findings.length} passes=${
            perPassSummary.length
          } fingerprint=${fingerprint.slice(0, 12)}`,
        ),
      );
      return {
        status: JOB_STATUS.RESOLVED,
        result: {
          markdown,
          fingerprint,
          verdict: review.verdict,
          findingsCount: review.findings.length,
          severityCounts,
          limitationsCount: review.coverage.limitations.length,
          _input: {
            requestId: id,
            reviewId: context.reviewId,
            headSha: context.headSha,
            postMode: context.postMode,
          },
          _outputSummary: {
            verdict: review.verdict,
            findingsCount: review.findings.length,
            severityCounts,
            perPassSummary,
            omittedFindingsCount: omitted.length,
            coverageComplete: context.coverage.complete,
            limitationsCount: review.coverage.limitations.length,
            markdownChars: markdown.length,
          },
          _meta: {
            phase: 'completed',
            startedAt: startedAt.toISOString(),
            finishedAt: finishedAt.toISOString(),
            durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
          },
        },
        log: logs.join('\n'),
        upstreamId,
      };
    } catch (error) {
      const existing = await this.workflow.db.getRepository('jobs').findOne({
        filter: { executionId: processor.execution.id, nodeId: node.id, status: JOB_STATUS.RESOLVED },
      });
      if (existing) return;
      const details: Record<string, unknown> = {
        ...(activePassKey ? { failedPassKey: activePassKey } : {}),
        ...(activePassNodeId != null ? { failedPassNodeId: activePassNodeId } : {}),
      };
      return errorJob({
        stage,
        code: 'GIT_REVIEW_VALIDATION_ERROR',
        error,
        startedAt,
        logs,
        input: {
          requestId: resolvedRequestId,
          executionId: processor.execution.id,
          workflowId: processor.execution.workflowId,
        },
        details: Object.keys(details).length > 0 ? details : undefined,
      });
    }
  }

  async resume(_node: FlowNodeModel, job: IJob): Promise<IJob> {
    return job;
  }
}

export class ReviewPublishInstruction extends Instruction {
  async run(node: FlowNodeModel, input: unknown, processor: Processor) {
    const startedAt = new Date();
    const logs: string[] = [];
    let stage = 'init';
    let resolvedRequestId: ID | null = null;
    try {
      if (reviewTestContext(processor.execution)) {
        const finishedAt = new Date();
        logs.push(logLine('SKIP', 'Skipped publication in manual test run'));
        return {
          status: JOB_STATUS.RESOLVED,
          result: {
            status: 'skipped',
            publicationStatus: 'skipped',
            reason: 'manual-test',
            _input: { mode: 'manual-test' },
            _meta: {
              phase: 'completed',
              startedAt: startedAt.toISOString(),
              finishedAt: finishedAt.toISOString(),
              durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
            },
          },
          log: logs.join('\n'),
        };
      }
      stage = 'prepare_context';
      const id = requestId(processor);
      resolvedRequestId = id;
      const service = reviewService(this.workflow.app);
      const context = await service.prepareContext(id, processor.execution.id, 'saved');
      stage = 'validate_workflow';
      await assertSafeWorkflow(this.workflow.app, processor.execution.workflowId, context.postMode);
      stage = 'validate_result';
      const result: unknown = processor.getParsedValue(node.config.result, node.id);
      if (!isRecord(result) || typeof result.fingerprint !== 'string' || typeof result.markdown !== 'string') {
        throw new Error('Validated review result is missing');
      }
      const expected = createHash('sha256').update(result.markdown, 'utf8').digest('hex');
      if (result.fingerprint !== expected) throw new Error('Review result fingerprint is invalid');
      if (context.postMode === 'manual') {
        stage = 'verify_manual_approval';
        await verifyManualDecision(
          this.workflow.app,
          processor.execution.workflowId,
          processor.execution.id,
          result.fingerprint,
          'approve',
        );
        logs.push(logLine('APPROVAL', `Verified manual approval for fingerprint=${result.fingerprint.slice(0, 12)}`));
      }
      stage = 'publish';
      const publication = await service.publish(id, processor.execution.id, result.fingerprint);
      if (publication.status === 'in_progress') return;
      const upstreamId =
        isRecord(input) && (typeof input.id === 'string' || typeof input.id === 'number') ? input.id : null;
      stage = 'claim_checkpoint';
      const claimed = await claimPublishStep(
        this.workflow,
        id,
        processor.execution.id,
        node.id,
        result.fingerprint,
        context.postMode,
        publication.status,
      );
      if (!claimed) return;
      const reviewRow = await this.workflow.db
        .getRepository('gitCodeReviews')
        .findOne({ filterByTk: context.reviewId });
      const postedNoteId: unknown = reviewRow?.get('postedNoteId') ?? null;
      const finishedAt = new Date();
      logs.push(
        logLine(
          'PUBLISHED',
          `Publication settled status=${publication.status} postMode=${context.postMode} reviewId=${
            context.reviewId
          } noteId=${String(postedNoteId ?? 'none')}`,
        ),
      );
      return {
        status: JOB_STATUS.RESOLVED,
        result: {
          fingerprint: result.fingerprint,
          postMode: context.postMode,
          publicationStatus: publication.status,
          postedNoteId,
          _input: {
            requestId: id,
            reviewId: context.reviewId,
            repositoryId: context.repositoryId,
            targetType: context.targetType,
            headSha: context.headSha,
            postMode: context.postMode,
            approvalNodeKey: node.config.approvalNodeKey ?? null,
          },
          _outputSummary: {
            publicationStatus: publication.status,
            postedNoteId,
            postMode: context.postMode,
            fingerprint: result.fingerprint,
          },
          _meta: {
            phase: 'completed',
            startedAt: startedAt.toISOString(),
            finishedAt: finishedAt.toISOString(),
            durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
          },
        },
        log: logs.join('\n'),
        upstreamId,
      };
    } catch (error) {
      const existing = await this.workflow.db.getRepository('jobs').findOne({
        filter: { executionId: processor.execution.id, nodeId: node.id, status: JOB_STATUS.RESOLVED },
      });
      if (existing) return;
      return errorJob({
        stage,
        code: 'GIT_REVIEW_PUBLISH_ERROR',
        error,
        startedAt,
        logs,
        input: {
          requestId: resolvedRequestId,
          executionId: processor.execution.id,
          workflowId: processor.execution.workflowId,
          approvalNodeKey: node.config.approvalNodeKey ?? null,
        },
      });
    }
  }

  async resume(_node: FlowNodeModel, job: IJob): Promise<IJob> {
    return job;
  }
}
