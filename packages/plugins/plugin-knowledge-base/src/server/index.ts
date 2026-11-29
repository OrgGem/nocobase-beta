// SPDX-License-Identifier: Apache-2.0

// @ts-ignore
import { name } from '../../package.json';
export { default } from './plugin';
export {
  RUNS,
  VectorizationWorkflowService,
  StaleVectorization,
  VectorizationBusy,
} from './services/vectorization-workflow';
export type { Stage, Summary, VectorizationRun } from './services/vectorization-workflow';
export { PluginKnowledgeBaseServer } from './plugin';
export const namespace = name;

// Public extension API types — import these in dependent plugins
export type { RagSearchStrategy, RagSearchResult, RagSearchOptions } from './providers/external-rag';
export {
  E5_HTTP_RAG_PROVIDER,
  EXTERNAL_HTTP_RAG_PROVIDER,
  EXTERNAL_RAG_KB_TYPE,
  OPENAI_COMPATIBLE_RAG_PROVIDER,
} from './providers/external-rag';
export type { KnowledgeSearchOptions, KnowledgeSearchResult } from './services/knowledge-search';

// Session Context API — cross-agent collaboration (Tier 1 ephemeral context)
export { SessionContextService } from './services/session-context';
export type { ContextScope, SetOptions, KeyInfo } from './services/session-context';

export { canReadKnowledgeBase, resolveAccessContext } from './utils/access';
