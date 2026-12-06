/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Context, Next } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import sanitizeHtml from 'sanitize-html';
// @ts-ignore
import { PluginAIServer } from '@nocobase/plugin-ai';
// @ts-ignore
import { PluginFileManagerServer } from '@nocobase/plugin-file-manager';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { marked } from 'marked';
import { NoPermissionError } from '@nocobase/acl';

const MAX_SOURCE_CHARS = 90000;
const MIN_CHAPTERS = 1;
const MAX_CHAPTERS = 12;
const DEFAULT_TARGET_CHAPTERS = 5;
const BUILD_TRIGGER_LOCK_TTL_MS = 30_000;

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.xml',
  '.html',
  '.htm',
  '.yaml',
  '.yml',
  '.log',
  '.sql',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.css',
  '.scss',
  '.less',
]);
const TEXT_MIMETYPES = new Set([
  'application/json',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/javascript',
  'application/typescript',
  'image/svg+xml',
]);

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'div',
    'p',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'ul',
    'ol',
    'li',
    'table',
    'thead',
    'tbody',
    'tr',
    'td',
    'th',
    'a',
    'img',
    'span',
    'strong',
    'em',
    'code',
    'pre',
    'blockquote',
    'br',
    'hr',
  ],
  allowedAttributes: {
    a: ['href', 'target'],
    img: ['src', 'alt', 'width', 'height'],
    '*': ['style', 'class', 'id'],
  },
  allowedStyles: {
    '*': {
      color: [/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, /^rgb/, /^rgba/],
      'background-color': [/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, /^rgb/, /^rgba/],
      'text-align': [/^left$/, /^right$/, /^center$/, /^justify$/],
      'font-size': [/^\d+(?:px|em|%)$/],
    },
  },
};

export type GuidePlanItem = {
  title: string;
  goal?: string;
  sourceHints?: string[];
};

export type GuidePlan = {
  title?: string;
  chapters: GuidePlanItem[];
};

type GuideSearchMetadata = {
  title: string;
  slug: string;
  goal?: string;
  guideTitle?: string;
  sourceHints: string[];
  headings: string[];
  keywords: string[];
  summary?: string;
};

export type BuildGuideInputSnapshot = {
  title: string;
  llmService: string;
  model: string;
  systemPrompt: string;
  outputFormat: string;
  targetChapterCount: number;
  chapterGuidance: string;
  documentsText: string;
  sourceHash: string;
  sourceWarnings?: BuildGuideSourceWarning[];
};

export type BuildGuideSourceWarning = {
  code: 'SOURCE_UNSUPPORTED' | 'SOURCE_READ_FAILED' | 'SOURCE_PARSE_FAILED' | 'SOURCE_EMPTY';
  documentId: string;
  filename: string;
};

type BuildGuideDocumentRead = {
  documentsText: string;
  sourceWarnings: BuildGuideSourceWarning[];
};

export type BuildGuideInputDescriptor = Omit<BuildGuideInputSnapshot, 'documentsText' | 'sourceHash'> & {
  documents: Array<{
    id: string | number;
    updatedAt: string;
    filename: string;
    mimetype: string;
    extname: string;
  }>;
};

class BuildGuideSourceError extends Error {
  readonly code = 'SOURCE_NO_USABLE_TEXT';

  constructor(readonly sourceWarnings: BuildGuideSourceWarning[]) {
    super('No configured source documents could be read');
    this.name = 'BuildGuideSourceError';
  }
}

export function clampChapterCount(value: unknown) {
  const count = Number(value);
  if (!Number.isFinite(count)) return DEFAULT_TARGET_CHAPTERS;
  return Math.max(MIN_CHAPTERS, Math.min(MAX_CHAPTERS, Math.round(count)));
}

function resolveExtname(file: any) {
  const explicit = file?.extname;
  if (typeof explicit === 'string' && explicit) return explicit.toLowerCase();
  const name = file?.filename || file?.name || '';
  const index = String(name).lastIndexOf('.');
  return index >= 0 ? String(name).slice(index).toLowerCase() : '';
}

