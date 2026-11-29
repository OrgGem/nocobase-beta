/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ToolsOptions } from '@nocobase/ai';
import { z } from 'zod';
import { LIMITS, NS, TOOL, record } from '../shared/protocol';

export const browserTool: ToolsOptions = {
  scope: 'GENERAL',
  execution: 'frontend',
  defaultPermission: 'ASK',
  introduction: {
    title: `{{t("Run Python in browser", { ns: "${NS}" })}}`,
    about: `{{t("Run MicroPython in the current browser tab", { ns: "${NS}" })}}`,
  },
  definition: {
    name: TOOL,
    description:
      'Execute MicroPython WASM in the current user browser, with a fresh interpreter per call. ' +
      'Use input for the supplied JSON value; assign a JSON-serializable value to result and print for logs. ' +
      'Use from nb import emit_file; emit_file("report.csv", text_or_bytes) to offer local file downloads. ' +
      'Supports MicroPython standard modules such as json, math, re, collections. No pandas, pip, CPython packages, ' +
      'DOM, NocoBase API, credentials or external network. Files are temporary in this tab, not uploaded. ' +
      'Maximum 30 seconds, 64K code, 256K input, 64K JSON result, 10 files (1MB each, 2MB total). ' +
      'This tool requires an open browser. For scheduled/background tasks or full Python/Node.js dependencies, ' +
      'use an administrator-configured workflow containing the AI Sandbox node. Never claim a browser result is server-verified.',
    schema: z.object({
      code: z.string().min(1).max(LIMITS.code),
      input: z.unknown().optional(),
      timeoutMs: z.number().int().min(100).max(30_000).optional(),
    }),
  },
  invoke: async (ctx, _args: unknown, runtime) => {
    const values = record(ctx.action.params.values);
    const results = Array.isArray(values.toolCallResults) ? values.toolCallResults : [];
    const entry = results.map(record).find((item) => item.id === runtime.toolCallId);
    const result = record(entry?.result);
    if (
      !['success', 'error'].includes(String(result.status)) ||
      typeof result.content !== 'string' ||
      result.content.length > 300_000
    ) {
      return { status: 'error', content: ctx.t('No browser execution result was returned', { ns: NS }) };
    }
    // Client results are untrusted tool output, never evidence of server-side validation or authorization.
    return { status: result.status, content: result.content };
  },
};
