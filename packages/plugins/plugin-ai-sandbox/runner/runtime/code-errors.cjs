// Public diagnostic codes only. Never forward exception messages, stacks, code, or tool data.
const codes = new Set([
  'CODE_MODE_CONSENT_REQUIRED',
  'CODE_MODE_PERMISSION_DENIED',
  'CODE_MODE_PERMISSION_CHANGED',
  'CODE_MODE_TOOL_DENIED',
  'CODE_MODE_INVALID_ARGUMENTS',
  'CODE_MODE_READER_FAILED',
  'CODE_MODE_INVALID_RESULT',
  'CODE_MODE_LIMIT_EXCEEDED',
  'CODE_MODE_CANCELED',
  'CODE_MODE_AUDIT_FAILED',
  'CODE_MODE_MISSING_RETURN',
  'CODE_MODE_INVALID_CODE',
  'CODE_MODE_RUNTIME_ERROR',
  'CODE_MODE_UNAWAITED_CALLS',
  'CODE_MODE_EXECUTION_FAILED',
]);
const safeCode = (code, fallback = 'CODE_MODE_EXECUTION_FAILED') => (codes.has(code) ? code : fallback);
const codeFailure = (code) => Object.assign(new Error(safeCode(code)), { code: safeCode(code) });
module.exports = { safeCode, codeFailure };
