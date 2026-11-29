/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NS = 'plugin-ai-sandbox';
export const TOOL = 'sandbox_run_python_browser';
export const NODE = 'ai-sandbox';
export const LIMITS = { code: 64_000, input: 256_000, result: 64_000, log: 16_000, file: 1_000_000, files: 2_000_000 };

export type SandboxRequest = { code: string; input?: unknown; timeoutMs?: number };
export type Artifact = { name: string; base64: string };
export type SandboxResult = {
  ok: boolean;
  result: unknown;
  stdout: string;
  stderr: string;
  files: Artifact[];
  error?: string;
};

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function validateRequest(value: unknown, maxTimeout = 30_000): Required<SandboxRequest> {
  const data = record(value);
  if (typeof data.code !== 'string' || !data.code.trim() || data.code.length > LIMITS.code)
    throw new Error('Invalid sandbox code');
  const input = JSON.stringify(data.input ?? null);
  if (!input || input.length > LIMITS.input) throw new Error('Sandbox input is too large');
  const timeoutMs = data.timeoutMs ?? 10_000;
  if (!Number.isInteger(timeoutMs) || Number(timeoutMs) < 100 || Number(timeoutMs) > maxTimeout)
    throw new Error('Invalid sandbox timeout');
  return { code: data.code, input: JSON.parse(input), timeoutMs: Number(timeoutMs) };
}

export function validateResult(value: unknown): SandboxResult {
  const data = record(value);
  if (
    typeof data.ok !== 'boolean' ||
    typeof data.stdout !== 'string' ||
    data.stdout.length > LIMITS.log ||
    typeof data.stderr !== 'string' ||
    data.stderr.length > LIMITS.log ||
    !Array.isArray(data.files) ||
    data.files.length > 10 ||
    JSON.stringify(data.result ?? null).length > LIMITS.result
  )
    throw new Error('Invalid sandbox result');
  let bytes = 0;
  const names = new Set<string>();
  const files = data.files.map((value): Artifact => {
    const file = record(value);
    if (
      typeof file.name !== 'string' ||
      !/^[\w][\w. -]{0,99}$/.test(file.name) ||
      file.name.includes('..') ||
      names.has(file.name) ||
      typeof file.base64 !== 'string' ||
      file.base64.length > Math.ceil(LIMITS.file / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.base64)
    )
      throw new Error('Invalid sandbox file');
    const size = (file.base64.length / 4) * 3 - (file.base64.endsWith('==') ? 2 : file.base64.endsWith('=') ? 1 : 0);
    bytes += size;
    if (size > LIMITS.file || bytes > LIMITS.files) throw new Error('Sandbox files are too large');
    names.add(file.name);
    return { name: file.name, base64: file.base64 };
  });
  return {
    ok: data.ok,
    result: data.result ?? null,
    stdout: data.stdout,
    stderr: data.stderr,
    files,
    ...(typeof data.error === 'string' ? { error: data.error.slice(0, 2000) } : {}),
  };
}
