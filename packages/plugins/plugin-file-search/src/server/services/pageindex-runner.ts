/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Application } from '@nocobase/server';
import { spawn } from 'child_process';
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import type { FileSearchSettings } from '../types';

type ProcessResult = {
  stdout: string;
  stderr: string;
};

type RunnerPayload = Record<string, unknown>;

export class PageIndexRunnerService {
  constructor(private readonly app: Application) {}

  async healthCheck(settings: FileSearchSettings, env: NodeJS.ProcessEnv = {}) {
    try {
      await this.runProcess(
        settings.pageIndexPythonCommand,
        ['-c', 'from pageindex import PageIndexClient; print("ok")'],
        {
          timeoutMs: 30_000,
          env,
        },
      );
      return { ok: true, message: 'PageIndex is available.' };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  async indexFile(
    settings: FileSearchSettings,
    filePath: string,
    mode: 'pdf' | 'md',
    env: NodeJS.ProcessEnv = {},
    signal?: AbortSignal,
  ) {
    return this.runJson<{ doc_id: string; document?: unknown }>(
      settings,
      'index',
      {
        workspace: this.resolveWorkspace(settings.pageIndexWorkspace),
        file_path: filePath,
        mode,
        model: settings.indexModel,
        retrieve_model: settings.retrieveModel || settings.indexModel,
      },
      env,
      signal,
    );
  }

  async search(
    settings: FileSearchSettings,
    docIds: string[],
    query: string,
    limit: number,
    env: NodeJS.ProcessEnv = {},
    filenames: Record<string, string> = {},
  ) {
    return this.runJson<{
      results: Array<{
        doc_id: string;
        title?: string;
        snippet?: string;
        page?: number;
        node_id?: string;
        score?: number;
      }>;
    }>(
      settings,
      'search',
      {
        workspace: this.resolveWorkspace(settings.pageIndexWorkspace),
        doc_ids: docIds,
        filenames,
        query,
        limit,
        timeout_ms: settings.timeoutMs,
        retrieve_model: settings.retrieveModel || settings.indexModel,
      },
      env,
    );
  }

  private resolveWorkspace(value: string) {
    return path.isAbsolute(value) ? value : path.resolve(process.cwd(), value);
  }

  private resolveRunnerPath() {
    return path.resolve(__dirname, '..', 'runner', 'pageindex_runner.py');
  }

  private async runJson<T>(
    settings: FileSearchSettings,
    action: 'index' | 'search',
    payload: RunnerPayload,
    env: NodeJS.ProcessEnv,
    signal?: AbortSignal,
  ): Promise<T> {
    const payloadPath = path.join(
      os.tmpdir(),
      `nocobase-file-search-${Date.now()}-${randomBytes(6).toString('hex')}.json`,
    );
    await fsp.writeFile(payloadPath, JSON.stringify(payload), 'utf8');
    try {
      const result = await this.runProcess(
        settings.pageIndexPythonCommand,
        [this.resolveRunnerPath(), action, '--payload', payloadPath],
        {
          timeoutMs: settings.timeoutMs,
          env,
          signal,
        },
      );
      return JSON.parse(result.stdout) as T;
    } catch (error) {
      this.app.log?.error?.('[plugin-file-search] PageIndex runner failed', error);
      throw error;
    } finally {
      fsp.unlink(payloadPath).catch(() => undefined);
    }
  }

  private runProcess(
    command: string,
    args: string[],
    options: { timeoutMs: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal },
  ): Promise<ProcessResult> {
    options.signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;
      let timedOut = false;

      const child = spawn(command, args, {
        env: { ...process.env, ...(options.env || {}) },
        shell: false,
        windowsHide: true,
      });

      const onAbort = () => child.kill();
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) onAbort();
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, options.timeoutMs);

      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        fn();
      };

      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(Buffer.from(chunk)));
      child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(Buffer.from(chunk)));
      child.on('error', (error) => settle(() => reject(error)));
      child.on('close', (code, signal) => {
        const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
        const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
        if (options.signal?.aborted) {
          settle(() => reject(options.signal.reason));
          return;
        }
        if (timedOut) {
          settle(() => reject(new Error(`PageIndex runner timed out after ${options.timeoutMs}ms.`)));
          return;
        }
        if (code !== 0) {
          settle(() => reject(new Error(stderr || `PageIndex runner exited with ${signal || code}`)));
          return;
        }
        settle(() => resolve({ stdout, stderr }));
      });
    });
  }
}
