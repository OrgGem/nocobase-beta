/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import Application from '@nocobase/server';
import { existsSync, rmSync, statSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { renderSkillTemplate } from '../services/skill-template';
import { snapshotPackage, type ExecuteOptions, type ExecutionResult } from '../services/WorkflowSandboxRunner';
import { FileManager } from '../../services/FileManager';
import { SkillRepositoryService } from '../../services/SkillRepositoryService';
import { spilledText } from '../../services/harness-runtime-policy';
import { createHash } from 'crypto';
import { parseJsonLike, parseJsonText, stringifyJsonText } from '../utils/json-fields';
import {
  registryNodeEntrypoint,
  registryNodeWrapper,
  validateRegistryNodePackage,
} from '../services/registry-node-package';

/**
 * Lightweight abort controller compatible with the SandboxRunner signal interface.
 * Worker-side: subscribes to PubSub abort channel and triggers signal.
 */
class TaskAbortController {
  private listeners: Array<() => void> = [];
  private _aborted = false;

  get aborted() {
    return this._aborted;
  }

  get signal() {
    return {
      addEventListener: (_event: string, listener: () => void) => {
        if (this._aborted) {
          listener();
        } else {
          this.listeners.push(listener);
        }
      },
    };
  }

  abort() {
    if (this._aborted) return;
    this._aborted = true;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // ignore
      }
    }
    this.listeners = [];
  }
}

export class SkillExecutionTask {
  constructor(
    private execution: any,
    private sandboxRunner: { execute(options: ExecuteOptions): Promise<ExecutionResult> },
    private fileManager: FileManager,
    private skillRepoService: SkillRepositoryService,
    private app: Application,
    private requestInstallation?: (execId: string) => Promise<string | null>,
  ) {}

