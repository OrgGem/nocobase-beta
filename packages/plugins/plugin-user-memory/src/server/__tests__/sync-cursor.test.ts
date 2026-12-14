// SPDX-License-Identifier: Apache-2.0

import { afterEach, expect, it, vi } from 'vitest';
import { MemorySyncJob } from '../cron/memory-sync-job';
import { MemoryProfileService } from '../services/memory-profile.service';
import { MemorySynthesizer } from '../services/memory-synthesizer';
import type { ConversationCursor } from '../services/conversation-extractor';

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(size: number, content = (id: string) => id) {
  const original = new Date('2025-01-01T00:00:00.000Z');
  const conversations = Array.from({ length: size }, (_, i) => ({
    sessionId: String(i).padStart(3, '0'),
    createdAt: original,
    updatedAt: original,
  }));
  const profile = { enabled: true, status: 'idle', metadata: {} as { conversationCursor?: ConversationCursor } };
  const read = vi.fn(async ({ filter, limit, sort }) => {
    expect(sort).toEqual(['updatedAt', 'sessionId']);
    const since = filter.$or?.[0].updatedAt.$gt;
    const tie = filter.$or?.[1];
    return conversations
      .filter(
        (row) =>
          !since || row.updatedAt > since || (+row.updatedAt === +tie.updatedAt && row.sessionId > tie.sessionId.$gt),
      )
      .sort((a, b) => +a.updatedAt - +b.updatedAt || a.sessionId.localeCompare(b.sessionId))
      .slice(0, limit);
  });
  const db = {
    getRepository(name: string, id: string) {
      if (name === 'userMemoryProfiles')
        return {
          findOne: async () => profile,
          update: async ({ values }: { values: object }) => Object.assign(profile, values),
        };
      if (name === 'aiConversations') return { find: read };
      if (name === 'aiConversations.messages') return { find: async () => [{ role: 'user', content: content(id) }] };
      throw Error(name);
    },
  };
  vi.spyOn(MemoryProfileService.prototype, 'tryAcquireProcessingLock').mockResolvedValue(true);
  vi.spyOn(MemoryProfileService.prototype, 'logSync').mockImplementation(async () => undefined);
  const synth = vi
    .spyOn(MemorySynthesizer.prototype, 'synthesize')
    .mockResolvedValue({ success: true, content: 'updated memory' });
  const job = new MemorySyncJob({ db, logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn() } } as never);
  return { synth, profile, conversations, sync: (limit = 50) => job.syncUser(1, 'scheduled', limit, {}) };
}

it('resumes at the next ID on equal timestamps and picks up a concurrent edit', async () => {
  const { synth, profile, conversations, sync } = setup(51);
  synth.mockImplementationOnce(async () => {
    conversations[0].updatedAt = new Date('2025-02-01');
    return { success: true, content: 'first' };
  });
  expect(await sync()).toBe('processed');
  expect(profile.metadata.conversationCursor?.sessionId).toBe('049');
  expect(await sync()).toBe('processed');
  expect(synth.mock.calls[1][1]).toContain('User: 050');
  expect(synth.mock.calls[1][1]).toContain('User: 000');
  expect(await sync()).toBe('skipped');
});
it('advances over empty conversations and leaves a failed synthesis pending', async () => {
  const { synth, profile, sync } = setup(2, (id) => (id === '000' ? '' : id));
  expect(await sync(1)).toBe('skipped');
  synth.mockResolvedValueOnce({ success: false, content: '', error: 'temporary' });
  expect(await sync(1)).toBe('error');
  expect(profile.metadata.conversationCursor?.sessionId).toBe('000');
  expect(await sync(1)).toBe('processed');
  expect(profile.metadata.conversationCursor?.sessionId).toBe('001');
});
it('keeps conversations outside the prompt budget for the next sync', async () => {
  const { profile, sync } = setup(2, () => 'a'.repeat(20000));
  expect(await sync()).toBe('processed');
  expect(profile.metadata.conversationCursor?.sessionId).toBe('000');
  expect(await sync()).toBe('processed');
  expect(profile.metadata.conversationCursor?.sessionId).toBe('001');
});

it('preserves conversationCursor and lastSyncedAt on ad-hoc memory updates unless explicitly cleared', async () => {
  const originalSyncAt = new Date('2025-01-01T00:00:00.000Z');
  const cursor: ConversationCursor = { updatedAt: '2025-01-01T00:00:00.000Z', sessionId: '049' };
  const profile: Record<string, unknown> = {
    userId: 1,
    enabled: true,
    memoryContent: 'initial',
    memoryVersion: 1,
    lastSyncedAt: originalSyncAt,
    lastConversationSessionId: '049',
    status: 'idle',
    metadata: { conversationCursor: cursor, relatedSessions: [] },
  };
  const db = {
    getRepository: () => ({
      findOne: async () => profile,
      update: async ({ values }: { values: Record<string, unknown> }) => Object.assign(profile, values),
    }),
  };
  const service = new MemoryProfileService(db as never);
  await service.updateMemory(1, 'initial\n- fact', '049', undefined, cursor, { preserveLastSyncedAt: true });
  expect((profile.metadata as { conversationCursor?: ConversationCursor | null }).conversationCursor).toEqual(cursor);
  expect(profile.lastSyncedAt).toBe(originalSyncAt);

  await service.updateMemory(1, '', null);
  expect((profile.metadata as { conversationCursor?: ConversationCursor | null }).conversationCursor).toBeNull();
});
