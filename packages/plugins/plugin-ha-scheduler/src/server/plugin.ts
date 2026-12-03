/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import { installCronPatch } from './cron-patch';
import { scheduleDistributedInterval } from './distributed-lock';

export class PluginHaSchedulerServer extends Plugin {
  readonly hotReloadMeta = {
    supported: true as const,
  };

  private uninstallCronPatch?: () => void;

  async beforeLoad() {
    if (process.env.HA_SCHEDULER_ENABLED === 'false') {
      this.log.info('[ha-scheduler] disabled by HA_SCHEDULER_ENABLED=false');
      return;
    }
    this.uninstallCronPatch = installCronPatch(this.app);
  }

  public scheduleDistributedInterval(
    key: string,
    task: () => Promise<void> | void,
    intervalMs: number,
    ttlMs?: number,
  ): NodeJS.Timeout {
    return scheduleDistributedInterval(this.app, key, task, intervalMs, ttlMs);
  }

  async afterDisable() {
    this.uninstallCronPatch?.();
    this.uninstallCronPatch = undefined;
  }

  async beforeStop() {
    this.uninstallCronPatch?.();
    this.uninstallCronPatch = undefined;
  }

  async beforeHotReload() {
    await this.beforeStop();
  }
}

export default PluginHaSchedulerServer;
