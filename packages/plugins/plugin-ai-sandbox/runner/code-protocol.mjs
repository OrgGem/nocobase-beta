export function validateCodeJob(value) {
  if (
    !value ||
    value.type !== 'start' ||
    typeof value.code !== 'string' ||
    !value.code.trim() ||
    Buffer.byteLength(value.code) > 32768 ||
    !Number.isInteger(value.timeoutMs) ||
    value.timeoutMs < 1 ||
    value.timeoutMs > 30000 ||
    !Array.isArray(value.toolNames) ||
    !value.toolNames.length ||
    value.toolNames.length > 50 ||
    value.toolNames.some((name) => typeof name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(name))
  ) {
    throw new Error('Invalid Code Mode request');
  }
  return { code: value.code, toolNames: value.toolNames, timeoutMs: value.timeoutMs };
}
