/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { EventEmitter } from 'events';
import { type ClientConfig } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POSTGRES_CHANNEL } from '../../constants';
import { PostgresListener } from '../workflow/listener';

vi.mock('pg', () => ({
  Client: function Client(config: ClientConfig) {
    const client = createClient(config);
    clients.push(client);
    return client;
  },
}));

const clients: ReturnType<typeof createClient>[] = [];
const connect = vi.fn<[], Promise<void>>();
const query = vi.fn<[string], Promise<void>>();

function createClient(config: ClientConfig) {
  return Object.assign(new EventEmitter(), {
    config,
    connect,
    query,
    end: vi.fn<[], Promise<void>>().mockResolvedValue(undefined),
    connection: { stream: { destroy: vi.fn() } },
  });
}

describe('PostgresListener', () => {
  const onPayload = vi.fn();
  const onError = vi.fn();
  const notification = { channel: POSTGRES_CHANNEL, payload: '{"id":"42"}' };
  let listener: PostgresListener;

  beforeEach(() => {
    vi.useFakeTimers();
    listener = new PostgresListener({ database: 'external', ssl: true }, onPayload, onError);
  });

  afterEach(async () => {
    await listener.stop();
    vi.useRealTimers();
    vi.clearAllMocks();
    clients.length = 0;
  });

  it('owns one dedicated session and forwards only nonempty notifications on the configured channel', async () => {
    listener.start();
    listener.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(clients).toHaveLength(1);
    const [client] = clients;
    expect(client.config).toMatchObject({
      database: 'external',
      ssl: true,
      keepAlive: true,
      connectionTimeoutMillis: 10_000,
      query_timeout: 10_000,
    });
    expect(query).toHaveBeenCalledWith('LISTEN nocobase_changes');
    client.emit('notification', { ...notification, channel: 'another' });
    client.emit('notification', { channel: POSTGRES_CHANNEL });
    client.emit('notification', notification);
    await listener.stop();
    await listener.stop();
    client.emit('notification', notification);
    client.emit('end');
    expect(onPayload).toHaveBeenCalledTimes(1);
    expect(onPayload).toHaveBeenCalledWith(notification.payload);
    expect(client.end).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('backs off after connect and LISTEN failures and resets after a successful subscription', async () => {
    connect.mockRejectedValueOnce(new Error('connection refused'));
    query.mockRejectedValueOnce(new Error('LISTEN failed'));
    listener.start();
    await vi.advanceTimersByTimeAsync(999);
    expect(clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(3);
    const client = clients[2];
    client.emit('error', new Error('lost connection'));
    client.emit('end');
    listener.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(clients).toHaveLength(4);
    expect(onError).toHaveBeenCalledTimes(3);
    client.emit('error', new Error('late error'));
    client.emit('notification', notification);
    clients[3].emit('notification', notification);
    expect(onPayload).toHaveBeenCalledTimes(1);
    clients[3].emit('end');
    await listener.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clients).toHaveLength(4);
    for (const attempt of clients) expect(attempt.end).toHaveBeenCalledTimes(1);
  });

  it('discards a late connect after stop and restart', async () => {
    let finish: () => void;
    connect.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    listener.start();
    await listener.stop();
    listener.start();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(query).toHaveBeenCalledTimes(1);
    expect(clients[0].end).toHaveBeenCalledTimes(1);
    expect(clients[1].end).not.toHaveBeenCalled();
  });

  it('reports callback failures without reconnecting', async () => {
    const failure = new Error('dispatch rejected');
    onPayload.mockRejectedValueOnce(failure);
    listener.start();
    await vi.advanceTimersByTimeAsync(0);
    clients[0].emit('notification', notification);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onError).toHaveBeenCalledWith(failure);
    expect(clients).toHaveLength(1);
    expect(clients[0].end).not.toHaveBeenCalled();
  });

  it('destroys a stalled socket when closing', async () => {
    listener.start();
    await vi.advanceTimersByTimeAsync(0);
    const [client] = clients;
    client.end.mockImplementation(
      () => new Promise<void>((resolve) => client.connection.stream.destroy.mockImplementation(resolve)),
    );
    const closed = listener.stop();
    await vi.advanceTimersByTimeAsync(1000);
    await closed;
    expect(client.connection.stream.destroy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