function isTextDocument(file: any) {
  const mimetype = String(file?.mimetype || '').toLowerCase();
  if (mimetype.startsWith('text/')) return true;
  if (TEXT_MIMETYPES.has(mimetype)) return true;
  return TEXT_EXTENSIONS.has(resolveExtname(file));
}

function createParserContext(app: any) {
  const headers: Record<string, string> = { 'x-timezone': '+00:00', 'x-locale': 'en-US' };
  return {
    app,
    db: app.db,
    log: app.log || app.logger || console,
    logger: app.logger || app.log || console,
    state: {},
    auth: {},
    req: { headers },
    request: { headers },
    get(name: string) {
      return headers[String(name).toLowerCase()] || '';
    },
    getCurrentLocale() {
      return 'en-US';
    },
    t(key: string) {
      return key;
    },
    i18n: {
      t(key: string) {
        return key;
      },
    },
  };
}

function extractParsedText(value: any): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(extractParsedText).filter(Boolean).join('\n');
  }
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.content === 'string') return value.content;
    if (value.content) return extractParsedText(value.content);
    if (value.message) return extractParsedText(value.message);
  }
  return '';
}

function getDocumentParserPlugin(app: any) {
  return app.pm?.get?.('@nocobase/plugin-document-parser') || app.pm?.get?.('plugin-document-parser') || null;
}

function sourceWarning(file: any, code: BuildGuideSourceWarning['code']): BuildGuideSourceWarning {
  const filename = String(file?.filename || file?.name || 'document');
  return {
    code,
    documentId: String(file?.id ?? ''),
    filename: path.basename(filename).slice(0, 160),
  };
}

type SourceReadOutcome = { text: string; warning?: BuildGuideSourceWarning };

function sourceTextOutcome(file: any, value: string): SourceReadOutcome {
  const text = value.trim();
  return text ? { text } : { text: '', warning: sourceWarning(file, 'SOURCE_EMPTY') };
}

async function fetchTextFileContent(app: any, file: any): Promise<SourceReadOutcome> {
  if (!isTextDocument(file)) {
    return { text: '', warning: sourceWarning(file, 'SOURCE_UNSUPPORTED') };
  }

  const docParserPlugin = getDocumentParserPlugin(app);
  try {
    if (docParserPlugin?.fetchFileBuffer) {
      const { buffer } = await docParserPlugin.fetchFileBuffer(createParserContext(app), file);
      return sourceTextOutcome(file, buffer.toString('utf8'));
    }

    const fileManager = app.pm?.get?.('file-manager') as PluginFileManagerServer | undefined;
    if (!fileManager) return { text: '', warning: sourceWarning(file, 'SOURCE_READ_FAILED') };
    const url = await fileManager.getFileURL(file);
    if (url.startsWith('http')) {
      const response = await axios.get(url, { responseType: 'text', timeout: 15000 });
      return sourceTextOutcome(file, String(response.data ?? ''));
    }

    let localPath = url;
    if (process.env.APP_PUBLIC_PATH && localPath.startsWith(process.env.APP_PUBLIC_PATH)) {
      localPath = localPath.slice(process.env.APP_PUBLIC_PATH.length);
    }
    localPath = path.join(process.cwd(), localPath);
    return sourceTextOutcome(file, await fs.promises.readFile(localPath, 'utf8'));
  } catch (err) {
    app.log?.warn?.('[plugin-build-guide-block] Failed to read a source document', {
      errorName: err instanceof Error ? err.name : 'Error',
    });
    return { text: '', warning: sourceWarning(file, 'SOURCE_READ_FAILED') };
  }
}