  async run(signal?: AbortSignal) {
    const skill = this.execution.get('skillSnapshot') || this.execution.get('skill') || this.execution.skill;
    const execId = String(this.execution.get('id'));
    const workerId = String(this.execution.get('workerId') || '');
    if (this.execution.get('status') !== 'running' || !workerId) {
      (this as any).app.logger.warn(`[skill-hub] Task ${execId}: refused execution without an active worker claim.`);
      return;
    }

    // Set up abort controller — listens for cancel from main server via PubSub
    const abortController = new TaskAbortController();
    const abortFromWorkflow = () => abortController.abort();
    signal?.addEventListener('abort', abortFromWorkflow, { once: true });
    if (signal?.aborted) abortFromWorkflow();
    const abortChannel = `skill-hub.abort.${execId}`;
    const abortCallback = async () => {
      (this as any).app.logger.info(`[skill-hub] Task ${execId}: received abort signal`);
      abortController.abort();
    };
    const configuredHeartbeat = Number.parseInt(process.env.SKILL_HUB_HEARTBEAT_INTERVAL_MS || '', 10);
    const heartbeatIntervalMs =
      Number.isFinite(configuredHeartbeat) && configuredHeartbeat > 0 ? configuredHeartbeat : 10000;
    const heartbeat = setInterval(() => {
      this.updateIfOwned(execId, workerId, { heartbeatAt: new Date() })
        .then((updated) => {
          if (!updated) {
            (this as any).app.logger.warn(`[skill-hub] Task ${execId}: worker claim was lost; aborting stale worker.`);
            abortController.abort();
          }
        })
        .catch((error: unknown) => {
          (this as any).app.logger.warn(`[skill-hub] Task ${execId}: heartbeat update failed`, {
            error: error instanceof Error ? error : new Error(String(error)),
          });
        });
    }, heartbeatIntervalMs);
    heartbeat.unref?.();

    try {
      // Subscribe to abort channel before starting execution
      await (this as any).app.pubSubManager.subscribe(abortChannel, abortCallback);

      // Render code template with input args
      const inputArgs = parseJsonText(this.execution.get('inputArgs'), {});
      const storageType = skill.get ? skill.get('storageType') : skill.storageType;

      let rawCodeTemplate = skill.get ? skill.get('codeTemplate') : skill.codeTemplate;
      let language = skill.get ? skill.get('language') : skill.language;
      let timeoutSeconds = skill.get ? skill.get('timeoutSeconds') : skill.timeoutSeconds;
      let maxOutputSizeMb = skill.get ? skill.get('maxOutputSizeMb') : skill.maxOutputSizeMb;
      const skillName = skill.get ? skill.get('name') : skill.name;
      const workDir = this.fileManager.createExecDir(execId);
      let skillDir: string | undefined;
      const packageKey = (skill.get ? skill.get('approvedPackageKey') : skill.approvedPackageKey) || skillName;
      if (packageKey !== skillName && !existsSync(this.skillRepoService.getSkillPath(packageKey)))
        throw new Error('Approved skill package is unavailable on this worker');

      if (storageType === 'plugin') {
        const pluginSkillName = (skill.get ? skill.get('pluginSource') : skill.pluginSource) || skillName;
        const orchestratorPlugin = (this as any).app.pm.get('plugin-agent-orchestrator') as any;
        const skillHub = orchestratorPlugin?.skillHub;
        let pluginTemplate =
          typeof skillHub?.resolveSkillTemplate === 'function'
            ? skillHub.resolveSkillTemplate(pluginSkillName)
            : skillHub?.skillTemplates?.get(pluginSkillName);

        // Fallback: discover dynamically if not cached (e.g. executed in worker before UI was loaded)
        if (!pluginTemplate && skillHub) {
          const allPlugins = (this as any).app.pm.getPlugins();
          for (const [, pInstance] of allPlugins) {
            if (typeof (pInstance as any).getSkillTemplates === 'function') {
              const pluginSkills = (pInstance as any).getSkillTemplates();
              if (Array.isArray(pluginSkills)) {
                for (const s of pluginSkills) {
                  if (s.name === pluginSkillName) {
                    pluginTemplate =
                      typeof skillHub?.hydrateSkillTemplate === 'function'
                        ? skillHub.hydrateSkillTemplate(pInstance.name, s)
                        : { ...s, pluginSource: s.name, pluginName: pInstance.name };
                    skillHub.skillTemplates.set(s.name, pluginTemplate);
                    break;
                  }
                }
              }
            }
            if (pluginTemplate) break;
          }
        }

        if (pluginTemplate) {
          rawCodeTemplate = pluginTemplate.codeTemplate;
          language = pluginTemplate.language;
          if (pluginTemplate.timeoutSeconds) timeoutSeconds = pluginTemplate.timeoutSeconds;
          if (pluginTemplate.maxOutputSizeMb) maxOutputSizeMb = pluginTemplate.maxOutputSizeMb;
          const packageRoot = pluginTemplate.skillPackage?.rootDir;
          if (packageRoot) {
            const mountMode = pluginTemplate.skillPackage?.mountMode || 'reference';
            if (mountMode === 'copy') {
              skillDir = resolve(workDir, 'skill');
              snapshotPackage(packageRoot);
              this.skillRepoService.copyDirectoryTo(packageRoot, skillDir);
            } else {
              skillDir = packageRoot;
            }
          }
        } else {
          throw new Error(`Plugin skill "${pluginSkillName}" not found. Is the parent plugin enabled?`);
        }
      }

      // Harness-derived overrides resolved when the execution was queued. They cap (never widen)
      // the skill's own limits, so a permissive skill cannot outrun a restrictive harness.
      const runtimePolicy = parseJsonLike(
        this.execution.get ? this.execution.get('runtimePolicy') : this.execution.runtimePolicy,
        {},
      ) as Record<string, unknown>;
      if (typeof runtimePolicy?.timeoutSeconds === 'number' && runtimePolicy.timeoutSeconds > 0) {
        timeoutSeconds = Math.min(Number(timeoutSeconds) || 60, runtimePolicy.timeoutSeconds);
      }
      const spillMaxInlineBytes =
        typeof runtimePolicy?.spillMaxInlineBytes === 'number' && runtimePolicy.spillMaxInlineBytes > 0
          ? runtimePolicy.spillMaxInlineBytes
          : null;

      if (!rawCodeTemplate) {
        throw new Error(
          `Skill "${skillName}" has no codeTemplate. Add a code file, inline codeTemplate, or bind it to an installed plugin skill.`,
        );
      }

      const registryPackageId = skill.get ? skill.get('registryPackageId') : skill.registryPackageId;
      const registryNode = storageType !== 'plugin' && language === 'node' && !!registryPackageId;
      const translateRegistryError = (message: string) =>
        this.app.i18n?.t?.(message, { ns: 'plugin-agent-orchestrator' }) || message;
      const entrypoint = registryNode ? registryNodeEntrypoint(rawCodeTemplate, translateRegistryError) : null;
      if (storageType !== 'plugin') {
        skillDir = resolve(workDir, 'skill');
      }

      const code = entrypoint ? registryNodeWrapper(entrypoint) : renderSkillTemplate(rawCodeTemplate, inputArgs);
      const skillDigest = createHash('sha256').update(code, 'utf8').digest('hex');
      if (!(await this.updateIfOwned(execId, workerId, { executedCode: code, skillDigest }))) {
        abortController.abort();
        return;
      }

      // Load package whitelist for import validation
      let packageWhitelist: string[] = [];
      try {
        const workerConfig = await (this as any).app.db.getRepository('skillWorkerConfigs').findOne();
        if (workerConfig) {
          const wl = parseJsonText(
            workerConfig.get ? workerConfig.get('packageWhitelist') : workerConfig.packageWhitelist,
            { python: [], node: [], apt: [] },
          );
          if (wl) {
            packageWhitelist = (language === 'node' ? wl.node : wl.python) || [];
          }
        }
      } catch {
        // Skip whitelist validation if config not available
      }

      // Pre-hydrate execution workspace with package contents (multi-file support)
      const fileId = skill.get ? skill.get('fileId') : skill.fileId;

      // In multi-node setups, local cache might be missing on this specific worker node. Re-download from S3 if needed.
      if (!require('fs').existsSync(this.skillRepoService.getSkillPath(packageKey)) && fileId) {
        const fmPlugin = (this as any).app.pm.get('@nocobase/plugin-file-manager') as any;
        const attachment = await (this as any).app.db.getRepository('attachments').findOne({ filter: { id: fileId } });
        if (fmPlugin && attachment) {
          const rawStorageId = attachment.get('storageId') || attachment.storageId;
          let matchedKey = null;
          if (rawStorageId) {
            const strId = String(rawStorageId);
            for (const key of fmPlugin.storagesCache.keys()) {
              if (String(key) === strId) {
                matchedKey = key;
                break;
              }
            }
          }

          const attachmentObj = typeof attachment.toJSON === 'function' ? attachment.toJSON() : { ...attachment };
          if (matchedKey !== null) {
            attachmentObj.storageId = matchedKey;
          }

          try {
            const streamData = await fmPlugin.getFileStream(attachmentObj);
            if (streamData?.stream) {
              const tempZipPath = require('path').resolve(require('os').tmpdir(), `skill_${Date.now()}_exec.zip`);
              await new Promise((resolve, reject) => {
                const writeStream = require('fs').createWriteStream(tempZipPath);
                streamData.stream.pipe(writeStream);
                writeStream.on('finish', resolve);
                writeStream.on('error', reject);
                streamData.stream.on('error', reject);
              });
              await this.skillRepoService.extractSkillPackage(skillName, tempZipPath);
              require('fs').unlinkSync(tempZipPath);
              (this as any).app.logger.info(
                `[skill-hub] Task ${execId}: Auto-restored skill package ${skillName} from S3/Storage`,
              );
            }
          } catch (fetchErr) {
            (this as any).app.logger.warn(
              `[skill-hub] Task ${execId}: Failed to fetch skill package ${skillName} from storage`,
              { error: fetchErr },
            );
          }
        }
      }

      if ((storageType !== 'plugin' || registryNode) && !skillDir) {
        throw new Error(translateRegistryError('Skill package directory is unavailable.'));
      }
      if (storageType !== 'plugin' && skillDir) {
        if (entrypoint) {
          if (resolve(skillDir) !== resolve(workDir, 'skill')) throw new Error('Invalid skill package snapshot path.');
          rmSync(skillDir, { recursive: true, force: true });
        }
        snapshotPackage(this.skillRepoService.getSkillPath(packageKey));
        this.skillRepoService.copySkillPackageTo(packageKey, skillDir);
      }

      if (registryNode && skillDir) {
        validateRegistryNodePackage(code, workDir, skillDir, packageWhitelist, translateRegistryError);
      }

      const result = await this.sandboxRunner.execute({
        language,
        code,
        execId,
        timeoutSeconds: timeoutSeconds || 60,
        maxOutputSizeMb: maxOutputSizeMb || 50,
        skillDir,
        packageSnapshotDir: entrypoint ? skillDir : undefined,
        inputArgs,
        signal: abortController.signal,
        packageWhitelist,
        onProgress: (progress) => {
          // Worker → PubSub → Main Server → runtime.writer → SSE → Client
          (this as any).app.pubSubManager.publish(`skill-hub.progress.${execId}`, progress);
        },
      });

      if (result.success) {
        const manifest = this.fileManager.getOutputFilePath(execId, 'skill-hub-install.json');
        if (manifest && !this.requestInstallation)
          throw new Error('Skill installation approval workflow is unavailable');
        const installMessage = manifest ? await this.requestInstallation?.(execId) : null;
        if (installMessage) {
          result.stdout = [result.stdout, installMessage].filter(Boolean).join('\n');
        }
      }

      // Determine final status
      let status: string;
      if (result.canceled) {
        status = 'canceled';
      } else if (result.timedOut) {
        status = 'timeout';
      } else {
        status = result.success ? 'succeeded' : 'failed';
      }

      // Spill oversized stdout: the full text moves to the execution's output directory (served
      // by the existing download endpoint) and the inline result becomes a head/tail preview, so
      // one huge output cannot blow up the model's context.
      if (spillMaxInlineBytes && typeof result.stdout === 'string') {
        const spillName = 'stdout-full.txt';
        const spillPath = resolve(this.fileManager.getOutputDir(execId), spillName);
        const locator = `/api/skillHub:download?execId=${execId}&f=${Buffer.from(spillName).toString('base64url')}`;
        const replaced = spilledText(result.stdout, spillMaxInlineBytes, locator);
        if (replaced) {
          try {
            writeFileSync(spillPath, result.stdout, 'utf8');
            result.stdout = replaced;
            result.files = [
              ...(result.files || []),
              { name: spillName, size: statSync(spillPath).size, mimeType: 'text/plain' },
            ];
          } catch (spillError) {
            // Best effort like dsh: a spill failure keeps the original inline output rather
            // than turning a successful execution into an error.
            (this as any).app.logger.warn(`[skill-hub] Task ${execId}: stdout spill failed`, {
              error: spillError,
            });
          }
        }
      }

      const completed = await this.updateIfOwned(execId, workerId, {
        status,
        stdout: result.stdout,
        stderr: result.stderr,
        outputFiles: stringifyJsonText(result.files, []),
        durationMs: result.durationMs,
      });
      if (!completed) {
        (this as any).app.logger.warn(
          `[skill-hub] Task ${execId}: discarded result from a worker that lost its claim.`,
        );
        return;
      }

      // Notify main server: task completed
      await (this as any).app.pubSubManager.publish(`skill-hub.done.${execId}`, {
        status,
        stdout: result.stdout?.slice(0, 3000),
        stderr: result.stderr?.slice(0, 1000),
        files: result.files,
        durationMs: result.durationMs,
      });

      // Log execution metrics
      (this as any).app.logger.info(
        `[skill-hub] Execution ${execId} ${status}: ` +
          `skill=${skill.get ? skill.get('name') : skill.name}, ` +
          `language=${language}, ` +
          `duration=${result.durationMs}ms, ` +
          `files=${result.files.length}, ` +
          `outputSize=${this.fileManager.getTotalOutputSize(execId)}bytes`,
      );
    } catch (error) {
      let errorMessage = error instanceof Error ? error.message : String(error);
      errorMessage = this.app.i18n?.t?.(errorMessage, { ns: 'plugin-agent-orchestrator' }) || errorMessage;

      const failed = await this.updateIfOwned(execId, workerId, {
        status: 'failed',
        stderr: errorMessage,
      });
      if (!failed) {
        (this as any).app.logger.warn(`[skill-hub] Task ${execId}: discarded error from a worker that lost its claim.`);
        return;
      }

      await (this as any).app.pubSubManager.publish(`skill-hub.done.${execId}`, {
        status: 'failed',
        stderr: errorMessage,
        files: [],
        durationMs: 0,
      });

      (this as any).app.logger.error(`[skill-hub] Execution ${execId} error: ${errorMessage}`);
    } finally {
      clearInterval(heartbeat);
      signal?.removeEventListener('abort', abortFromWorkflow);
      // Always cleanup abort subscription
      try {
        await (this as any).app.pubSubManager.unsubscribe(abortChannel, abortCallback);
      } catch {
        // ignore cleanup errors
      }
    }
  }

  private async updateIfOwned(execId: string, workerId: string, values: Record<string, unknown>): Promise<boolean> {
    const model = (this as any).app.db.getModel('skillExecutions');
    const [affected] = await model.update(values, {
      where: {
        id: execId,
        status: 'running',
        workerId,
      },
    });
    return affected > 0;
  }
}
