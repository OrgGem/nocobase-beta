// SPDX-License-Identifier: Apache-2.0

/**
 * ConversationExtractor — Reads and formats user chat history from aiConversations + aiMessages.
 *
 * This service queries conversations belonging to a specific user since a given timestamp,
 * extracts the human/AI message pairs, and formats them into a compact text representation
 * suitable for LLM summarization.
 */

import type { Database } from '@nocobase/database';

const PROMPT_LIMIT = 30000;

export interface ExtractedConversation {
  sessionId: string;
  aiEmployeeName: string;
  title: string;
  createdAt: Date;
  messages: ExtractedMessage[];
}

export interface ExtractedMessage {
  role: string;
  content: string;
}

export interface ConversationCursor {
  updatedAt: string;
  sessionId: string;
}

export interface ExtractionResult {
  cursor?: ConversationCursor;
  conversations: ExtractedConversation[];
  totalMessages: number;
  lastSessionId: string | null;
}

export interface RelatedSession {
  sessionId: string;
  title: string;
  updatedAt: string;
}

export class ConversationExtractor {
  constructor(private db: Database) {}

  /**
   * Extract conversations for a user since a given timestamp.
   * Returns formatted conversations with their messages.
   */
  async extract(
    userId: number,
    sinceDate?: Date,
    maxConversations = 50,
    cursor?: ConversationCursor,
  ): Promise<ExtractionResult> {
    const filter: Record<string, unknown> = { userId };
    if (cursor) {
      const updatedAt = new Date(cursor.updatedAt);
      filter.$or = [{ updatedAt: { $gt: updatedAt } }, { updatedAt, sessionId: { $gt: cursor.sessionId } }];
    } else if (sinceDate) {
      // Profiles from before cursor support and explicit memory clears use the last sync as their lower bound.
      filter.updatedAt = { $gt: sinceDate };
    }

    const conversations = await this.db.getRepository('aiConversations').find({
      filter,
      sort: ['updatedAt', 'sessionId'],
      limit: maxConversations,
      appends: ['aiEmployee'],
    });

    if (!conversations.length) {
      return { conversations: [], totalMessages: 0, lastSessionId: null };
    }

    const extracted: ExtractedConversation[] = [];
    let totalMessages = 0;
    let lastSessionId: string | null = null;

    let nextCursor: ConversationCursor | undefined;
    let remainingChars = PROMPT_LIMIT;

    for (const conv of conversations) {
      const current = {
        updatedAt: new Date(conv.updatedAt ?? conv.createdAt).toISOString(),
        sessionId: conv.sessionId,
      };
      const messages = await this.db.getRepository('aiConversations.messages', conv.sessionId).find({
        sort: ['messageId'],
        limit: 100, // Cap messages per conversation to prevent memory issues
        filter: {
          role: { $notIn: ['tool', 'system'] }, // Only human and AI messages, skip tool and system calls
        },
      });

      const extractedMessages: ExtractedMessage[] = messages
        .map((msg: any) => {
          const content = this.extractTextContent(msg.content);
          // Phase 4: Skip empty messages
          if (!content) return null;

          // Phase 4: For assistant messages, check if they appear to be primarily
          // KB/RAG sourced (metadata flag set by plugin-knowledge-base or plugin-ai).
          // We still include them but cap their length to limit KB content leakage
          // into the synthesis input. The synthesizer prompt also has strong rules
          // to not store KB-derived facts.
          if (msg.role !== 'user' && content.length > 500) {
            // Truncate long AI responses — these often contain KB-sourced paragraphs.
            // Keeping only the first ~300 chars preserves conversational context
            // (the question was about X) without including the full KB-sourced answer.
            return {
              role: msg.role,
              content: content.slice(0, 300) + '...[truncated]',
            };
          }

          return { role: msg.role, content };
        })
        .filter((m): m is ExtractedMessage => m !== null && m.content.length > 0);

      if (!extractedMessages.length) {
        nextCursor = current;
        continue;
      }

      const conversation: ExtractedConversation = {
        sessionId: conv.sessionId,
        aiEmployeeName: conv.aiEmployee?.nickname || conv.aiEmployeeUsername || 'AI',
        title: conv.title || 'Untitled',
        createdAt: conv.createdAt,
        messages: extractedMessages,
      };
      // Leave conversations outside the prompt budget for the next sync.
      const length = this.conversationText(conversation).length;
      if (extracted.length && length > remainingChars) break;
      remainingChars -= length;
      extracted.push(conversation);
      nextCursor = current;

      totalMessages += extractedMessages.length;
      lastSessionId = conv.sessionId;
    }

    return { conversations: extracted, totalMessages, lastSessionId, cursor: nextCursor };
  }

  private conversationText(conv: ExtractedConversation): string {
    const header = `\n--- Conversation: "${conv.title}" (with ${conv.aiEmployeeName}, ${
      conv.createdAt.toISOString().split('T')[0]
    }) ---\n`;
    return header + conv.messages.map((msg) => `${msg.role === 'user' ? 'User' : 'AI'}: ${msg.content}\n`).join('');
  }

  formatForSummarization(result: ExtractionResult, maxChars = PROMPT_LIMIT): string {
    return result.conversations
      .map((conv) => this.conversationText(conv))
      .join('')
      .slice(0, maxChars);
  }

  /**
   * Map extracted conversations to a compact list of related sessions,
   * suitable for storing in the profile metadata so the agent can point
   * the user back to relevant past conversations.
   */
  toRelatedSessions(result: ExtractionResult): RelatedSession[] {
    return result.conversations.map((conv) => ({
      sessionId: conv.sessionId,
      title: conv.title,
      updatedAt: conv.createdAt.toISOString(),
    }));
  }

  /**
   * Extract plain text from the jsonb content field.
   * aiMessages.content can be: string | { content: string } | { content: { content: string } }
   */
  private extractTextContent(content: any): string {
    if (!content) return '';
    if (typeof content === 'string') return content.trim();
    if (typeof content === 'object') {
      if (typeof content.content === 'string') return content.content.trim();
      if (content.content && typeof content.content === 'object') {
        if (typeof content.content.content === 'string') return content.content.content.trim();
      }
      if (typeof content.text === 'string') return content.text.trim();
    }
    return '';
  }
}
