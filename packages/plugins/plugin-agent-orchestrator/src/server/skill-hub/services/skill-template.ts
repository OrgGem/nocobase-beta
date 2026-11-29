// SPDX-License-Identifier: Apache-2.0

import { GUEST_ROOT, GUEST_SKILL } from './WorkflowSandboxRunner';

// Preserve legacy templates, but interpolate only guest paths. New skills should read SKILL_INPUT_FILE as JSON.
export function renderSkillTemplate(template: string, args: Record<string, unknown>): string {
  let code = template;
  for (const [key, value] of Object.entries(args)) {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    code = code.replaceAll(`{{${key}}}`, serialized);
    code = code.replaceAll(`{{${key}_b64}}`, Buffer.from(serialized, 'utf8').toString('base64'));
  }
  return code
    .replaceAll('{{outputDir}}', `${GUEST_ROOT}/output`)
    .replaceAll('{{skillDir}}', GUEST_SKILL)
    .replaceAll('{{inputFile}}', `${GUEST_ROOT}/input.json`);
}
