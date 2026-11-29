// SPDX-License-Identifier: Apache-2.0

import type Application from '@nocobase/server';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import type { FileManager, OutputFileInfo } from '../../services/FileManager';

// Contract types and pure file validators matching sibling plugin `plugin-ai-sandbox` (accessed at runtime via `app.pm.get('plugin-ai-sandbox')` so `@nocobase/build` does not bundle the sibling plugin into `dist/node_modules`).
const SKILL_LIMIT = 50 * 1024 * 1024;

export type SkillFile = { name: string; base64: string };

export type SkillRequest = {
  language: 'python' | 'node';
  code: string;
  inputArgs: Record<string, unknown>;
  files: SkillFile[];
  timeoutSeconds: number;
  maxOutputSizeMb: number;
};

export type SkillResult = {
  success: boolean;
  stdout: string;
  stderr: string;
  files: SkillFile[];
  durationMs: number;
  timedOut?: boolean;
};

export function safeSkillPath(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= 240 &&
    name
      .split('/')
      .every(
        (part) =>
          !!part &&
          part !== '.' &&
          part !== '..' &&
          !/[\\<>:"|?*]/.test(part) &&
          !Array.from(part).some((char) => char.charCodeAt(0) < 32) &&
          !/[. ]$/.test(part) &&
          !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part),
      )
  );
}

function validateSkillFiles(value: unknown, maxBytes = SKILL_LIMIT): SkillFile[] {
  if (!Array.isArray(value) || value.length > 2000) throw new Error('Invalid skill files');
  let total = 0;
  const names = new Set<string>();
  return value.map((file: unknown) => {
    if (!file || typeof file !== 'object') throw new Error('Invalid skill file');
    const { name, base64 } = file as Partial<SkillFile>;
    if (
      !safeSkillPath(name) ||
      typeof base64 !== 'string' ||
      base64.length > Math.ceil(maxBytes / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
    ) {
      throw new Error('Invalid skill file');
    }
    const key = name.toLowerCase();
    if (names.has(key)) throw new Error('Duplicate skill file');
    names.add(key);
    total += Buffer.byteLength(base64, 'base64');
    if (total > maxBytes) throw new Error('Skill files exceed the size limit');
    return { name, base64 };
  });
}

export interface ProgressUpdate {
  percent: number;
  log: string;
}

export interface ExecuteOptions {
  language: 'node' | 'python';
  code: string;
  execId: string;
  timeoutSeconds?: number;
  maxOutputSizeMb?: number;
  onProgress?: (progress: ProgressUpdate) => void;
  signal?: { addEventListener(event: string, listener: () => void): void };
  packageWhitelist?: string[];
  skillDir?: string;
  packageSnapshotDir?: string;
  inputArgs?: Record<string, unknown>;
}

export interface ExecutionResult {
  success: boolean;
  stdout: string;
  stderr: string;
  files: OutputFileInfo[];
  durationMs: number;
  canceled?: boolean;
  timedOut?: boolean;
}

export const GUEST_ROOT = '/tmp/job';
export const GUEST_SKILL = `${GUEST_ROOT}/skill`;

export function snapshotPackage(directory: string): SkillFile[] {
  if (!existsSync(directory)) return [];
  if (lstatSync(directory).isSymbolicLink()) throw new Error('Skill package links are not supported');
  const files: SkillFile[] = [];
  let bytes = 0;
  let entries = 0;
  const walk = (root: string, prefix = '') => {
    for (const name of readdirSync(root).sort()) {
      if (['.git', '__pycache__'].includes(name) || name.endsWith('.pyc')) continue;
      const relative = prefix + name;
      if (++entries > 4000 || relative.split('/').length > 32) throw new Error('Skill package exceeds the size limit');
      if (!safeSkillPath(relative)) throw new Error('Invalid skill package path');
      const path = resolve(root, name);
      const info = lstatSync(path);
      if (info.isSymbolicLink()) throw new Error('Skill package links are not supported');
      if (info.isDirectory()) walk(path, relative + '/');
      else {
        if (!info.isFile()) throw new Error('Invalid skill package file');
        bytes += info.size;
        if (files.length >= 2000 || bytes > 50 * 1024 * 1024) throw new Error('Skill package exceeds the size limit');
        files.push({ name: relative, base64: readFileSync(path).toString('base64') });
      }
    }
  };
  walk(directory);
  return validateSkillFiles(files);
}

export function writeSkillFiles(directory: string, value: unknown) {
  const files = validateSkillFiles(value);
  mkdirSync(directory, { recursive: true });
  if (lstatSync(directory).isSymbolicLink()) throw new Error('Invalid skill output directory');
  const root = realpathSync(directory);
  for (const file of files) {
    const target = resolve(root, file.name);
    if (!target.startsWith(root + sep)) throw new Error('Invalid skill output path');
    let parent = dirname(target);
    while (parent !== root) {
      if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Invalid skill output path');
      parent = dirname(parent);
    }
    mkdirSync(dirname(target), { recursive: true });
    if (existsSync(target) && !lstatSync(target).isFile()) throw new Error('Invalid skill output path');
    writeFileSync(target, Buffer.from(file.base64, 'base64'), { flag: 'wx' });
  }
}

export class WorkflowSandboxRunner {
  constructor(
    private readonly app: Application,
    private readonly files: FileManager,
  ) {}

  async execute(options: ExecuteOptions): Promise<ExecutionResult> {
    const sandbox = this.app.pm.get('plugin-ai-sandbox') as unknown as
      | {
          runSkill(request: SkillRequest, signal?: AbortSignal): Promise<SkillResult>;
        }
      | undefined;
    if (!sandbox?.runSkill) throw new Error('AI Sandbox 0.2.0 or newer is required');
    const controller = new AbortController();
    options.signal?.addEventListener('abort', () => controller.abort());
    const started = Date.now();
    try {
      controller.signal.throwIfAborted();
      options.onProgress?.({
        percent: 20,
        log: String(this.app.i18n.t('Executing skill in workflow sandbox', { ns: 'plugin-agent-orchestrator' })),
      });
      const result = await sandbox.runSkill(
        {
          language: options.language,
          code: options.code,
          inputArgs: options.inputArgs ?? {},
          files: options.skillDir ? snapshotPackage(options.skillDir) : [],
          timeoutSeconds: options.timeoutSeconds ?? 60,
          maxOutputSizeMb: options.maxOutputSizeMb ?? 50,
        },
        controller.signal,
      );
      controller.signal.throwIfAborted();
      this.files.createExecDir(options.execId);
      writeSkillFiles(this.files.getOutputDir(options.execId), result.files);
      options.onProgress?.({
        percent: 100,
        log: String(this.app.i18n.t('Workflow sandbox completed', { ns: 'plugin-agent-orchestrator' })),
      });
      return { ...result, files: this.files.listOutputFiles(options.execId) };
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      return {
        success: false,
        stdout: '',
        stderr: 'Canceled by user',
        files: [],
        durationMs: Date.now() - started,
        canceled: true,
      };
    }
  }
}
