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

import type { Application } from '@nocobase/server';
import { vi } from 'vitest';

const commands: string[][] = [];
const commandClients: unknown[] = [];
const streamEntries = new Map<string, unknown[]>();

class FakeRedisClient {
  isOpen = false;
  isReady = false;

  on() {
    return this;
  }

  async connect() {
    this.isOpen = true;
    this.isReady = true;
  }

  async quit() {
    this.isOpen = false;
    this.isReady = false;
  }

  destroy() {
    this.isOpen = false;
    this.isReady = false;
  }

  async sendCommand(command: string[]) {
    if (!this.isOpen) throw new Error('client is closed');
    commands.push(command);
    commandClients.push(this);
    if (command[0] === 'XGROUP') return 'OK';
    if (command[0] === 'XADD') {
      const streamKey = command[1];
      const messageField = command.indexOf('message');
      if (!streamKey.endsWith(':dlq') && messageField >= 0) {
        const bucket = streamEntries.get(streamKey) || [];
        bucket.push(['1-0', ['message', command[messageField + 1]]]);
        streamEntries.set(streamKey, bucket);
      }
      return '1-0';
    }
    if (command[0] === 'XAUTOCLAIM') return ['0-0', []];
    if (command[0] === 'XREADGROUP') {
      const streamKey = command[command.length - 2];
      const bucket = streamEntries.get(streamKey);
      if (!bucket || bucket.length === 0) return null;
      return [[streamKey, [bucket.shift()]]];
    }
    if (command[0] === 'XACK') return 1;
    if (command[0] === 'XCLAIM') return ['1-0'];
    return null;
  }
}

vi.mock('redis', () => ({
  createClient: () => new FakeRedisClient(),
}));

import { RedisEventQueueAdapter } from '../adapters/redis-event-queue-adapter';

const app = {
  name: 'main',
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
} as unknown as Application;

describe('RedisEventQueueAdapter', () => {
  beforeEach(() => {
    commands.length = 0;
    commandClients.length = 0;
    streamEntries.clear();
  });

  it('acknowledges a stream message only after processing succeeds', async () => {
    const processed = vi.fn();
    let resolveProcessed: (() => void) | undefined;
    const processedSignal = new Promise<void>((resolve) => {
      resolveProcessed = resolve;
    });
    const adapter = new RedisEventQueueAdapter({ app, url: 'redis://test' });
    adapter.subscribe('main.workflow:process', {
      idle: () => true,
      process: async (message) => {
        processed(message);
        resolveProcessed?.();
      },
    });

    await adapter.connect();
    await adapter.publish('main.workflow:process', { executionId: 42 });
    await processedSignal;
    await vi.waitFor(() => {
      expect(commands.some((command) => command[0] === 'XACK')).toBe(true);
    });
    await adapter.close();

    expect(processed).toHaveBeenCalledWith({ executionId: 42 });
    expect(commands.some((command) => command[0] === 'XADD')).toBe(true);
    expect(commands.some((command) => command[0] === 'LPOP')).toBe(false);
  });

  it('runs blocking reads on a per-channel connection separate from publish/ack', async () => {
    const seenA = vi.fn();
    const seenB = vi.fn();
    const adapter = new RedisEventQueueAdapter({ app, url: 'redis://test' });
    adapter.subscribe('main.a', {
      idle: () => true,
      process: async (msg) => {
        seenA(msg);
      },
    });
    adapter.subscribe('main.b', {
      idle: () => true,
      process: async (msg) => {
        seenB(msg);
      },
    });
    expect(adapter.getConsumerState('main.b')).toBe('unverified');

    const clientsFor = (name: string, channel?: string) =>
      new Set(
        commands
          .map((command, index) => ({ command, client: commandClients[index] }))
          .filter(
            ({ command }) => command[0] === name && (!channel || command.includes(`nocobase:event-queue:${channel}`)),
          )
          .map(({ client }) => client),
      );

    await adapter.connect();
    await adapter.publish('main.a', { ok: true });
    await vi.waitFor(() => {
      expect(seenA).toHaveBeenCalledWith({ ok: true });
      expect(clientsFor('XREADGROUP', 'main.a').size).toBe(1);
      expect(clientsFor('XREADGROUP', 'main.b').size).toBe(1);
      expect(adapter.getConsumerState('main.b')).toBe('receiving');
    });
    adapter.unsubscribe('main.b');
    expect(adapter.getConsumerState('main.b')).toBe('stopped');
    await adapter.close();
    expect(adapter.getConsumerState('main.b')).toBe('unverified');

    expect(seenB).not.toHaveBeenCalled();
    const publishClients = clientsFor('XADD');
    const readerA = clientsFor('XREADGROUP', 'main.a');
    const readerB = clientsFor('XREADGROUP', 'main.b');

    expect([...readerA][0]).not.toBe([...readerB][0]);
    for (const client of [...readerA, ...readerB]) {
      expect(publishClients.has(client)).toBe(false);
    }
  });

  it('closes the channel reader once the channel is unsubscribed', async () => {
    const adapter = new RedisEventQueueAdapter({ app, url: 'redis://test' });
    adapter.subscribe('main.c', { idle: () => true, process: async () => undefined, interval: 5 });
    await adapter.connect();

    let reader: FakeRedisClient | undefined;
    await vi.waitFor(() => {
      const readIndex = commands.findIndex((command) => command[0] === 'XREADGROUP');
      expect(readIndex).toBeGreaterThanOrEqual(0);
      reader = commandClients[readIndex] as FakeRedisClient;
    });
    expect(reader?.isOpen).toBe(true);

    adapter.unsubscribe('main.c');
    await vi.waitFor(() => {
      expect(reader?.isOpen).toBe(false);
    });
    await adapter.close();
  });
});
