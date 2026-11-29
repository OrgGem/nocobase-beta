export const SKILL_WIRE_LIMIT = 72 * 1024 * 1024;

export function validateSkillJob(value) {
  if (
    !value ||
    !['python', 'node'].includes(value.language) ||
    typeof value.code !== 'string' ||
    !value.code.trim() ||
    value.code.length > 1000000 ||
    JSON.stringify(value.inputArgs ?? {}).length > 4000000 ||
    !Number.isFinite(value.timeoutSeconds) ||
    value.timeoutSeconds <= 0 ||
    value.timeoutSeconds > 600 ||
    !Number.isFinite(value.maxOutputSizeMb) ||
    value.maxOutputSizeMb <= 0 ||
    value.maxOutputSizeMb > 50 ||
    !Array.isArray(value.files) ||
    value.files.length > 2000
  )
    throw new Error('Invalid skill request');
  let bytes = 0;
  const names = new Set();
  const files = value.files.map((file) => {
    if (
      !file ||
      typeof file.name !== 'string' ||
      file.name.length > 240 ||
      !file.name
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
        ) ||
      typeof file.base64 !== 'string' ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.base64)
    )
      throw new Error('Invalid skill file');
    const key = file.name.toLowerCase();
    if (names.has(key)) throw new Error('Duplicate skill file');
    names.add(key);
    bytes += Buffer.byteLength(file.base64, 'base64');
    if (bytes > 50 * 1024 * 1024) throw new Error('Skill package is too large');
    return { name: file.name, base64: file.base64 };
  });
  return {
    mode: 'skill',
    language: value.language,
    code: value.code,
    inputArgs: value.inputArgs ?? {},
    files,
    timeoutSeconds: value.timeoutSeconds,
    timeoutMs: Math.ceil(value.timeoutSeconds * 1000),
    maxOutputSizeMb: value.maxOutputSizeMb,
  };
}
