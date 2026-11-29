/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { RunnerConfig } from './runner-client';

// Skill Hub has a larger, file-based contract than the interactive browser tool.
export const SKILL_LIMIT = 50 * 1024 * 1024;
export const SKILL_WIRE_LIMIT = 72 * 1024 * 1024;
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

export function validateSkillFiles(value: unknown, maxBytes = SKILL_LIMIT): SkillFile[] {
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
    )
      throw new Error('Invalid skill file');
    const key = name.toLowerCase();
    if (names.has(key)) throw new Error('Duplicate skill file');
    names.add(key);
    total += Buffer.byteLength(base64, 'base64');
    if (total > maxBytes) throw new Error('Skill files exceed the size limit');
    return { name, base64 };
  });
}

export async function executeSkillRemote(
  request: SkillRequest,
  config: RunnerConfig,
  signal?: AbortSignal,
): Promise<SkillResult> {
  if (
    !['python', 'node'].includes(request.language) ||
    typeof request.code !== 'string' ||
    !request.code.trim() ||
    request.code.length > 1_000_000 ||
    JSON.stringify(request.inputArgs).length > 4_000_000 ||
    !Number.isFinite(request.timeoutSeconds) ||
    request.timeoutSeconds <= 0 ||
    request.timeoutSeconds > 600 ||
    !Number.isFinite(request.maxOutputSizeMb) ||
    request.maxOutputSizeMb <= 0 ||
    request.maxOutputSizeMb > 50
  )
    throw new Error('Invalid skill request');
  const files = validateSkillFiles(request.files);
  if (!config.url || !config.token) throw new Error('Sandbox runner is not configured');
  const url = new URL(config.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Invalid sandbox runner URL');
  url.pathname = url.pathname.replace(/\/$/, '') + '/v1/skill';
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, request.timeoutSeconds * 1000 + 30_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, files }),
    });
    if (!response.ok || !response.body) throw new Error('Sandbox runner request failed');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > SKILL_WIRE_LIMIT) throw new Error('Invalid skill result');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    const result: Partial<SkillResult> = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (
      typeof result.success !== 'boolean' ||
      typeof result.stdout !== 'string' ||
      result.stdout.length > 16000 ||
      typeof result.stderr !== 'string' ||
      result.stderr.length > 16000 ||
      typeof result.durationMs !== 'number' ||
      !Number.isFinite(result.durationMs) ||
      result.durationMs < 0 ||
      (result.timedOut !== undefined && typeof result.timedOut !== 'boolean')
    )
      throw new Error('Invalid skill result');
    return { ...result, files: validateSkillFiles(result.files, request.maxOutputSizeMb * 1024 * 1024) } as SkillResult;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
