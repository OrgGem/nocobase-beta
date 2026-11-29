// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FileManager } from '../services/FileManager';
import { snapshotPackage, writeSkillFiles } from '../skill-hub/services/WorkflowSandboxRunner';
import { renderSkillTemplate } from '../skill-hub/services/skill-template';
import { digest } from '../skill-hub/services/SkillInstallService';

it('keeps nested artifacts downloadable without allowing sibling directory traversal', () => {
  const directory = mkdtempSync(join(tmpdir(), 'skill-files-'));
  try {
    const files = new FileManager(directory);
    files.createExecDir('1');
    writeSkillFiles(files.getOutputDir('1'), [
      { name: 'nested/report.txt', base64: Buffer.from('hello').toString('base64') },
    ]);
    mkdirSync(join(files.getExecDir('1'), 'output-secret'));
    writeFileSync(join(files.getExecDir('1'), 'output-secret', 'secret.txt'), 'private');
    expect(files.getOutputFilePath('1', '../output-secret/secret.txt')).toBeNull();
    expect(files.listOutputFiles('1')).toEqual([{ name: 'nested/report.txt', size: 5, mimeType: 'text/plain' }]);
    expect(files.getOutputFilePath('1', 'nested/report.txt')).toBeTruthy();
    expect(snapshotPackage(files.getOutputDir('1'))).toHaveLength(1);
    expect(() => writeSkillFiles(files.getOutputDir('1'), [{ name: '../escape', base64: '' }])).toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
it('preserves legacy template values and base64 with guest-only filesystem paths', () => {
  const value = 'Tiếng Việt "quoted"';
  expect(renderSkillTemplate('{{name}}|{{name_b64}}|{{inputFile}}|{{skillDir}}|{{outputDir}}', { name: value })).toBe(
    `${value}|${Buffer.from(value).toString('base64')}|/tmp/job/input.json|/tmp/job/skill|/tmp/job/output`,
  );
  expect(digest({ z: { b: 1, a: 2 }, a: 3 })).toBe(digest({ a: 3, z: { a: 2, b: 1 } }));
});
