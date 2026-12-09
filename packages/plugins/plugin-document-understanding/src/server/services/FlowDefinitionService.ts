// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'crypto';
import Ajv from 'ajv';
import type { Database, Transaction } from '@nocobase/database';
import type { PipelineDef, EndpointDef } from '../types';
import type { FlowDraft, FlowRevision } from '../../shared/workspace';
import { isObject } from '../../shared/workspace';
import { DuHttpError } from './ArtifactStorageService';
import { createProblem } from '../contracts/du-contracts';

const PIPELINES = 'doc_understanding_pipelines';
const DRAFTS = 'doc_understanding_flow_drafts';
const REVISIONS = 'doc_understanding_flow_revisions';

export function plain<T>(value: unknown): T {
  const row = value as { toJSON?: () => T };
  return row?.toJSON ? row.toJSON() : (value as T);
}

export function flowHash(value: unknown): string {
  const stable = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(stable);
    if (isObject(item))
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, stable(item[key])]),
      );
    return item;
  };
  return createHash('sha256')
    .update(JSON.stringify(stable(value)))
    .digest('hex');
}

export function validateFlow(definition: PipelineDef): string[] {
  const errors: string[] = [];
  if (definition.inputSchema) {
    try {
      new Ajv({ strictKeywords: false }).compile(definition.inputSchema);
    } catch {
      errors.push('Invalid input schema');
    }
  }
  if (!definition.name?.trim()) errors.push('Flow name is required');
  if (!definition.steps?.length) errors.push('Add at least one processing step');
  const aliases = new Set<string>();
  for (const step of definition.steps || []) {
    if (!step.name?.trim() || !step.endpointId) errors.push('Each step needs a name and an action');
    const alias = step.outputAlias || String(step.stepOrder);
    if (aliases.has(alias)) errors.push('Step output aliases must be unique');
    const check = (value: unknown) => {
      if (typeof value !== 'string') return;
      const match = value.match(/^\$step\[([^\]]+)\]/);
      if (match && !aliases.has(match[1])) errors.push('Mappings must reference an earlier step');
    };
    Object.values(step.inputMapping || {}).forEach(check);
    Object.values(step.condition || {}).forEach(check);
    if (step.condition && !['eq', 'neq', 'gt', 'lt', 'exists'].includes(String(step.condition.op))) {
      errors.push('Unsupported step condition');
    }
    aliases.add(alias);
  }
  for (const value of Object.values(definition.outputMapping || {})) {
    const match = typeof value === 'string' && value.match(/^\$step\[([^\]]+)\]/);
    if (match && !aliases.has(match[1])) errors.push('Output mapping references an unknown step');
  }
  return [...new Set(errors)];
}

export class FlowDefinitionService {
  constructor(private readonly db: Database) {}

  async getPipeline(id: number, transaction?: Transaction): Promise<PipelineDef & { activeRevisionId?: number }> {
    const row = await this.db.getRepository(PIPELINES).findOne({
      filterByTk: id,
      appends: ['steps', 'steps.endpoint'],
      transaction,
    });
    if (!row) throw new DuHttpError(createProblem(404, 'NOT_FOUND', 'Flow not found'));
    return plain(row);
  }

  // Revisions never contain HTTP credentials. Only server-side execution resolves the current credential reference.
  async resolveDefinition(value: PipelineDef): Promise<PipelineDef> {
    const steps: PipelineDef['steps'] = [];
    for (const [index, step] of (value.steps || []).entries()) {
      const row = await this.db.getRepository('doc_understanding_endpoints').findOne({ filterByTk: step.endpointId });
      if (!row) throw new DuHttpError(createProblem(422, 'INVALID_SCHEMA', 'Flow action is unavailable'));
      const endpoint = plain<EndpointDef>(row);
      if (!endpoint.enabled) throw new DuHttpError(createProblem(422, 'INVALID_SCHEMA', 'Flow action is unavailable'));
      const { customHeaders, ...publicEndpoint } = endpoint;
      steps.push({
        id: step.id,
        pipelineId: value.id,
        stepOrder: index + 1,
        name: step.name,
        endpointId: step.endpointId,
        endpoint: publicEndpoint,
        outputAlias: step.outputAlias || `step_${index + 1}`,
        inputMapping: step.inputMapping || {},
        condition: step.condition || null,
        onError: step.onError || 'fail',
        retryCount: step.retryCount || 0,
      });
    }
    return {
      id: value.id,
      name: value.name,
      description: value.description || '',
      enabled: true,
      workflowType: value.workflowType || 'custom-pipeline',
      workflowKey: value.workflowKey || null,
      inputSchema: value.inputSchema || null,
      outputMapping: value.outputMapping || null,
      steps,
    };
  }

  async getDraft(id: number): Promise<FlowDraft> {
    const pipeline = await this.getPipeline(id);
    const row = await this.db.getRepository(DRAFTS).findOne({ filter: { pipelineId: id } });
    const draft = row
      ? plain<FlowDraft>(row)
      : {
          version: 0,
          definition: {
            ...pipeline,
            steps: (pipeline.steps || []).map(({ endpoint, ...step }) => step),
          } as PipelineDef,
        };
    return {
      pipelineId: id,
      version: draft.version,
      definition: draft.definition,
      activeRevisionId: pipeline.activeRevisionId,
    };
  }

