/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Application } from '@nocobase/server';
import type PluginKnowledgeBaseServer from '../plugin';

export const KB_DOCUMENT_VECTORIZE_QUEUE = 'knowledge-base:document-vectorize';
export type KnowledgeBaseDocumentQueueMessage = {
  documentId: string;
  reason: string;
  requestedById?: number | string | null;
};

/** Compatibility entry point for existing domain callers. New requests never publish to the event queue. */
export async function enqueueKnowledgeBaseDocument(
  plugin: PluginKnowledgeBaseServer,
  message: KnowledgeBaseDocumentQueueMessage,
) {
  return plugin.vectorizationWorkflow.request(String(message.documentId));
}

/** Drain messages left by older versions into the SQL outbox; never execute vectorization here. */
export function registerKnowledgeBaseDocumentQueue(plugin: PluginKnowledgeBaseServer) {
  plugin.app.eventQueue.subscribe(KB_DOCUMENT_VECTORIZE_QUEUE, {
    concurrency: 1,
    idle: () => plugin.app.serving(KB_DOCUMENT_VECTORIZE_QUEUE),
    process: async (message: KnowledgeBaseDocumentQueueMessage) => {
      if (message?.documentId) await enqueueKnowledgeBaseDocument(plugin, message);
    },
  });
}

export function unregisterKnowledgeBaseDocumentQueue(app: Application) {
  app.eventQueue.unsubscribe(KB_DOCUMENT_VECTORIZE_QUEUE);
}
