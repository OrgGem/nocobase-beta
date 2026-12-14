// SPDX-License-Identifier: Apache-2.0

import { mockDatabase } from '@nocobase/database';
import { expect, it } from 'vitest';
import profiles from '../collections/user-memory-profiles';
import { ConversationExtractor } from '../services/conversation-extractor';
import { MemoryProfileService } from '../services/memory-profile.service';

it('persists a timestamp and UUID cursor and resumes a tied batch through the database', async () => {
  const db = mockDatabase();
  try {
    db.collection({ name: 'users', fields: [] });
    db.collection(profiles);
    db.collection({ name: 'aiEmployees', fields: [{ name: 'nickname', type: 'string' }] });
    const messages = db.collection({
      name: 'aiMessages',
      fields: [
        { name: 'messageId', type: 'integer' },
        { name: 'role', type: 'string' },
        { name: 'content', type: 'text' },
      ],
    });
    const conversations = db.collection({
      name: 'aiConversations',
      autoGenId: false,
      fields: [
        { name: 'sessionId', type: 'uuid', primaryKey: true },
        { name: 'userId', type: 'integer' },
        { name: 'aiEmployee', type: 'belongsTo', target: 'aiEmployees' },
        { name: 'messages', type: 'hasMany', target: 'aiMessages', sourceKey: 'sessionId', foreignKey: 'sessionId' },
      ],
    });
    await db.sync();
    const user = await db.getRepository('users').create({ values: {} });
    const ids = Array.from({ length: 51 }, (_, i) => '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'));
    const updatedAt = new Date('2025-01-01T00:00:00Z');
    await conversations.model.bulkCreate(ids.map((sessionId) => ({ sessionId, userId: user.id, updatedAt })));
    await messages.model.bulkCreate(
      ids.map((sessionId) => ({ sessionId, messageId: 1, role: 'user', content: sessionId })),
    );
    const extractor = new ConversationExtractor(db);
    const service = new MemoryProfileService(db);
    const first = await extractor.extract(user.id);
    expect(first.conversations).toHaveLength(50);
    expect(first.cursor).toEqual({ updatedAt: updatedAt.toISOString(), sessionId: ids[49] });
    await service.updateMemory(user.id, 'test', first.lastSessionId, [], first.cursor);
    const stored = await service.getOrCreate(user.id);
    const second = await extractor.extract(user.id, stored.lastSyncedAt, 50, stored.metadata.conversationCursor);
    expect(second.conversations.map((c) => c.sessionId)).toEqual([ids[50]]);
    await service.updateMemory(user.id, '', null);
    expect((await service.getOrCreate(user.id)).metadata.conversationCursor).toBeNull();
  } finally {
    await db.close();
  }
}, 60000);
