/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { uid } from '@nocobase/utils';
import type { Application } from '@nocobase/server';
import { CLUSTER_SYNC_CHANNEL } from '../../shared/constants';

export interface ClusterSyncScope {
  collections?: boolean;
  collectionNames?: string[];
  workflows?: boolean;
  uiSchemas?: boolean;
  flowModels?: boolean;
}

interface CollectionRepositoryLike {
  load?: (options?: { filter?: Record<string, unknown>; skipExist?: boolean }) => Promise<void>;
}

interface ClusterSyncMessage {
  senderId: string;
  scope: ClusterSyncScope;
}

interface PubSubManagerLike {
  subscribe?: (channel: string, callback: (message: unknown) => Promise<void> | void) => Promise<void> | void;
  unsubscribe?: (channel: string, callback?: (message: unknown) => Promise<void> | void) => Promise<void> | void;
  publish?: (channel: string, message: unknown) => Promise<void> | void;
}

interface CacheHolderLike {
  cache?: {
    reset?: () => Promise<void> | void;
  };
}

interface CollectionManagerLike {
  reload?: () => Promise<void>;
}

interface WorkflowPluginLike {
  toggle?: (workflow: unknown, enable?: boolean) => Promise<void>;
}

export class ClusterSyncService {
  private readonly nodeId = uid();
  private handler?: (message: unknown) => Promise<void>;

  constructor(private readonly app: Application) {}

  async start(): Promise<void> {
    const pubSub = (this.app as unknown as { pubSubManager?: PubSubManagerLike }).pubSubManager;
    if (!pubSub?.subscribe || this.handler) {
      return;
    }
    this.handler = async (raw: unknown) => {
      if (!raw || typeof raw !== 'object') {
        return;
      }
      const msg = raw as Partial<ClusterSyncMessage>;
      if (!msg.scope || msg.senderId === this.nodeId) {
        return;
      }
      await this.reloadLocal(msg.scope);
    };
    await pubSub.subscribe(CLUSTER_SYNC_CHANNEL, this.handler);
  }

  async stop(): Promise<void> {
    const pubSub = (this.app as unknown as { pubSubManager?: PubSubManagerLike }).pubSubManager;
    if (pubSub?.unsubscribe && this.handler) {
      try {
        await pubSub.unsubscribe(CLUSTER_SYNC_CHANNEL, this.handler);
      } catch {
        // Ignore pubsub teardown errors during shutdown
      }
    }
    this.handler = undefined;
  }

  async reloadLocal(scope: ClusterSyncScope, options?: { skipCollections?: boolean }): Promise<void> {
    const appWithManagers = this.app as unknown as {
      collectionManager?: CollectionManagerLike;
    };

    if (scope.collections && !options?.skipCollections) {
      try {
        const collectionsRepo = this.app.db.getRepository('collections') as unknown as
          | CollectionRepositoryLike
          | undefined;
        if (typeof collectionsRepo?.load === 'function') {
          await collectionsRepo.load(
            scope.collectionNames && scope.collectionNames.length > 0
              ? { filter: { name: { $in: scope.collectionNames } } }
              : undefined,
          );
        } else if (appWithManagers.collectionManager?.reload) {
          await appWithManagers.collectionManager.reload();
        }
      } catch (err) {
        this.app.logger?.warn?.('[plugin-migration-manager] collection runtime reload failed', { error: String(err) });
      }
    }

    if (scope.uiSchemas) {
      try {
        const uiRepo = this.app.db.getRepository('uiSchemas') as unknown as CacheHolderLike | undefined;
        await uiRepo?.cache?.reset?.();
      } catch {
        // uiSchemas plugin optional in headless tests
      }
    }

    if (scope.flowModels) {
      try {
        const flowRepo = this.app.db.getRepository('flowModels') as unknown as CacheHolderLike | undefined;
        await flowRepo?.cache?.reset?.();
      } catch {
        // flowModels plugin optional in headless tests
      }
    }

    if (scope.workflows) {
      try {
        const wfPlugin = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as unknown as
          | WorkflowPluginLike
          | undefined;
        if (wfPlugin?.toggle) {
          const wfRepo = this.app.db.getRepository('workflows');
          const enabledFlows = await wfRepo.find({ filter: { current: true, enabled: true } });
          for (const wf of enabledFlows) {
            await wfPlugin.toggle(wf, true);
          }
        }
      } catch {
        // Workflow plugin optional
      }
    }
  }

  async reloadAndBroadcast(scope: ClusterSyncScope, options?: { skipLocalCollections?: boolean }): Promise<void> {
    await this.reloadLocal(scope, { skipCollections: options?.skipLocalCollections });
    const pubSub = (this.app as unknown as { pubSubManager?: PubSubManagerLike }).pubSubManager;
    if (pubSub?.publish) {
      try {
        await pubSub.publish(CLUSTER_SYNC_CHANNEL, {
          senderId: this.nodeId,
          scope,
        } satisfies ClusterSyncMessage);
      } catch (err) {
        this.app.logger?.warn?.('[plugin-migration-manager] pubSub broadcast failed', { error: String(err) });
      }
    }
  }
}
