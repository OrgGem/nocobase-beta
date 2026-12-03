/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createClient } from 'redis';
import { IPubSubAdapter, PubSubCallback } from '@nocobase/server';

export class RedisPubSubAdapter implements IPubSubAdapter {
  private publisher: ReturnType<typeof createClient>;
  private subscriber: ReturnType<typeof createClient>;
  private connected = false;
  // Map of channel to set of callbacks
  private subscriptions = new Map<string, Set<PubSubCallback>>();

  constructor(
    private url: string,
    private logger?: any,
    private app?: { pubSubManager?: unknown },
  ) {
    this.publisher = createClient({ url: this.url });
    this.subscriber = createClient({ url: this.url });

    this.publisher.on('error', (err) => {
      this.logger?.error(`[RedisPubSubAdapter] Publisher error: ${err.message}`);
    });
    this.subscriber.on('error', (err) => {
      this.logger?.error(`[RedisPubSubAdapter] Subscriber error: ${err.message}`);
    });
  }

  isConnected() {
    return this.connected && this.publisher.isReady && this.subscriber.isReady;
  }

  private isSuperseded(): boolean {
    const activeAdapter = (this.app?.pubSubManager as { adapter?: unknown } | undefined)?.adapter;
    return Boolean(activeAdapter && activeAdapter !== this);
  }

  async connect() {
    if (this.connected || this.isSuperseded()) return;

    try {
      await Promise.all([this.publisher.connect(), this.subscriber.connect()]);
      this.connected = true;
      this.logger?.info('[RedisPubSubAdapter] Successfully connected to Redis PubSub');
    } catch (error: any) {
      this.connected = false;
      this.logger?.error(`[RedisPubSubAdapter] Connection failed: ${error.message}`);
      throw error;
    }
  }

  async close() {
    this.connected = false;
    this.subscriptions.clear();
    const openClients = [this.subscriber, this.publisher].filter((client) => client.isOpen);
    await Promise.allSettled(
      openClients.map((client) =>
        client.quit().catch(() => {
          if (client.isOpen) client.destroy();
        }),
      ),
    );
    if (openClients.length > 0) {
      this.logger?.info('[RedisPubSubAdapter] Connection closed');
    }
  }

  async subscribe(channel: string, callback: PubSubCallback) {
    if (this.isSuperseded()) return;
    let callbacks = this.subscriptions.get(channel);

    if (!callbacks) {
      callbacks = new Set<PubSubCallback>();
      this.subscriptions.set(channel, callbacks);

      // First subscriber to this channel, so register with Redis
      try {
        await this.subscriber.subscribe(channel, (message, ch) => {
          // Dispatch to all registered callbacks
          const cbs = this.subscriptions.get(ch);
          if (cbs) {
            // Core's pub-sub handler wrapper is async, so a sync try/catch would miss its rejections and Node would
            // crash on the unhandled rejection; route both sync throws and rejections through one catch.
            const logError = (err: unknown) => {
              const reason = err instanceof Error ? err.message : String(err);
              this.logger?.error(`[RedisPubSubAdapter] Callback error on channel ${ch}: ${reason}`);
            };
            Array.from(cbs).forEach((cb) => {
              try {
                Promise.resolve(cb(message)).catch(logError);
              } catch (err: unknown) {
                logError(err);
              }
            });
          }
        });
      } catch (err: any) {
        this.logger?.error(`[RedisPubSubAdapter] Subscribe error on channel ${channel}: ${err.message}`);
        this.subscriptions.delete(channel);
        throw err;
      }
    }

    callbacks.add(callback);
  }

  async unsubscribe(channel: string, callback: PubSubCallback) {
    const callbacks = this.subscriptions.get(channel);
    if (!callbacks) return;

    callbacks.delete(callback);

    // If no more callbacks listen to this channel, unsubscribe from Redis
    if (callbacks.size === 0) {
      this.subscriptions.delete(channel);
      try {
        await this.subscriber.unsubscribe(channel);
      } catch (err: any) {
        this.logger?.error(`[RedisPubSubAdapter] Unsubscribe error on channel ${channel}: ${err.message}`);
        throw err;
      }
    }
  }

  async publish(channel: string, message: string) {
    if (!this.isConnected()) throw new Error('Redis PubSub adapter is not connected');
    try {
      await this.publisher.publish(channel, message);
    } catch (err: any) {
      this.logger?.error(`[RedisPubSubAdapter] Publish error on channel ${channel}: ${err.message}`);
      throw err;
    }
  }
}