async function parseWithDocumentParser(app: any, file: any): Promise<SourceReadOutcome | null> {
  const docParserPlugin = getDocumentParserPlugin(app);
  if (!docParserPlugin) return null;

  const parserCtx = createParserContext(app);
  if (docParserPlugin.documentParseService?.parseAttachment) {
    try {
      const result = await docParserPlugin.documentParseService.parseAttachment(parserCtx, file, { useCase: 'api' });
      if (result?.handled && typeof result.text === 'string' && result.text.trim()) {
        return sourceTextOutcome(file, result.text);
      }
      if (result?.handled) return { text: '', warning: sourceWarning(file, 'SOURCE_EMPTY') };
      return null;
    } catch (err) {
      app.log?.warn?.('[plugin-build-guide-block] Document parser failed', {
        errorName: err instanceof Error ? err.name : 'Error',
      });
      return { text: '', warning: sourceWarning(file, 'SOURCE_PARSE_FAILED') };
    }
  }

  const defaultParser = async () => {
    const result = await fetchTextFileContent(app, file);
    return { placement: 'contentBlocks', content: { type: 'text', text: result.text } };
  };

  const isParserDirective = (text: string) =>
    /<document_indexed\b/i.test(text) ||
    /^\s*\[Attachment:.*(?:no parser available|unsupported|no usable text).*(?:\]|$)/i.test(text);

  try {
    if (docParserPlugin.parseRouter?.route) {
      const result = await docParserPlugin.parseRouter.route(parserCtx, file, defaultParser);
      const text = extractParsedText(result?.content);
      if (text.trim() && !isParserDirective(text)) return sourceTextOutcome(file, text);
    }

    if (docParserPlugin.internalParserRegistry?.parse) {
      const result = await docParserPlugin.internalParserRegistry.parse(file, parserCtx);
      if (result?.handled && result?.text?.trim()) {
        return sourceTextOutcome(file, result.text);
      }
    }
  } catch (err) {
    app.log?.warn?.('[plugin-build-guide-block] Document parser failed', {
      errorName: err instanceof Error ? err.name : 'Error',
    });
    return { text: '', warning: sourceWarning(file, 'SOURCE_PARSE_FAILED') };
  }

  return null;
}

async function fetchFileContent(app: any, file: any): Promise<SourceReadOutcome> {
  const parsed = await parseWithDocumentParser(app, file);
  if (parsed?.text.trim()) return parsed;
  const fallback = await fetchTextFileContent(app, file);
  if (fallback.text.trim() || !parsed?.warning) return fallback;
  return parsed;
}