  async saveDraft(id: number, version: number, definition: PipelineDef): Promise<FlowDraft> {
    const safe = {
      ...definition,
      id,
      steps: (definition.steps || []).map(({ endpoint, ...step }) => step),
    } as PipelineDef;
    // Lock the stable pipeline row, including when the first draft does not yet exist.
    return this.db.sequelize.transaction(async (transaction) => {
      const row = await this.db.getRepository(PIPELINES).findOne({ filterByTk: id, transaction, lock: true });
      if (!row) throw new DuHttpError(createProblem(404, 'NOT_FOUND', 'Flow not found'));
      const repo = this.db.getRepository(DRAFTS);
      const current = await repo.findOne({ filter: { pipelineId: id }, transaction });
      if (Number(current?.get('version') || 0) !== version) {
        throw new DuHttpError(createProblem(409, 'STATE_CONFLICT', 'Draft changed. Reload before saving.'));
      }
      const values = { pipelineId: id, version: version + 1, definition: safe };
      if (current) await repo.update({ filter: { pipelineId: id }, values, transaction });
      else await repo.create({ values, transaction });
      return { ...values, activeRevisionId: plain<PipelineDef>(row).activeRevisionId };
    });
  }

  async freezeDraft(id: number, version: number): Promise<FlowRevision> {
    const draft = await this.getDraft(id);
    if (draft.version !== version)
      throw new DuHttpError(createProblem(409, 'STATE_CONFLICT', 'Draft changed. Reload before saving.'));
    const definition = await this.resolveDefinition(draft.definition);
    const errors = validateFlow(definition);
    if (errors.length) throw new DuHttpError(createProblem(422, 'INVALID_SCHEMA', errors[0]));
    const contentHash = flowHash(definition);
    const repo = this.db.getRepository(REVISIONS);
    const existing = await repo.findOne({ filter: { pipelineId: id, contentHash } });
    if (existing) return plain(existing);
    try {
      return plain(await repo.create({ values: { pipelineId: id, contentHash, definition } }));
    } catch (error) {
      const concurrent = await repo.findOne({ filter: { pipelineId: id, contentHash } });
      if (concurrent) return plain(concurrent);
      throw error;
    }
  }

  async revision(id: number): Promise<FlowRevision> {
    const row = await this.db.getRepository(REVISIONS).findOne({ filterByTk: id });
    if (!row) throw new DuHttpError(createProblem(404, 'NOT_FOUND', 'Flow revision not found'));
    return plain(row);
  }

  async withCredentials(definition: PipelineDef): Promise<PipelineDef> {
    const steps: PipelineDef['steps'] = [];
    for (const step of definition.steps) {
      const row = await this.db.getRepository('doc_understanding_endpoints').findOne({ filterByTk: step.endpointId });
      if (!row || row.get('enabled') === false)
        throw new DuHttpError(createProblem(422, 'INVALID_SCHEMA', 'Flow action is unavailable'));
      steps.push({ ...step, endpoint: { ...step.endpoint, customHeaders: plain<EndpointDef>(row).customHeaders } });
    }
    return { ...definition, steps };
  }

  async executionDefinition(pipeline: PipelineDef & { activeRevisionId?: number }): Promise<PipelineDef> {
    return this.withCredentials(
      pipeline.activeRevisionId ? (await this.revision(pipeline.activeRevisionId)).definition : pipeline,
    );
  }

  async activate(id: number, version: number, expectedActive: number | null, testJobId: number): Promise<FlowRevision> {
    const revision = await this.freezeDraft(id, version);
    const test = await this.db.getRepository('doc_understanding_jobs').findOne({
      filter: { id: testJobId, pipelineId: id, flowRevisionId: revision.id, runMode: 'test', status: 'completed' },
    });
    if (!test)
      throw new DuHttpError(
        createProblem(422, 'INVALID_SCHEMA', 'Run a successful test of this draft before activation'),
      );
    await this.db.sequelize.transaction(async (transaction) => {
      const pipeline = await this.db.getRepository(PIPELINES).findOne({ filterByTk: id, transaction, lock: true });
      const draft = await this.db.getRepository(DRAFTS).findOne({ filter: { pipelineId: id }, transaction });
      if (
        Number(draft?.get('version') || 0) !== version ||
        Number(pipeline?.get('activeRevisionId') || 0) !== Number(expectedActive || 0)
      ) {
        throw new DuHttpError(createProblem(409, 'STATE_CONFLICT', 'Flow changed. Reload before activation.'));
      }
      await this.db.getRepository(PIPELINES).update({
        filterByTk: id,
        transaction,
        values: {
          activeRevisionId: revision.id,
          enabled: true,
          name: revision.definition.name,
          description: revision.definition.description,
        },
      });
    });
    return revision;
  }
}
