// SPDX-License-Identifier: Apache-2.0

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import type { Application } from '@nocobase/server';
import type { Model } from '@nocobase/database';
import { JOB_STATUS, type Processor } from '@nocobase/plugin-workflow';
import type { FileManager } from '../../services/FileManager';
import type { SkillRepositoryService } from '../../services/SkillRepositoryService';
import { assertSkillToolNameAvailable, buildSkillToolName } from '../../utils/skill-tool-name';
import { stringifyJsonText } from '../utils/json-fields';
import { safeSkillPath, snapshotPackage, writeSkillFiles, WorkflowSandboxRunner } from './WorkflowSandboxRunner';
import { renderSkillTemplate } from './skill-template';

export const INSTALL_KEY = 'skill-hub-install-approval';
export const APPROVAL_NODE = 'skill_install_approval';
export const NS = 'plugin-agent-orchestrator';
export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
export function digest(value: unknown): string {
  const canonical = (item: unknown): unknown => {
    if (item instanceof Date) return item.toISOString();
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === 'object')
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, canonical(object(item)[key])]),
      );
    return item;
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}
export function definitionDigest(model: Model | null) {
  if (!model) return digest(null);
  const data = model.toJSON();
  // A proposal must not overwrite edits made after it was submitted.
  return digest(
    Object.keys(data)
      .sort()
      .map((key) => [key, data[key]]),
  );
}
type InstallManifest = Record<string, unknown> & {
  packageDir: string;
  skill: Record<string, unknown> & {
    name: string;
    language: 'python' | 'node';
    codeTemplate: string;
    timeoutSeconds: number;
    maxOutputSizeMb: number;
  };
};
export function parseInstallManifest(value: unknown): InstallManifest | null {
  const manifest = object(value);
  const skill = object(manifest.skill);
  if (manifest.autoInstall !== true) return null;
  if (
    typeof skill.name !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,63}$/.test(skill.name) ||
    !['node', 'python'].includes(String(skill.language)) ||
    typeof skill.codeTemplate !== 'string' ||
    !skill.codeTemplate.trim() ||
    skill.codeTemplate.length > 1_000_000
  )
    throw new Error('Invalid generated skill manifest');
  if (
    skill.packages !== undefined &&
    (!Array.isArray(skill.packages) || !skill.packages.every((item) => typeof item === 'string'))
  )
    throw new Error('Invalid generated skill packages');
  const timeout = Number(skill.timeoutSeconds ?? 60);
  const output = Number(skill.maxOutputSizeMb ?? 50);
  if (
    !Number.isFinite(timeout) ||
    timeout <= 0 ||
    timeout > 600 ||
    !Number.isFinite(output) ||
    output <= 0 ||
    output > 50
  )
    throw new Error('Invalid generated skill limits');
  const packageDir = String(manifest.packageDir ?? skill.name);
  if (packageDir !== '.' && !safeSkillPath(packageDir)) throw new Error('Invalid generated skill package path');
  return {
    ...manifest,
    packageDir,
    skill: {
      ...skill,
      name: skill.name,
      language: skill.language as 'python' | 'node',
      codeTemplate: skill.codeTemplate,
      timeoutSeconds: timeout,
      maxOutputSizeMb: output,
    },
  };
}

export class SkillInstallService {
  constructor(
    private readonly app: Application,
    private readonly files: FileManager,
    private readonly packages: SkillRepositoryService,
    private readonly sandbox: WorkflowSandboxRunner,
  ) {}

  async reviewPackage(requestId: string | number) {
    const request = await this.app.db.getRepository('skillInstallRequests').findOne({ filterByTk: requestId });
    if (!request || !/^approved-[a-f0-9-]{36}$/.test(String(request.packageKey)))
      throw new Error('Invalid skill installation snapshot');
    const files = snapshotPackage(this.packages.getSkillPath(request.packageKey));
    if (digest(files) !== request.packageDigest) throw new Error('Skill installation snapshot changed');
    return files;
  }

