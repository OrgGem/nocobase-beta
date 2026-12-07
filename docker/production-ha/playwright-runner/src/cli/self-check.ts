/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function collectSpecFiles(dirPath: string, baseDir: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSpecFiles(full, baseDir));
    } else if (/\.spec\.tsx?$/.test(entry.name)) {
      results.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return results.sort();
}

function runSelfCheck(): void {
  const projectRoot = path.resolve(__dirname, '..', '..');
  const buildInfoPath = path.join(projectRoot, 'build-info.json');
  const buildInfo = fs.existsSync(buildInfoPath)
    ? (JSON.parse(fs.readFileSync(buildInfoPath, 'utf8')) as Record<string, unknown>)
    : { name: 'nocobase-playwright-runner', mode: 'local-workspace' };

  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-pw-selfcheck-'));
  fs.writeFileSync(path.join(probeDir, 'ok.txt'), 'ok', 'utf8');
  fs.rmSync(probeDir, { recursive: true, force: true });

  const testsDir = path.join(projectRoot, 'tests');
  const bakedSpecFiles = collectSpecFiles(testsDir, projectRoot);
  if (bakedSpecFiles.length === 0) {
    throw new Error(`No pre-baked *.spec.ts files found under ${testsDir}`);
  }

  const cliCandidates = [
    path.join(projectRoot, 'node_modules', '@playwright', 'test', 'cli.js'),
    path.join(projectRoot, 'node_modules', 'playwright', 'cli.js'),
  ];
  const cliPath = cliCandidates.find((c) => fs.existsSync(c));
  if (!cliPath) {
    throw new Error('Playwright CLI (@playwright/test) is missing from node_modules');
  }

  const listProc = spawnSync(
    process.execPath,
    [cliPath, 'test', '--list', '--config', path.join(projectRoot, 'playwright.config.ts')],
    {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        CI: 'true',
      },
    },
  );

  if (listProc.status !== 0) {
    throw new Error(
      `Playwright spec list check failed (exit ${String(listProc.status)}):\n${listProc.stderr || listProc.stdout}`,
    );
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        buildInfo,
        nodeVersion: process.version,
        bakedSpecFiles,
        listedTestsSummary: listProc.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith('Total:'))
          .pop() ?? 'verified',
      },
      null,
      2,
    ),
  );
}

try {
  runSelfCheck();
} catch (error) {
  console.error('[nb-playwright-selfcheck] FAILED:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
