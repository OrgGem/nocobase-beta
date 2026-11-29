// SPDX-License-Identifier: Apache-2.0

import { resolve as resolvePath, sep } from 'path';
import { access, readFile, realpath } from 'fs/promises';
import { createHash } from 'crypto';
import type { Document } from '@langchain/core/documents';
import type PluginKnowledgeBaseServer from '../plugin';
import { DocumentTextSplitter } from './text-splitter';
import { createEmbeddingsForVectorStore } from './embedding-factory';
import type { DocPixieExtractor } from '../services/docpixie-extractor';
import { detectLanguage, getChunkSizeMultiplier, getSeparatorsForLanguage } from '../services/language-detect';
import { WebhookDispatcher } from '../services/webhook';
import type { IndexAttempt } from '../services/index-lifecycle';

export type SourceSnapshot = {
  id: string;
  filename?: string;
  textContent?: string;
  uploadedById?: string | number;
  meta?: Record<string, unknown>;
  file?: {
    id?: string;
    filename?: string;
    path?: string;
    url?: string;
    mimetype?: string;
    extname?: string;
    size?: number;
    storageId?: string;
    updatedAt?: string;
  };
  knowledgeBase: { id: string; useDocpixie?: boolean; deleteSourceFile?: boolean; accessLevel?: string };
};
export type ExtractedText = { rawText: string; docpixieDocumentId: number | null };