  async request(execId: string): Promise<string | null> {
    const path = this.files.getOutputFilePath(execId, 'skill-hub-install.json');
    if (!path) return null;
    const manifest = parseInstallManifest(JSON.parse(readFileSync(path, 'utf8')));
    if (!manifest) return null;
    const repo = this.app.db.getRepository('skillInstallRequests');
    const previous = await repo.findOne({ filter: { originExecutionId: execId } });
    if (previous) return String(this.app.i18n.t('Generated skill is awaiting installation approval', { ns: NS }));
    const workflow = await this.app.db
      .getRepository('workflows')
      .findOne({ filter: { key: INSTALL_KEY, current: true, enabled: true } });
    if (!workflow) throw new Error('Skill installation approval workflow is unavailable');
    const output = resolve(this.files.getOutputDir(execId));
    const directory = resolve(output, manifest.packageDir);
    if (directory !== output && !directory.startsWith(output + sep))
      throw new Error('Invalid generated skill package path');
    const files = snapshotPackage(directory);
    if (!files.length) throw new Error('Generated skill package is empty');
    const packageKey = `approved-${randomUUID()}`;
    const existing = await this.app.db
      .getRepository('skillDefinitions')
      .findOne({ filter: { name: manifest.skill.name } });
    if (existing && manifest.overwrite === false) throw new Error('Generated skill already exists');
    const execution = await this.app.db.getRepository('skillExecutions').findOne({ filterByTk: execId });
    if (execution?.status !== 'running') throw new Error('Skill execution is no longer active');
    writeSkillFiles(this.packages.getSkillPath(packageKey), files);
    const packageDigest = digest(files);
    const expectedSkillDigest = definitionDigest(existing);
    await repo.create({
      values: {
        originExecutionId: execId,
        workflowKey: INSTALL_KEY,
        workflowId: workflow.id,
        manifest,
        packageKey,
        packageDigest,
        expectedSkillDigest,
        fingerprint: digest([manifest, packageDigest, expectedSkillDigest]),
        requestedById: execution.triggeredById,
        createdAt: new Date(),
      },
    });
    return String(this.app.i18n.t('Generated skill is awaiting installation approval', { ns: NS }));
  }

  async load(processor: Processor) {
    const context = object(processor.execution.context);
    const id = object(context.data).id;
    if (typeof id !== 'string' && typeof id !== 'number') throw new Error('Invalid skill installation request');
    const request = await this.app.db.getRepository('skillInstallRequests').findOne({ filterByTk: id });
    if (
      !request ||
      String(request.workflowId) !== String(processor.execution.workflowId) ||
      (request.workflowExecutionId && String(request.workflowExecutionId) !== String(processor.execution.id))
    )
      throw new Error('Skill installation request belongs to another workflow');
    const manifest = parseInstallManifest(request.manifest);
    if (!manifest || !/^approved-[a-f0-9-]{36}$/.test(String(request.packageKey)))
      throw new Error('Invalid skill installation snapshot');
    const files = snapshotPackage(this.packages.getSkillPath(request.packageKey));
    if (
      digest(files) !== request.packageDigest ||
      digest([manifest, request.packageDigest, request.expectedSkillDigest]) !== request.fingerprint
    )
      throw new Error('Skill installation snapshot changed');
    return { request, manifest, files };
  }

  async prepare(processor: Processor, signal: AbortSignal) {
    const { request, manifest } = await this.load(processor);
    await request.update({ workflowExecutionId: processor.execution.id });
    const roles = await this.app.db
      .getRepository('rolesUsers')
      .find({ filter: { roleName: { $in: ['root', 'admin'] } } });
    const approverIds = [
      ...new Set(
        roles
          .map((role: Model) => Number(role.get('userId') ?? (role as unknown as { userId?: unknown }).userId))
          .filter((id: number) => Number.isSafeInteger(id) && id > 0),
      ),
    ];
    if (!approverIds.length) throw new Error('No administrator can approve skill installation');
    if (Object.keys(object(manifest.testInput)).length) {
      const test = await this.sandbox.execute({
        execId: `verify-${request.id}-${randomUUID()}`,
        language: manifest.skill.language,
        code: renderSkillTemplate(manifest.skill.codeTemplate, object(manifest.testInput)),
        inputArgs: object(manifest.testInput),
        skillDir: this.packages.getSkillPath(request.packageKey),
        timeoutSeconds: Math.min(manifest.skill.timeoutSeconds, 30),
        maxOutputSizeMb: Math.min(manifest.skill.maxOutputSizeMb, 10),
        signal,
      });
      if (!test.success) throw new Error('Generated skill smoke test failed');
    }
    signal.throwIfAborted();
    return { requestId: request.id, approverIds, fingerprint: request.fingerprint, name: manifest.skill.name };
  }

