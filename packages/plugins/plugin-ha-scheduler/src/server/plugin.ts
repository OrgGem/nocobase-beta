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
    this.installPatch();
    this.app.on('beforeStart', this.installPatch);
    this.app.on('beforeStop', this.removePatch);
    this.app.on('beforeReload', this.detach);
  }

  private installPatch = () => {
    this.uninstallCronPatch ??= installCronPatch(this.app);
  };

  private removePatch = () => {
    this.uninstallCronPatch?.();
    this.uninstallCronPatch = undefined;
  };

  private detach = () => {
    this.removePatch();
    this.app.off('beforeStart', this.installPatch);
    this.app.off('beforeStop', this.removePatch);
    this.app.off('beforeReload', this.detach);
  };

  public scheduleDistributedInterval(
    key: string,
    task: () => Promise<void> | void,
    intervalMs: number,
    ttlMs?: number,
  ): NodeJS.Timeout {
    return scheduleDistributedInterval(this.app, key, task, intervalMs, ttlMs);
  }

  async afterDisable() {
    this.detach();
  }

  async beforeHotReload() {
    this.detach();
  }
}

export default PluginHaSchedulerServer;
