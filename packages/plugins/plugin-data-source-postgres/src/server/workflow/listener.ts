/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Client, type ClientConfig } from 'pg';
import { POSTGRES_CHANNEL } from '../../constants';

// LISTEN belongs to one PostgreSQL session. Never return this connection to the ORM pool.
export class PostgresListener {
  private client?: Client;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryDelay = 1000;
  private closing = Promise.resolve();

  constructor(
    private readonly config: ClientConfig,
    private readonly onPayload: (payload: string) => void,
    private readonly onError: (error: Error) => void,
  ) {}

  start(): void {
    if (!this.client && !this.retryTimer) this.listen();
  }

  stop(): Promise<void> {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retryDelay = 1000;
    this.disconnect();
    return this.closing;
  }

  private async listen() {
    let client: Client;
    try {
      client = new Client({
        application_name: 'nocobase-postgres-notify',
        connectionTimeoutMillis: 10_000,
        query_timeout: 10_000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 30_000,
        ...this.config,
      });
      this.client = client;
      client.on('error', (error) => this.retry(client, error));
      client.on('end', () => this.retry(client, new Error('PostgreSQL LISTEN session ended')));
      client.on('notification', async ({ channel, payload }) => {
        if (client !== this.client || channel !== POSTGRES_CHANNEL || !payload) return;
        try {
          await this.onPayload(payload);
        } catch (error) {
          this.onError(error);
        }
      });
      await client.connect();
      if (client !== this.client) return;
      await client.query(`LISTEN ${POSTGRES_CHANNEL}`);
      if (client === this.client) this.retryDelay = 1000;
    } catch (error) {
      this.retry(client, error);
    }
  }

  private retry(client: Client, error: Error) {
    // An error, a failed query and an end event can all describe the same disconnect.
    if (client !== this.client) return;
    this.disconnect();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.start();
    }, this.retryDelay);
    this.retryTimer.unref();
    this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
    this.onError(error);
  }

  private disconnect() {
    const client = this.client;
    if (!client) return;
    this.client = undefined;
    client.removeAllListeners('notification');
    this.closing = this.close(client);
  }

  private async close(client: Client) {
    // An idle session may never receive a FIN if the network disappeared.
    const timeout = setTimeout(() => client.connection.stream.destroy(), 1000);
    timeout.unref();
    try {
      await client.end();
    } catch (error) {
      this.onError(error);
    } finally {
      clearTimeout(timeout);
    }
  }
}
