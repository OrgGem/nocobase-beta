/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Application } from '@nocobase/server';
import { CHANNELS } from '../../../shared/constants';
import type { MigrationBundle, TransportArtifactMeta, TransportConfig } from '../../../shared/types';
import { ExternalStorageTransportService } from './ExternalStorageTransportService';
import { GitTransportService } from './GitTransportService';
import { LocalTransportService } from './LocalTransportService';

export class MigrationTransportManager {
  readonly local: LocalTransportService;
  readonly externalStorage: ExternalStorageTransportService;
  readonly git: GitTransportService;

  constructor(app: Application, baseStorageDir?: string) {
    this.local = new LocalTransportService(baseStorageDir);
    this.externalStorage = new ExternalStorageTransportService(app);
    this.git = new GitTransportService(app);
  }

  async saveToTransport(bundle: MigrationBundle, config: TransportConfig): Promise<TransportArtifactMeta> {
    if (config.channel === CHANNELS.local) {
      const { meta } = await this.local.saveBundle(bundle, config.local);
      return meta;
    }
    if (config.channel === CHANNELS.externalStorage) {
      if (!config.externalStorage) {
        throw new Error('externalStorage target configuration is required');
      }
      return await this.externalStorage.saveBundle(bundle, config.externalStorage);
    }
    if (config.channel === CHANNELS.git) {
      if (!config.git) {
        throw new Error('git target configuration is required');
      }
      return await this.git.saveBundle(bundle, config.git);
    }
    throw new Error(`Unsupported migration transport channel: ${String(config.channel)}`);
  }

  async loadFromTransport(config: TransportConfig): Promise<MigrationBundle> {
    if (config.channel === CHANNELS.local) {
      const filename = config.local?.filename;
      if (!filename) {
        throw new Error('local.filename is required to load bundle from local archive');
      }
      return await this.local.loadBundleFromArchive(filename);
    }
    if (config.channel === CHANNELS.externalStorage) {
      if (!config.externalStorage) {
        throw new Error('externalStorage source configuration is required');
      }
      return await this.externalStorage.loadBundle(config.externalStorage);
    }
    if (config.channel === CHANNELS.git) {
      if (!config.git) {
        throw new Error('git source configuration is required');
      }
      return await this.git.loadBundle(config.git);
    }
    throw new Error(`Unsupported migration transport channel: ${String(config.channel)}`);
  }
}