export function toPlainText(value: unknown) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((item: any) => {
        if (typeof item === 'string') return item;
        if (typeof item?.text === 'string') return item.text;
        if (typeof item?.content === 'string') return item.content;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (value && typeof value === 'object') {
    const text = (value as any).text || (value as any).content;
    if (typeof text === 'string') return text;
  }
  return JSON.stringify(value);
}

function stripThink(text: string) {
  return text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
}

function stripFence(text: string) {
  return text
    .replace(/^```(?:json|markdown|md|html)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
}

export function slugify(text: string, fallback: string) {
  const slug = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function normalizeSearchText(text: string) {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]+/g, ' ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueValues(values: string[], limit: number) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized) continue;
    const key = normalizeSearchText(normalized);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
    if (result.length >= limit) break;
  }
  return result;
}

function extractMarkdownHeadings(markdown: string) {
  return uniqueValues(
    markdown
      .split(/\r?\n/)
      .map((line) => line.match(/^\s{0,3}#{1,4}\s+(.+?)\s*#*\s*$/)?.[1] || '')
      .filter(Boolean),
    12,
  );
}

function stripMarkdownForSearch(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[#>*_~|`-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractKeywords(...parts: string[]) {
  const stopWords = new Set([
    'about',
    'after',
    'before',
    'chapter',
    'configuration',
    'guide',
    'into',
    'this',
    'that',
    'the',
    'and',
    'for',
    'with',
    'from',
    'how',
    'what',
    'when',
    'where',
    'which',
    'a',
    'an',
    'to',
    'of',
    'in',
    'on',
    'by',
    'or',
    'is',
    'are',
    'be',
    'can',
    'cach',
    'cac',
    'cho',
    'cua',
    'duoc',
    'huong',
    'dan',
    'la',
    'mot',
    'nguoi',
    'nhung',
    'tao',
    'thiet',
    'trong',
    'va',
    'voi',
  ]);
  const tokens = normalizeSearchText(parts.join(' '))
    .split(' ')
    .filter((token) => token.length >= 3 && !stopWords.has(token));
  return uniqueValues(tokens, 40);
}

export function createGuideSearchMetadata(params: {
  chapter: GuidePlanItem;
  guideTitle?: string;
  markdown?: string;
  slug: string;
}): { metadata: GuideSearchMetadata; searchText: string } {
  const markdown = params.markdown || '';
  const headings = extractMarkdownHeadings(markdown);
  const plainText = stripMarkdownForSearch(markdown);
  const sourceHints = uniqueValues(params.chapter.sourceHints || [], 20);
  const summary = plainText.slice(0, 500);
  const keywords = extractKeywords(
    params.guideTitle || '',
    params.chapter.title,
    params.chapter.goal || '',
    sourceHints.join(' '),
    headings.join(' '),
    plainText.slice(0, 4000),
  );
  const metadata: GuideSearchMetadata = {
    title: params.chapter.title,
    slug: params.slug,
    goal: params.chapter.goal,
    guideTitle: params.guideTitle,
    sourceHints,
    headings,
    keywords,
    summary,
  };
  const searchText = normalizeSearchText(
    [
      params.guideTitle,
      params.chapter.title,
      params.chapter.goal,
      params.slug,
      ...sourceHints,
      ...headings,
      ...keywords,
      summary,
    ]
      .filter(Boolean)
      .join(' '),
  );

  return { metadata, searchText };
}

function createFallbackPlan(guideTitle: string, targetChapterCount: number): GuidePlan {
  const chapterTemplates = [
    {
      title: 'Overview and scope',
      goal: 'Explain what the guide covers, who it is for, and the expected outcome.',
    },
    {
      title: 'Prerequisites and preparation',
      goal: 'List required access, tools, input data, setup steps, and assumptions before starting.',
    },
    {
      title: 'Initial setup',
      goal: 'Guide the user through the first required configuration or installation flow.',
    },
    {
      title: 'Core workflow',
      goal: 'Describe the main task flow users need to complete successfully.',
    },
    {
      title: 'Advanced usage and configuration',
      goal: 'Cover optional settings, variations, and deeper operational procedures.',
    },
    {
      title: 'Verification and validation',
      goal: 'Show how to confirm that the setup or workflow is working correctly.',
    },
    {
      title: 'Troubleshooting',
      goal: 'Document common problems, likely causes, and recovery steps.',
    },
    {
      title: 'Reference and next steps',
      goal: 'Summarize related tasks, reference information, and recommended follow-up actions.',
    },
  ];

  return {
    title: guideTitle,
    chapters: Array.from({ length: targetChapterCount }, (_, index) => {
      const template = chapterTemplates[index] || {
        title: `Additional topic ${index + 1}`,
        goal: 'Expand an important topic from the source documents into a focused guide section.',
      };
      return {
        ...template,
        sourceHints: [],
      };
    }),
  };
}

export function normalizePlan(rawText: string, guideTitle: string, targetChapterCount: number): GuidePlan {
  const targetCount = clampChapterCount(targetChapterCount);
  const cleanText = stripFence(stripThink(rawText));
  const jsonStart = cleanText.indexOf('{');
  const jsonEnd = cleanText.lastIndexOf('}');
  const jsonText = jsonStart >= 0 && jsonEnd > jsonStart ? cleanText.slice(jsonStart, jsonEnd + 1) : cleanText;
  let parsed: any;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return createFallbackPlan(guideTitle, targetCount);
  }
  const rawChapters = Array.isArray(parsed?.chapters) ? parsed.chapters : [];
  const planTitle = parsed?.title ? String(parsed.title) : guideTitle;
  const fallbackPlan = createFallbackPlan(planTitle, targetCount);
  const chapters = fallbackPlan.chapters.map((fallback, index) => {
    const item = rawChapters[index];
    if (!item) return fallback;
    const title = typeof item === 'string' ? item : item?.title;
    const goal = typeof item === 'object' ? item?.goal : undefined;
    const sourceHints = typeof item === 'object' && Array.isArray(item?.sourceHints) ? item.sourceHints : undefined;

    return {
      title: String(title || fallback.title),
      goal: goal ? String(goal) : fallback.goal,
      sourceHints: sourceHints ? sourceHints.map((hint: any) => String(hint)) : fallback.sourceHints,
    };
  });

  return {
    title: planTitle,
    chapters,
  };
}

export async function getLLMProvider(app: any, llmService: string, model: string) {
  const aiPlugin = app.pm.get('ai') as PluginAIServer;
  if (!aiPlugin) {
    throw new Error('Plugin AI is not available');
  }
  const serviceData = await aiPlugin.aiManager.getLLMService({ llmService, model });
  return serviceData.provider;
}

export async function buildPlan(
  provider: any,
  space: any,
  documentsText: string,
  options?: { signal?: AbortSignal },
): Promise<GuidePlan> {
  const { title, systemPrompt, targetChapterCount, chapterGuidance } = space.get();
  const targetCount = clampChapterCount(targetChapterCount);
  const messages = [];
  if (systemPrompt) {
    messages.push(new SystemMessage(systemPrompt));
  }
  messages.push(
    new HumanMessage(`Create a concise breakdown plan for a multi-page user guide.

Return ONLY valid JSON with this shape:
{
  "title": "Guide title",
  "chapters": [
    {
      "title": "Chapter title",
      "goal": "What this chapter should teach",
      "sourceHints": ["Relevant topics, file names, or keywords"]
    }
  ]
}

Rules:
- Create exactly ${targetCount} chapter${targetCount === 1 ? '' : 's'}.
- If more than one chapter is requested, each chapter must cover a distinct user goal.
- Keep chapter titles user-facing and action-oriented.
- Do not include markdown fences or explanations.

Guide title: ${title || 'User guide'}

Chapter guidance:
${chapterGuidance || 'Use the source document structure and split the guide into logical user-facing tasks.'}

Source documents:
${documentsText.slice(0, MAX_SOURCE_CHARS)}`),
  );
  const response = await provider.chatModel.invoke(messages, options);
  return normalizePlan(toPlainText(response.content), title || 'User guide', targetCount);
}

export async function buildPageMarkdown(
  provider: any,
  space: any,
  plan: GuidePlan,
  chapter: GuidePlanItem,
  documentsText: string,
  options?: { signal?: AbortSignal },
) {
  const { title, systemPrompt } = space.get();
  const messages = [];
  if (systemPrompt) {
    messages.push(new SystemMessage(systemPrompt));
  }
  messages.push(
    new HumanMessage(`Write one chapter for a user guide in pure Markdown.

Output rules:
- Output ONLY Markdown content for this chapter.
- Start with a level-2 heading using the chapter title.
- Use clear steps, tables, and callouts when useful.
- Do not wrap the whole response in a code fence.
- Do not mention that this was generated by AI.

Guide title: ${plan.title || title || 'User guide'}

Full chapter plan:
${JSON.stringify(plan, null, 2)}

Chapter to write:
${JSON.stringify(chapter, null, 2)}

Source documents:
${documentsText.slice(0, MAX_SOURCE_CHARS)}`),
  );
  const response = await provider.chatModel.invoke(messages, options);
  const markdown = stripFence(stripThink(toPlainText(response.content)));
  if (!markdown.trim()) {
    throw new Error('Empty chapter content returned by LLM');
  }
  return markdown;
}

export async function markdownToCleanHtml(markdown: string) {
  const renderedHtml = await marked.parse(markdown, { async: true });
  return sanitizeHtml(renderedHtml, SANITIZE_OPTIONS);
}

export async function readDocumentsWithMetadata(app: any, space: any): Promise<BuildGuideDocumentRead> {
  const documents = await space.getDocuments();
  if (!documents || documents.length === 0) {
    return { documentsText: '', sourceWarnings: [] };
  }

  const results = await Promise.all(
    documents.map(async (document: any) => ({ document, outcome: await fetchFileContent(app, document) })),
  );
  const readable = results.filter(({ outcome }) => outcome.text.trim());
  const sourceWarnings = results
    .filter(({ outcome }) => !outcome.text.trim())
    .map(({ document, outcome }) => outcome.warning || sourceWarning(document, 'SOURCE_EMPTY'));
  if (!readable.length) throw new BuildGuideSourceError(sourceWarnings);
  return {
    documentsText: readable
      .map(({ document, outcome }) => `--- Document: ${document.filename || document.id} ---\n${outcome.text}\n`)
      .join('\n'),
    sourceWarnings,
  };
}

export async function createBuildGuideInputDescriptor(space: any): Promise<BuildGuideInputDescriptor> {
  const values = space.get();
  if (!values.llmService || !values.model) throw new Error('LLM configuration is missing');
  return {
    title: String(values.title || ''),
    llmService: String(values.llmService),
    model: String(values.model),
    systemPrompt: String(values.systemPrompt || ''),
    outputFormat: String(values.outputFormat || 'html'),
    targetChapterCount: clampChapterCount(values.targetChapterCount),
    chapterGuidance: String(values.chapterGuidance || ''),
    documents: (await space.getDocuments()).map((document: any) => {
      const updatedAt = document.get?.('updatedAt') ?? document.updatedAt;
      if (!(updatedAt instanceof Date) && typeof updatedAt !== 'string') {
        throw new Error('Source attachment version is unavailable');
      }
      return {
        id: (document.get?.('id') ?? document.id) as string | number,
        updatedAt: new Date(updatedAt).toISOString(),
        filename: String(document.get?.('filename') ?? document.filename ?? ''),
        mimetype: String(document.get?.('mimetype') ?? document.mimetype ?? ''),
        extname: String(document.get?.('extname') ?? document.extname ?? ''),
      };
    }),
  };
}

export async function materializeBuildGuideInputSnapshot(
  app: any,
  descriptor: BuildGuideInputDescriptor,
): Promise<BuildGuideInputSnapshot> {
  const matchesDescriptor = (record: any, saved: BuildGuideInputDescriptor['documents'][number]) => {
    const updatedAt = record.get?.('updatedAt') ?? record.updatedAt;
    return (
      String(record.get?.('id') ?? record.id) === String(saved.id) &&
      updatedAt != null &&
      new Date(updatedAt).toISOString() === saved.updatedAt &&
      String(record.get?.('filename') ?? record.filename ?? '') === saved.filename &&
      String(record.get?.('mimetype') ?? record.mimetype ?? '') === saved.mimetype &&
      String(record.get?.('extname') ?? record.extname ?? '') === saved.extname
    );
  };
  const documents: unknown[] = [];
  for (const saved of descriptor.documents) {
    const record = await app.db.getRepository('attachments').findOne({ filterByTk: saved.id, appends: [] });
    if (!record || !matchesDescriptor(record, saved))
      throw new Error('A source attachment changed before snapshotting');
    documents.push(record);
  }
  const sourceSpace = {
    get: (key?: string) => (key ? descriptor[key as keyof BuildGuideInputDescriptor] : descriptor),
    getDocuments: async () => documents,
  };
  const sourceRead = await readDocumentsWithMetadata(app, sourceSpace);
  const documentsText = sourceRead.documentsText.slice(0, MAX_SOURCE_CHARS);
  for (const saved of descriptor.documents) {
    const record = await app.db.getRepository('attachments').findOne({ filterByTk: saved.id, appends: [] });
    if (!record || !matchesDescriptor(record, saved)) throw new Error('A source attachment changed while snapshotting');
  }
  return {
    title: descriptor.title,
    llmService: descriptor.llmService,
    model: descriptor.model,
    systemPrompt: descriptor.systemPrompt,
    outputFormat: descriptor.outputFormat,
    targetChapterCount: descriptor.targetChapterCount,
    chapterGuidance: descriptor.chapterGuidance,
    documentsText,
    sourceHash: crypto.createHash('sha256').update(documentsText).digest('hex'),
    sourceWarnings: sourceRead.sourceWarnings,
  };
}

async function withBuildTriggerLock<T>(app: Application, spaceId: string, fn: () => Promise<T>) {
  return app.lockManager.runExclusive(`build-guide:trigger:${spaceId}`, fn, BUILD_TRIGGER_LOCK_TTL_MS);
}

function fieldsAllow(fields: unknown, excluded: unknown, required: string[]) {
  const allowedFields = Array.isArray(fields) ? fields.map(String) : undefined;
  const excludedFields = Array.isArray(excluded) ? excluded.map(String) : [];
  return required.every(
    (field) => (!allowedFields || allowedFields.includes(field)) && !excludedFields.includes(field),
  );
}

async function getAuthorizedBuildSpace(ctx: Context, spaceId: string) {
  const dataSource = ctx.app.dataSourceManager.get('main');
  let access;
  let buildAccess;
  try {
    access = await dataSource.acl.resolveActionParams(ctx, {
      resourceName: 'aiBuildGuideSpaces',
      actionName: 'get',
      params: { filterByTk: spaceId },
    });
    buildAccess = await dataSource.acl.resolveActionParams(ctx, {
      resourceName: 'aiBuildGuideSpaces',
      actionName: 'build',
      params: { filterByTk: spaceId },
    });
  } catch (error) {
    if (error instanceof NoPermissionError)
      ctx.throw(403, ctx.t('Guide access denied.', { ns: 'plugin-build-guide-block' }));
    throw error;
  }
  if (!access.can || !buildAccess.can)
    ctx.throw(403, ctx.t('Guide access denied.', { ns: 'plugin-build-guide-block' }));
  const requiredSpaceFields = [
    'id',
    'title',
    'llmService',
    'model',
    'systemPrompt',
    'targetChapterCount',
    'chapterGuidance',
    'outputFormat',
    'documents',
  ];
  const getFieldsAllowed = fieldsAllow(access.parsedParams?.fields, access.parsedParams?.except, requiredSpaceFields);
  const buildFieldsAllowed = fieldsAllow(
    buildAccess.parsedParams?.fields,
    buildAccess.parsedParams?.except,
    requiredSpaceFields,
  );
  if (!getFieldsAllowed || !buildFieldsAllowed) {
    ctx.throw(403, ctx.t('Guide access denied.', { ns: 'plugin-build-guide-block' }));
  }
  const space = await ctx.db.getRepository('aiBuildGuideSpaces').findOne({
    ...access.mergedParams,
    filterByTk: spaceId,
    appends: [],
  });
  if (!space) ctx.throw(404, ctx.t('Space not found', { ns: 'plugin-build-guide-block' }));

  const documents = await space.getDocuments();
  const permittedDocuments: unknown[] = [];
  const requiredDocumentFields = ['id', 'updatedAt', 'filename', 'mimetype', 'extname', 'url', 'storageId'];
  for (const document of documents || []) {
    let documentAccess;
    try {
      documentAccess = await dataSource.acl.resolveActionParams(ctx, {
        resourceName: 'attachments',
        actionName: 'get',
        params: { filterByTk: document.id },
      });
    } catch (error) {
      if (error instanceof NoPermissionError)
        ctx.throw(403, ctx.t('Guide access denied.', { ns: 'plugin-build-guide-block' }));
      throw error;
    }
    if (!documentAccess.can) ctx.throw(403, ctx.t('Guide access denied.', { ns: 'plugin-build-guide-block' }));
    const allowedFields = documentAccess.parsedParams?.fields as string[] | undefined;
    const excludedFields = (documentAccess.parsedParams?.except || []) as string[];
    if (
      requiredDocumentFields.some(
        (field) => (allowedFields && !allowedFields.includes(field)) || excludedFields.includes(field),
      )
    ) {
      ctx.throw(403, ctx.t('Guide access denied.', { ns: 'plugin-build-guide-block' }));
    }
    const readable = await ctx.db.getRepository('attachments').findOne({
      ...documentAccess.mergedParams,
      filterByTk: document.id,
      appends: [],
    });
    if (!readable) ctx.throw(403, ctx.t('Guide access denied.', { ns: 'plugin-build-guide-block' }));
    permittedDocuments.push(readable);
  }
  return {
    get: (key?: string) => (key ? space.get(key) : space.get()),
    getDocuments: async () => permittedDocuments,
    buildFilter: buildAccess.mergedParams,
  };
}

export async function build(ctx: Context, next: Next) {
  const { filterByTk } = ctx.action.params;
  if (!filterByTk) {
    ctx.throw(400, 'Space id is required');
  }

  const app = ctx.app as Application;
  const body = await withBuildTriggerLock(app, String(filterByTk), async () => {
    const runId = crypto.randomUUID();
    const space = await getAuthorizedBuildSpace(ctx, String(filterByTk));

    if (space.get('status') === 'building') {
      ctx.throw(409, 'A build is already in progress for this space');
    }
    let inputSnapshot: BuildGuideInputDescriptor;
    try {
      inputSnapshot = await createBuildGuideInputDescriptor(space);
    } catch (error) {
      const errorName = error instanceof Error ? error.name : 'Error';
      app.log?.warn?.('[plugin-build-guide-block] Could not snapshot guide inputs', { errorName });
      ctx.throw(400, ctx.t('Could not read the configured guide inputs', { ns: 'plugin-build-guide-block' }));
    }

    const engine = 'workflow';
    const adapter = (app.pm.get('plugin-workflow-build-guide') || app.pm.get('workflow-build-guide')) as
      | { getActiveRevision?: () => Promise<{ id: string | number; key: string } | null> }
      | undefined;
    if (!adapter?.getActiveRevision) {
      ctx.throw(503, ctx.t('Workflow Build Guide adapter is unavailable', { ns: 'plugin-build-guide-block' }));
      return;
    }
    const revision = await adapter.getActiveRevision();
    if (!revision) {
      ctx.throw(503, ctx.t('Workflow Build Guide workflow is not configured', { ns: 'plugin-build-guide-block' }));
      return;
    }

    await app.db.sequelize.transaction(async (transaction) => {
      const locked = await app.db.getRepository('aiBuildGuideSpaces').findOne({
        ...space.buildFilter,
        filterByTk,
        transaction,
        lock: transaction.LOCK.UPDATE,
        appends: [],
      });
      if (!locked) ctx.throw(404, 'Space not found');
      if (locked.get('status') === 'building') ctx.throw(409, 'A build is already in progress for this space');

      await app.db.getRepository('aiBuildGuideRuns').create({
        values: {
          id: runId,
          spaceId: String(filterByTk),
          engine,
          requesterId: String(ctx.state?.currentUser?.id ?? ''),
          workflowKey: revision.key,
          workflowRevisionId: String(revision.id),
          status: 'queued',
          stage: 'queued',
        },
        transaction,
      });
      await app.db
        .getCollection('aiBuildGuideRunArtifacts')
        .model.create(
          { id: crypto.randomUUID(), runId, artifactKey: 'input', payload: inputSnapshot },
          { transaction },
        );
      await locked.update(
        {
          engine,
          status: 'building',
          buildPhase: 'queued',
          buildLog: 'Build queued',
          published:
            locked.get('published') === true ||
            locked.get('status') === 'completed' ||
            Boolean(locked.get('publishedRunId') || locked.get('generatedHtml') || locked.get('generatedMarkdown')),
          buildRunId: runId,
          activeRunId: runId,
          latestRunId: runId,
          buildQueuedAt: new Date(),
          buildStartedAt: null,
          buildHeartbeatAt: null,
          buildWorkerId: null,
        },
        { transaction },
      );
    });

    return { status: 'building', runId };
  });

  ctx.body = body;
  await next();
}
