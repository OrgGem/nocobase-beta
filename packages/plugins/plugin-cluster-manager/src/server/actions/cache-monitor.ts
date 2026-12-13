/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Context } from '@nocobase/actions';
import { getRedis } from '../utils/redis';

interface CacheStoreConfig {
  store?: string;
}

interface CacheInstanceLike {
  prefix?: string;
}

interface CacheManagerLike {
  defaultStore?: string;
  storeTypes?: Map<string, CacheStoreConfig>;
  caches?: Map<string, CacheInstanceLike>;
  flushAll(): Promise<void>;
}

export const cacheMonitorActions = {
  /**
   * GET /clusterManagerCacheMgr:stores
   * List all registered cache stores and their config
   */
  async stores(ctx: Context, next: () => Promise<void>) {
    const cm = ctx.app.cacheManager as unknown as CacheManagerLike | undefined;
    if (!cm) {
      ctx.throw(503, 'Cache manager is not available');
    }

    const stores: Array<{ name: string; type: string; isDefault: boolean }> = [];

    if (cm.storeTypes) {
      for (const [name, config] of cm.storeTypes.entries()) {
        const storeType = config.store === 'memory' ? 'memory' : 'redis';
        stores.push({
          name,
          type: storeType,
          isDefault: name === cm.defaultStore,
        });
      }
    }

    ctx.body = { data: stores, meta: { count: stores.length, defaultStore: cm.defaultStore } };
    await next();
  },

  /**
   * GET /clusterManagerCacheMgr:caches
   * List all created named caches
   */
  async caches(ctx: Context, next: () => Promise<void>) {
    const cm = ctx.app.cacheManager as unknown as CacheManagerLike | undefined;
    if (!cm) {
      ctx.throw(503, 'Cache manager is not available');
    }

    const caches: Array<{ name: string; prefix: string | null }> = [];
    if (cm.caches) {
      for (const [name, cache] of cm.caches.entries()) {
        caches.push({
          name,
          prefix: cache.prefix || null,
        });
      }
    }

    ctx.body = { data: caches, meta: { count: caches.length } };
    await next();
  },

  /**
   * GET /clusterManagerCacheMgr:redisMemory
   * Get Redis memory usage for cache keys
   */
  async redisMemory(ctx: Context, next: () => Promise<void>) {
    const redis = getRedis(ctx);
    if (!redis) {
      ctx.body = { available: false };
      await next();
      return;
    }

    try {
      const info = await redis.sendCommand(['INFO', 'memory']);
      const lines = String(info).split(/\r?\n/);
      const memInfo: Record<string, string> = {};
      for (const line of lines) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          memInfo[line.slice(0, idx)] = line.slice(idx + 1).trim();
        }
      }

      const dbSize = await redis.sendCommand(['DBSIZE']);

      ctx.body = {
        available: true,
        usedMemory: memInfo.used_memory_human,
        usedMemoryBytes: Number(memInfo.used_memory || 0),
        totalKeys: Number(dbSize) || 0,
      };
    } catch (error: unknown) {
      ctx.body = { available: false, error: error instanceof Error ? error.message : String(error) };
    }
    await next();
  },

  /**
   * POST /clusterManagerCacheMgr:flushAll
   * Flush all caches via CacheManager
   */
  async flushAll(ctx: Context, next: () => Promise<void>) {
    const cm = ctx.app.cacheManager as unknown as CacheManagerLike | undefined;
    if (!cm) {
      ctx.throw(503, 'Cache manager is not available');
    }

    const user = ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.id || 'unknown';
    ctx.app.logger.warn(`[cluster-manager] Flushing all caches by user ${user}`);

    await cm.flushAll();

    ctx.body = { success: true };
    await next();
  },
};