  async publish(processor: Processor) {
    const { request, manifest } = await this.load(processor);
    return this.app.lockManager.runExclusive(
      `skill-hub:install:${manifest.skill.name}`,
      async () => {
        const tasks = await this.app.db.getRepository('workflowManualTasks').find({
          filter: {
            executionId: processor.execution.id,
            workflowId: request.workflowId,
            status: JOB_STATUS.RESOLVED,
          },
        });
        let approved = false;
        for (const task of tasks) {
          const node = await this.app.db.getRepository('flow_nodes').findOne({ filterByTk: task.nodeId });
          const job = await this.app.db.getRepository('jobs').findOne({ filterByTk: task.jobId });
          const result = object(task.result);
          if (
            node?.key !== APPROVAL_NODE ||
            node.type !== 'manual' ||
            job?.status !== JOB_STATUS.RESOLVED ||
            result._ !== 'approve' ||
            object(result.install).fingerprint !== request.fingerprint
          )
            continue;
          const role = await this.app.db
            .getRepository('rolesUsers')
            .findOne({ filter: { userId: task.userId, roleName: { $in: ['root', 'admin'] } } });
          if (role) approved = true;
        }
        if (!approved) throw new Error('Exact skill installation approval is required');
        const repo = this.app.db.getRepository('skillDefinitions');
        return this.app.db.sequelize.transaction(async (transaction) => {
          const saved = await this.app.db
            .getRepository('skillInstallRequests')
            .findOne({ filterByTk: request.id, transaction, lock: transaction.LOCK.UPDATE });
          if (saved.installedSkillId) return { requestId: request.id, skillId: saved.installedSkillId };
          const execution = await this.app.db
            .getRepository('executions')
            .findOne({ filterByTk: processor.execution.id, transaction, lock: transaction.LOCK.UPDATE });
          if (execution?.status !== 0) throw new Error('Skill installation workflow is no longer active');
          const existing = await repo.findOne({
            filter: { name: manifest.skill.name },
            transaction,
            lock: transaction.LOCK.UPDATE,
          });
          if (definitionDigest(existing) !== request.expectedSkillDigest)
            throw new Error('Skill definition changed after installation was requested');
          const skill = manifest.skill;
          const values = {
            name: skill.name,
            title: skill.title || skill.name,
            description: skill.description || '',
            instructions: skill.instructions || '',
            language: skill.language,
            codeTemplate: skill.codeTemplate,
            inputSchema: stringifyJsonText(skill.inputSchema || { type: 'object', properties: {} }),
            packages: stringifyJsonText(skill.packages || [], []),
            timeoutSeconds: skill.timeoutSeconds,
            maxOutputSizeMb: skill.maxOutputSizeMb,
            enabled: skill.enabled !== false,
            toolScope: skill.toolScope === 'GENERAL' ? 'GENERAL' : 'CUSTOM',
            autoCall: skill.autoCall === true,
            storageType: 'local',
            pluginSource: null,
            registryPackageId: null,
            registryVersionId: null,
            fileId: null,
            storageUrl: `local://generated/${skill.name}`,
            approvedPackageKey: request.packageKey,
            interactionSchema: skill.interactionSchema ? stringifyJsonText(skill.interactionSchema) : null,
          };
          let installed: Model;
          if (existing) {
            await existing.update(values, { transaction });
            installed = existing;
          } else {
            const toolName = buildSkillToolName(skill.name);
            await assertSkillToolNameAvailable(this.app.db, toolName);
            installed = await repo.create({ values: { ...values, toolName }, transaction });
          }
          await saved.update({ installedSkillId: installed.get('id') }, { transaction });
          return { requestId: request.id, skillId: installed.get('id') };
        });
      },
      60_000,
    );
  }

  async cleanupOrphanSnapshots(graceMs = 10 * 60_000): Promise<number> {
    const skillsRoot = dirname(this.packages.getSkillPath('approved-00000000-0000-0000-0000-000000000000'));
    if (!existsSync(skillsRoot)) return 0;
    const candidates = readdirSync(skillsRoot).filter((name) => /^approved-[a-f0-9-]{36}$/.test(name));
    if (!candidates.length) return 0;

    const [definitions, openRequests] = await Promise.all([
      this.app.db.getRepository('skillDefinitions').find({ fields: ['approvedPackageKey'] }),
      this.app.db
        .getRepository('skillInstallRequests')
        .find({ filter: { workflowCompletedAt: null }, fields: ['packageKey'] }),
    ]);

    const referenced = new Set<string>();
    for (const def of definitions) {
      const key =
        def.get?.('approvedPackageKey') ?? (def as unknown as { approvedPackageKey?: unknown }).approvedPackageKey;
      if (typeof key === 'string' && key) referenced.add(key);
    }
    for (const req of openRequests) {
      const key = req.get?.('packageKey') ?? (req as unknown as { packageKey?: unknown }).packageKey;
      if (typeof key === 'string' && key) referenced.add(key);
    }

    const now = Date.now();
    let removed = 0;
    for (const candidate of candidates) {
      if (referenced.has(candidate)) continue;
      const target = this.packages.getSkillPath(candidate);
      try {
        const stat = statSync(target);
        if (!stat.isDirectory() || now - stat.mtimeMs < graceMs) continue;
        rmSync(target, { recursive: true, force: true });
        removed += 1;
      } catch {
        // Ignore concurrent deletion on shared storage.
      }
    }
    return removed;
  }
}
