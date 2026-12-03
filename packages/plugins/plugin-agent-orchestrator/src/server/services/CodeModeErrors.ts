// SPDX-License-Identifier: Apache-2.0
import { NoPermissionError } from '@nocobase/acl';
// Only fixed messages cross the sandbox/LLM boundary; native exception text may contain query data or credentials.
export const CODE_ERRORS = {
  CODE_MODE_CONSENT_REQUIRED: 'Code Mode consent is required for this conversation.',
  CODE_MODE_PERMISSION_DENIED: 'Code Mode read permission denied.',
  CODE_MODE_PERMISSION_CHANGED: 'Code Mode permission changed.',
  CODE_MODE_TOOL_DENIED: 'Code Mode tool is not allowed.',
  CODE_MODE_INVALID_ARGUMENTS: 'Code Mode arguments do not match the tool schema.',
  CODE_MODE_READER_FAILED: 'Code Mode reader rejected the request.',
  CODE_MODE_INVALID_RESULT: 'Code Mode reader returned an unsupported result format.',
  CODE_MODE_LIMIT_EXCEEDED: 'Code Mode limit exceeded. Reduce calls or returned data.',
  CODE_MODE_CANCELED: 'Code Mode was cancelled.',
  CODE_MODE_AUDIT_FAILED: 'Code Mode audit is unavailable.',
  CODE_MODE_MISSING_RETURN: 'Code Mode must explicitly return a JSON result; console.log is not a result.',
  CODE_MODE_INVALID_CODE: 'Code Mode expects a JavaScript function body with await and an explicit return.',
  CODE_MODE_RUNTIME_ERROR: 'Code Mode JavaScript failed. Check the documented result types and arguments.',
  CODE_MODE_UNAWAITED_CALLS: 'Code Mode has unfinished calls. Await every tool call before returning.',
  CODE_MODE_EXECUTION_FAILED: 'Code Mode execution failed.',
  CODE_MODE_READ_EVIDENCE_REQUIRED:
    'No reader was called. Execute a read with an available tools method and return a result computed from its response.',
} as const;
export type CodeErrorCode = keyof typeof CODE_ERRORS;

export class CodeModeError extends Error {
  constructor(readonly code: CodeErrorCode) {
    super(CODE_ERRORS[code]);
  }
}

export function codeError(error: unknown, fallback: CodeErrorCode = 'CODE_MODE_EXECUTION_FAILED'): CodeModeError {
  if (error instanceof NoPermissionError) return new CodeModeError('CODE_MODE_PERMISSION_DENIED');
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return new CodeModeError(
    typeof code === 'string' && Object.hasOwn(CODE_ERRORS, code) ? (code as CodeErrorCode) : fallback,
  );
}
