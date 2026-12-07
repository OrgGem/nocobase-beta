/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

#!/usr/bin/env node
import { resolveRunnerConfig } from '../config';
import { runPlaywrightOrchestrator } from '../orchestrator';

async function main(): Promise<void> {
  const config = resolveRunnerConfig();
  const summary = await runPlaywrightOrchestrator(config);
  console.log(
    `[nb-playwright-runner] Done: total=${summary.totalCases} passed=${summary.passedCases} failed=${summary.failedCases} flaky=${summary.flakyCases} skipped=${summary.skippedCases} callback=${String(summary.callbackSubmitted)} exit=${summary.processExitCode}`,
  );
  process.exitCode = summary.processExitCode;
}

main().catch((error) => {
  console.error('[nb-playwright-runner] Unhandled fatal error:', error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