export function chunkId(revision: string, index: number): string {
  const hash = createHash('sha256').update(`${revision}:${index}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

// Domain operations only. Scheduling, retries and stage order belong to the native workflow.
export class VectorizationPipeline {
  constructor(
    private plugin: PluginKnowledgeBaseServer,
    private docpixieExtractor?: DocPixieExtractor,
  ) {}

  async extract(doc: SourceSnapshot): Promise<ExtractedText> {
    const { file, textContent, knowledgeBase } = doc;
    if (!file && !textContent) throw new Error('KB_SOURCE_MISSING');
    // 2. Get the text content — try DocPixie → plugin-ai loaders → raw fallback
    let rawText = '';
    let docpixieDocumentId: number | null = null;

    if (textContent) {
      // Direct text content (pasted text) — skip file parsing entirely
      rawText = textContent;
    } else {
      if (!file) throw new Error('KB_SOURCE_MISSING');
      // Resolve local file path (needed for both DocPixie and raw fallback)
      const resolvedPath = await this.resolveLocalPath(file);

      // ── DocPixie extraction (highest priority when enabled) ────────────────
      if (knowledgeBase.useDocpixie && this.docpixieExtractor?.isAvailable() && resolvedPath) {
        const filename = file.filename ?? doc.filename ?? 'document';
        const result = await this.docpixieExtractor.extractFromPath(
          resolvedPath,
          filename,
          doc.uploadedById == null ? undefined : Number(doc.uploadedById),
        );
        if (result) {
          rawText = result.text;
          docpixieDocumentId = result.documentId;
          this.plugin.app.logger.info(
            `[Vectorization] DocPixie extraction: doc="${filename}" docpixie_id=${result.documentId} chars=${result.text.length}`,
          );
        }
      }

      // ── plugin-ai DocumentLoaders fallback ────────────────────────────────
      if (!rawText) {
        const aiPlugin = this.plugin.aiPlugin;
        if (aiPlugin.documentLoaders?.cached) {
          const parseResult = await aiPlugin.documentLoaders.cached.load(file);
          if (!parseResult.supported) {
            throw new Error(`File type not supported: ${file.filename}`);
          }
          rawText = parseResult.text || '';
        } else if (resolvedPath) {
          // ── Raw bytes fallback ───────────────────────────────────────────
          try {
            await access(resolvedPath);
          } catch {
            throw new Error(`File not found at: ${resolvedPath}`);
          }
          rawText = await readFile(resolvedPath, 'utf-8');
        } else {
          throw new Error(`Cannot resolve file for: ${file.filename}`);
        }
      }
    }

    if (Buffer.byteLength(rawText, 'utf8') > 20 * 1024 * 1024) throw new Error('KB_SOURCE_TOO_LARGE');
    return { rawText, docpixieDocumentId };
  }

  async split(doc: SourceSnapshot, revision: string, extracted: ExtractedText): Promise<Document[]> {
    const { rawText, docpixieDocumentId } = extracted;
    const { file, knowledgeBase } = doc;
    const documentId = doc.id;
    if (!rawText.trim()) return [];
    const detectedLang = detectLanguage(rawText);
    const langMultiplier = getChunkSizeMultiplier(detectedLang);
    const effectiveOptions = {
      chunkSize: Math.round(1000 * langMultiplier),
      ...(getSeparatorsForLanguage(detectedLang) ? { separators: getSeparatorsForLanguage(detectedLang) } : {}),
    };
    const splitter = new DocumentTextSplitter(effectiveOptions);
    const chunks = await splitter.splitText(rawText, {
      knowledgeBaseId: knowledgeBase.id,
      knowledgeBaseOuterId: knowledgeBase.id,
      documentId,
      indexRevision: revision,
      source: file?.filename ?? doc.filename ?? 'pasted-text',
      // Permission metadata for vector-level filtering
      userId: doc.uploadedById ?? null,
      accessLevel: knowledgeBase.accessLevel ?? 'PUBLIC',
      // DocPixie reference for Stage 2 deep retrieval (null if not used)
      ...(docpixieDocumentId ? { docpixieDocumentId } : {}),
      // Detected content language for language-aware retrieval/filtering
      language: detectedLang,
    });

    if (chunks.length > 10000) throw new Error('KB_TOO_MANY_CHUNKS');
    return chunks;
  }

  async embed(chunks: Document[], store: IndexAttempt['vectorStore']): Promise<number[][]> {
    const embeddings = await createEmbeddingsForVectorStore(this.plugin, store);
    return embeddings.embedDocuments(chunks.map((chunk) => chunk.pageContent));
  }

  async upsert(chunks: Document[], vectors: number[][], ids: string[], store: IndexAttempt['vectorStore']) {
    const embeddings = await createEmbeddingsForVectorStore(this.plugin, store);
    const target = await this.plugin.aiPlugin.features.vectorDatabaseProvider.createVectorStore(
      store.vectorDatabase.provider,
      embeddings,
      store.vectorDatabase.connectParams,
    );
    // LangChain PGVector only INSERTs. Supply an atomic upsert for replay after an ambiguous commit.
    if (store.vectorDatabase.provider === 'pgvector') {
      const table = String(store.vectorDatabase.connectParams.tableName);
      const quoted = `"${table.replace(/"/g, '""')}"`;
      const rows = chunks.map((chunk, index) => [
        ids[index],
        chunk.pageContent.replace(/\0/g, ''),
        JSON.stringify(chunk.metadata),
        `[${vectors[index].join(',')}]`,
      ]);
      const placeholders = rows.map((_, i) => `($${i * 4 + 1},$${i * 4 + 2},$${i * 4 + 3},$${i * 4 + 4})`);
      await target.pool.query(
        `INSERT INTO ${quoted} (id,content,metadata,embedding) VALUES ${placeholders.join(',')}
        ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,metadata=EXCLUDED.metadata,embedding=EXCLUDED.embedding`,
        rows.flat(),
      );
      return;
    }
    await target.addVectors(vectors, chunks, { ids });
  }

  async finalize(doc: SourceSnapshot, revision: string, chunkCount: number, effect: string) {
    if (effect === 'version' && doc.textContent && this.plugin.documentVersionService) {
      const existing = await this.plugin.db.getRepository('aiKnowledgeBaseDocumentVersions').findOne({
        filter: { documentId: doc.id, 'metadata.indexRevision': revision },
      });
      if (!existing)
        await this.plugin.documentVersionService.recordVersion({
          documentId: doc.id,
          textContent: doc.textContent,
          filename: doc.filename ?? 'pasted-text',
          changeType: 'initial',
          metadata: { chunkCount, source: 'vectorization', indexRevision: revision },
          createdBy: doc.uploadedById ?? null,
        });
    }
    if (effect === 'source' && doc.knowledgeBase.deleteSourceFile && doc.file) {
      await this.plugin.indexLifecycle.deleteOwnedSourceFile(doc.id, revision);
    }
    if (effect === 'webhook')
      await new WebhookDispatcher().dispatch('document.vectorized', {
        knowledgeBaseId: doc.knowledgeBase.id,
        documentId: doc.id,
        filename: doc.file?.filename ?? doc.filename ?? 'pasted-text',
        chunkCount,
      });
  }

  private async resolveLocalPath(file: NonNullable<SourceSnapshot['file']>): Promise<string | null> {
    let filePath = file.url || (file.path && file.filename ? `${file.path}/${file.filename}` : file.path) || '';
    if (!filePath || /^https?:\/\//.test(filePath)) return null;
    if (/^\/?storage\//.test(filePath)) {
      filePath = resolvePath(process.cwd(), 'storage', filePath.replace(/^\/?storage\//, ''));
    }
    const root = await realpath(resolvePath(process.cwd(), 'storage', 'uploads'));
    const resolved = await realpath(resolvePath(filePath));
    if (!resolved.startsWith(root + sep)) throw new Error('KB_SOURCE_OUTSIDE_STORAGE');
    return resolved;
  }
}
