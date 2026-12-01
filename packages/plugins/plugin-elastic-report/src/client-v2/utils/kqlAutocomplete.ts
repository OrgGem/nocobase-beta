/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { EsFieldCapability, FieldTopValueBucket, ReportRowHit } from '../../shared/types';

export type KqlContextStage = 'field' | 'operator' | 'value' | 'connector' | 'group_connector';

export type KqlSuggestionCategory = 'free_text' | 'field' | 'operator' | 'value' | 'connector';

export interface KqlCursorContext {
  stage: KqlContextStage;
  replaceStart: number;
  replaceEnd: number;
  field?: string;
  fieldMeta?: EsFieldCapability;
  operator?: ':' | '>=' | '<=' | '>' | '<';
  partial: string;
  insideFieldGroup: boolean;
  openExprParens: number;
  needsLeadingAnd?: boolean;
}

export interface KqlSuggestionItem {
  key: string;
  category: KqlSuggestionCategory;
  /** Full resulting query string if this suggestion is selected */
  nextQuery: string;
  /** Cursor index in `nextQuery` after insertion */
  nextCursor: number;
  /** Primary token displayed on the left of the option row */
  displayToken: string;
  /** Plain-language explanation or field type / count shown on the right */
  description: string;
  /** Short badge text (e.g. field type or hit count) */
  badge?: string;
  /** Keep autocomplete popup open after selecting so user can continue building step-by-step */
  keepOpen: boolean;
  /** Submit search immediately when user clicks this explicit free-text run action */
  submitImmediately?: boolean;
}

const NUMERIC_ES_TYPES = new Set([
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
  'half_float',
  'scaled_float',
  'unsigned_long',
]);

const DATE_ES_TYPES = new Set(['date', 'date_nanos']);

export function isNumericEsField(field?: EsFieldCapability): boolean {
  return Boolean(field && NUMERIC_ES_TYPES.has(field.type));
}

export function isDateEsField(field?: EsFieldCapability): boolean {
  return Boolean(field && DATE_ES_TYPES.has(field.type));
}

export function canFetchFieldTopValues(field?: EsFieldCapability): boolean {
  if (!field) return true;
  if (DATE_ES_TYPES.has(field.type)) return false;
  return field.aggregatable || Boolean(field.keywordSubfield);
}

export function escapeKqlQuotedString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function formatKqlValueLiteral(raw: string, fieldMeta?: EsFieldCapability): string {
  const trimmed = raw.trim();
  if (!trimmed) return '""';
  if (fieldMeta?.type === 'boolean' && (trimmed === 'true' || trimmed === 'false')) {
    return trimmed;
  }
  if (isNumericEsField(fieldMeta) && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return trimmed;
  }
  if (!fieldMeta && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return trimmed;
  }
  return `"${escapeKqlQuotedString(raw)}"`;
}

interface ParenScope {
  kind: 'field_group' | 'expr_group';
  field?: string;
  openIndex: number;
}

interface ScanState {
  inQuotes: boolean;
  quoteChar: '"' | "'" | '';
  quoteOpenIndex: number;
  parenStack: ParenScope[];
  /** Start index of current clause after the latest top-level (within current paren scope) boolean connector or `(` */
  clauseStart: number;
}

function scanBeforeCursor(before: string): ScanState {
  let inQuotes = false;
  let quoteChar: '"' | "'" | '' = '';
  let quoteOpenIndex = -1;
  const parenStack: ParenScope[] = [];
  let clauseStart = 0;

  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    if (inQuotes) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quoteChar) {
        inQuotes = false;
        quoteChar = '';
        quoteOpenIndex = -1;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuotes = true;
      quoteChar = ch;
      quoteOpenIndex = i;
      continue;
    }

    if (ch === '(') {
      const prefixSlice = before.slice(clauseStart, i);
      const fieldColonMatch = prefixSlice.match(/^\s*([A-Za-z0-9_@.-]+)\s*:\s*$/);
      if (fieldColonMatch) {
        parenStack.push({ kind: 'field_group', field: fieldColonMatch[1], openIndex: i });
      } else {
        parenStack.push({ kind: 'expr_group', openIndex: i });
      }
      clauseStart = i + 1;
      continue;
    }

    if (ch === ')') {
      const popped = parenStack.pop();
      if (popped?.kind === 'field_group') {
        // Keep clauseStart before `field: (...)` so the completed field group is recognized as a finished clause
        const beforeGroup = before.slice(0, popped.openIndex);
        const colonMatch = beforeGroup.match(/([A-Za-z0-9_@.-]+)\s*:\s*$/);
        clauseStart = colonMatch && colonMatch.index !== undefined ? colonMatch.index : popped.openIndex;
      }
      continue;
    }

    // Detect boolean connectors (`AND`, `OR`, `NOT`) with word boundaries inside the active scope
    const prevBoundary = i === 0 || /[\s(]/.test(before[i - 1]);
    if (prevBoundary) {
      const rest = before.slice(i);
      const connectorMatch = rest.match(/^(AND\s+NOT|AND|OR|NOT)(?=[\s(])/i);
      if (connectorMatch) {
        const kw = connectorMatch[1];
        i += kw.length - 1;
        clauseStart = i + 1;
      }
    }
  }

  return {
    inQuotes,
    quoteChar,
    quoteOpenIndex,
    parenStack,
    clauseStart,
  };
}

function findFieldMeta(fieldName: string, fields: EsFieldCapability[]): EsFieldCapability | undefined {
  const exact = fields.find((f) => f.name === fieldName);
  if (exact) return exact;
  const lower = fieldName.toLowerCase();
  return fields.find((f) => f.name.toLowerCase() === lower);
}

function splitCompletedSingleValueAndRest(rhs: string): {
  completedValue: string;
  trailingWhitespace: boolean;
  trailingWord: string;
  trailingWordOffsetInRhs: number;
} | null {
  const leadMatch = rhs.match(/^\s*/);
  const offset0 = leadMatch ? leadMatch[0].length : 0;
  const trimmedStart = rhs.slice(offset0);
  if (!trimmedStart) return null;

  // Quoted value: "..." or '...'
  if (trimmedStart.startsWith('"') || trimmedStart.startsWith("'")) {
    const q = trimmedStart[0];
    let i = 1;
    while (i < trimmedStart.length) {
      if (trimmedStart[i] === '\\') {
        i += 2;
        continue;
      }
      if (trimmedStart[i] === q) {
        const completedValue = trimmedStart.slice(0, i + 1);
        const afterQuote = trimmedStart.slice(i + 1);
        const wsMatch = afterQuote.match(/^(\s*)(.*)$/);
        const ws = wsMatch ? wsMatch[1] : '';
        const rest = wsMatch ? wsMatch[2] : '';
        return {
          completedValue,
          trailingWhitespace: ws.length > 0 || rest.length === 0,
          trailingWord: rest,
          trailingWordOffsetInRhs: offset0 + i + 1 + ws.length,
        };
      }
      i++;
    }
    return null;
  }

  // Balanced parenthesized group: (...)
  if (trimmedStart.startsWith('(')) {
    let depth = 0;
    let inQ = false;
    let qChar = '';
    for (let i = 0; i < trimmedStart.length; i++) {
      const c = trimmedStart[i];
      if (inQ) {
        if (c === '\\') {
          i++;
          continue;
        }
        if (c === qChar) inQ = false;
        continue;
      }
      if (c === '"' || c === "'") {
        inQ = true;
        qChar = c;
        continue;
      }
      if (c === '(') depth++;
      if (c === ')') {
        depth--;
        if (depth === 0) {
          const completedValue = trimmedStart.slice(0, i + 1);
          const afterParen = trimmedStart.slice(i + 1);
          const wsMatch = afterParen.match(/^(\s*)(.*)$/);
          const ws = wsMatch ? wsMatch[1] : '';
          const rest = wsMatch ? wsMatch[2] : '';
          return {
            completedValue,
            trailingWhitespace: ws.length > 0 || rest.length === 0,
            trailingWord: rest,
            trailingWordOffsetInRhs: offset0 + i + 1 + ws.length,
          };
        }
      }
    }
    return null;
  }

  // Unquoted token followed by whitespace
  const tokenMatch = trimmedStart.match(/^(\S+)(\s+)(.*)$/);
  if (tokenMatch) {
    const [, completedValue, ws, rest] = tokenMatch;
    return {
      completedValue,
      trailingWhitespace: true,
      trailingWord: rest,
      trailingWordOffsetInRhs: offset0 + completedValue.length + ws.length,
    };
  }

  return null;
}

export function analyzeKqlCursorContext(
  input: string,
  cursorPos: number = input.length,
  fields: EsFieldCapability[] = [],
): KqlCursorContext {
  const clampedCursor = Math.max(0, Math.min(input.length, cursorPos));
  const before = input.slice(0, clampedCursor);
  const after = input.slice(clampedCursor);
  const scan = scanBeforeCursor(before);
  const topParen = scan.parenStack[scan.parenStack.length - 1];
  const openExprParens = scan.parenStack.filter((p) => p.kind === 'expr_group').length;

  // Consume adjacent closing quote when user edits inside an existing quoted literal
  const computeReplaceEnd = (isQuotedToken: boolean): number => {
    if (isQuotedToken && scan.inQuotes && scan.quoteChar && after.startsWith(scan.quoteChar)) {
      return clampedCursor + 1;
    }
    return clampedCursor;
  };

  // 1. Inside `field: (...)` value group
  if (topParen?.kind === 'field_group' && topParen.field) {
    const fieldMeta = findFieldMeta(topParen.field, fields);
    const clause = before.slice(scan.clauseStart);
    const leadWs = clause.match(/^\s*/)?.[0].length ?? 0;
    const trimmedClause = clause.slice(leadWs);

    if (!scan.inQuotes) {
      const completed = splitCompletedSingleValueAndRest(clause);
      if (completed && completed.trailingWhitespace) {
        return {
          stage: 'group_connector',
          replaceStart: scan.clauseStart + completed.trailingWordOffsetInRhs,
          replaceEnd: clampedCursor,
          field: fieldMeta?.name ?? topParen.field,
          fieldMeta,
          partial: completed.trailingWord,
          insideFieldGroup: true,
          openExprParens,
        };
      }
    }

    const inlineOpMatch = !scan.inQuotes ? trimmedClause.match(/^(>=|<=|>|<)\s*(.*)$/) : null;
    if (inlineOpMatch) {
      const [, rawOp, rhsVal] = inlineOpMatch;
      const opLen = trimmedClause.length - rhsVal.length;
      const rawPartial = rhsVal.replace(/^['"]/, '');
      return {
        stage: 'value',
        replaceStart: scan.clauseStart + leadWs + opLen,
        replaceEnd: computeReplaceEnd(rhsVal.startsWith('"') || rhsVal.startsWith("'")),
        field: fieldMeta?.name ?? topParen.field,
        fieldMeta,
        operator: rawOp as '>=' | '<=' | '>' | '<',
        partial: rawPartial,
        insideFieldGroup: true,
        openExprParens,
      };
    }

    const rawPartial = trimmedClause.replace(/^['"]/, '');
    return {
      stage: 'value',
      replaceStart: scan.clauseStart + leadWs,
      replaceEnd: computeReplaceEnd(trimmedClause.startsWith('"') || trimmedClause.startsWith("'")),
      field: fieldMeta?.name ?? topParen.field,
      fieldMeta,
      operator: ':',
      partial: rawPartial,
      insideFieldGroup: true,
      openExprParens,
    };
  }

  // 2. Normal top-level or `(expr)` scope
  const clause = before.slice(scan.clauseStart);
  const leadWs = clause.match(/^\s*/)?.[0].length ?? 0;
  const clauseStartTrimmed = scan.clauseStart + leadWs;
  const trimmedClause = clause.slice(leadWs);

  if (!trimmedClause) {
    return {
      stage: 'field',
      replaceStart: clampedCursor,
      replaceEnd: clampedCursor,
      partial: '',
      insideFieldGroup: false,
      openExprParens,
    };
  }

  // Check if user typed `<knownField> >` or `<knownField> <` without trailing space yet (could want `>=` or `<=`)
  if (!scan.inQuotes) {
    const partialOpMatch = trimmedClause.match(/^([A-Za-z0-9_@.-]+)\s+([><=!]+)$/);
    if (partialOpMatch) {
      const [, rawField, partialOp] = partialOpMatch;
      const fieldMeta = findFieldMeta(rawField, fields);
      if (fieldMeta && (partialOp === '>' || partialOp === '<' || partialOp === '!')) {
        return {
          stage: 'operator',
          replaceStart: clauseStartTrimmed,
          replaceEnd: clampedCursor,
          field: fieldMeta.name,
          fieldMeta,
          partial: partialOp,
          insideFieldGroup: false,
          openExprParens,
        };
      }
    }
  }

  // Check `field (: | >= | <= | > | <) rhs`
  const fieldOpMatch = trimmedClause.match(/^([A-Za-z0-9_@.-]+)(\s*(:|>=|<=|>|<))(.*)$/);
  if (fieldOpMatch) {
    const [, rawField, opSegment, rawOp, rhs] = fieldOpMatch;
    const fieldMeta = findFieldMeta(rawField, fields);
    const rhsOffsetInInput = clauseStartTrimmed + rawField.length + opSegment.length;

    if (!scan.inQuotes) {
      const completed = splitCompletedSingleValueAndRest(rhs);
      if (completed && completed.trailingWhitespace) {
        const connectorStart = rhsOffsetInInput + completed.trailingWordOffsetInRhs;
        const trailingWord = completed.trailingWord;
        const matchesConnectorPrefix =
          !trailingWord ||
          'AND'.startsWith(trailingWord.toUpperCase()) ||
          'OR'.startsWith(trailingWord.toUpperCase()) ||
          'NOT'.startsWith(trailingWord.toUpperCase());
        return {
          stage: 'connector',
          replaceStart: connectorStart,
          replaceEnd: clampedCursor,
          partial: trailingWord,
          insideFieldGroup: false,
          openExprParens,
          needsLeadingAnd: Boolean(trailingWord && !matchesConnectorPrefix),
        };
      }
    }

    const rhsLeadWs = rhs.match(/^\s*/)?.[0].length ?? 0;
    const rhsTrimmed = rhs.slice(rhsLeadWs);
    const rawPartial = rhsTrimmed.replace(/^['"]/, '');

    return {
      stage: 'value',
      replaceStart: rhsLeadWs > 0 ? rhsOffsetInInput + rhsLeadWs : rhsOffsetInInput,
      replaceEnd: computeReplaceEnd(rhsTrimmed.startsWith('"') || rhsTrimmed.startsWith("'")),
      field: fieldMeta?.name ?? rawField,
      fieldMeta,
      operator: rawOp as ':' | '>=' | '<=' | '>' | '<',
      partial: rawPartial,
      insideFieldGroup: false,
      openExprParens,
    };
  }

  // Single word followed by whitespace: either `<knownField> ` -> operator stage, or `<freeTextWord> ` -> connector stage
  if (!scan.inQuotes) {
    const singleWordWithSpace = trimmedClause.match(/^([A-Za-z0-9_@.-]+)\s+$/);
    if (singleWordWithSpace) {
      const word = singleWordWithSpace[1];
      const fieldMeta = findFieldMeta(word, fields);
      if (fieldMeta) {
        return {
          stage: 'operator',
          replaceStart: clauseStartTrimmed,
          replaceEnd: clampedCursor,
          field: fieldMeta.name,
          fieldMeta,
          partial: '',
          insideFieldGroup: false,
          openExprParens,
        };
      }
      return {
        stage: 'connector',
        replaceStart: clampedCursor,
        replaceEnd: clampedCursor,
        partial: '',
        insideFieldGroup: false,
        openExprParens,
      };
    }

    // Multiple free-text tokens: suggest connectors when ending with whitespace or connector prefix
    if (/\s/.test(trimmedClause)) {
      const trailingSpace = /\s$/.test(trimmedClause);
      if (trailingSpace) {
        return {
          stage: 'connector',
          replaceStart: clampedCursor,
          replaceEnd: clampedCursor,
          partial: '',
          insideFieldGroup: false,
          openExprParens,
        };
      }
      const lastSpaceIdx = before.lastIndexOf(' ');
      const lastWord = before.slice(lastSpaceIdx + 1);
      return {
        stage: 'connector',
        replaceStart: lastSpaceIdx + 1,
        replaceEnd: clampedCursor,
        partial: lastWord,
        insideFieldGroup: false,
        openExprParens,
        needsLeadingAnd:
          Boolean(lastWord) &&
          !'AND'.startsWith(lastWord.toUpperCase()) &&
          !'OR'.startsWith(lastWord.toUpperCase()) &&
          !'NOT'.startsWith(lastWord.toUpperCase()),
      };
    }
  }

  // Single partial token at start of clause: `<partialFieldOrFreeText>`
  return {
    stage: 'field',
    replaceStart: clauseStartTrimmed,
    replaceEnd: clampedCursor,
    partial: trimmedClause.replace(/^['"]/, ''),
    insideFieldGroup: false,
    openExprParens,
  };
}

function spliceSuggestion(
  fullInput: string,
  replaceStart: number,
  replaceEnd: number,
  insertion: string,
): { nextQuery: string; nextCursor: number } {
  const rawPrefix = fullInput.slice(0, replaceStart);
  const prefix = insertion.startsWith(')') ? rawPrefix.replace(/\s+$/, '') : rawPrefix;
  const suffix = fullInput.slice(replaceEnd);
  const needsLeadingSpace =
    prefix.length > 0 && !/[\s(]$/.test(prefix) && !insertion.startsWith(' ') && !insertion.startsWith(')');
  const normalizedInsert = needsLeadingSpace ? ` ${insertion}` : insertion;
  const trimmedSuffix = normalizedInsert.endsWith(' ') && suffix.startsWith(' ') ? suffix.slice(1) : suffix;
  const nextQuery = `${prefix}${normalizedInsert}${trimmedSuffix}`;
  return {
    nextQuery,
    nextCursor: prefix.length + normalizedInsert.length,
  };
}

function extractSampleValuesFromRows(field: string, rows: ReportRowHit[] | undefined): string[] {
  if (!rows || rows.length === 0) return [];
  const seen = new Set<string>();
  const parts = field.replace(/\.keyword$/, '').split('.');

  for (const row of rows) {
    let cur: unknown = row.source;
    for (const p of parts) {
      if (cur && typeof cur === 'object' && !Array.isArray(cur) && p in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[p];
      } else {
        cur = undefined;
        break;
      }
    }
    if (typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'boolean') {
      const str = String(cur).trim();
      if (str && str.length <= 80 && !seen.has(str)) {
        seen.add(str);
        if (seen.size >= 10) break;
      }
    }
  }
  return Array.from(seen);
}

export interface BuildKqlSuggestionsParams {
  input: string;
  cursorPos?: number;
  fields: EsFieldCapability[];
  topValueBuckets?: FieldTopValueBucket[];
  sampleRows?: ReportRowHit[];
  t: (key: string) => string;
}

export function buildKqlSuggestions({
  input,
  cursorPos = input.length,
  fields,
  topValueBuckets = [],
  sampleRows,
  t,
}: BuildKqlSuggestionsParams): {
  context: KqlCursorContext;
  items: KqlSuggestionItem[];
} {
  const ctx = analyzeKqlCursorContext(input, cursorPos, fields);
  const items: KqlSuggestionItem[] = [];
  const lowerPartial = ctx.partial.toLowerCase();

  const buildFieldItem = (f: EsFieldCapability, prefixConnector = ''): KqlSuggestionItem => {
    const isRangeCapable = isNumericEsField(f) || isDateEsField(f);
    const insertion = `${prefixConnector}${f.name}${isRangeCapable ? ' ' : ': '}`;
    const { nextQuery, nextCursor } = spliceSuggestion(input, ctx.replaceStart, ctx.replaceEnd, insertion);
    return {
      key: `field:${prefixConnector}${f.name}`,
      category: 'field',
      nextQuery,
      nextCursor,
      displayToken: `${prefixConnector}${f.name}`,
      description: isRangeCapable ? t('Choose comparison (=, >=, <=...)') : t('Filter by field value'),
      badge: f.type,
      keepOpen: true,
    };
  };

  const buildOperatorItems = (
    fieldName: string,
    fieldMeta?: EsFieldCapability,
    filterOpPrefix = '',
  ): KqlSuggestionItem[] => {
    const isRangeCapable = !fieldMeta || isNumericEsField(fieldMeta) || isDateEsField(fieldMeta);
    const rawOps: Array<{ suffix: string; token: string; desc: string; keepOpen: boolean }> = isRangeCapable
      ? [
          { suffix: ': ', token: `${fieldName}: `, desc: t('Equals (=)'), keepOpen: true },
          { suffix: ' >= ', token: `${fieldName} >= `, desc: t('Greater than or equal (>=)'), keepOpen: true },
          { suffix: ' <= ', token: `${fieldName} <= `, desc: t('Less than or equal (<=)'), keepOpen: true },
          { suffix: ' > ', token: `${fieldName} > `, desc: t('Greater than (>)'), keepOpen: true },
          { suffix: ' < ', token: `${fieldName} < `, desc: t('Less than (<)'), keepOpen: true },
          { suffix: ': (', token: `${fieldName}: (`, desc: t('Match multiple values (OR)'), keepOpen: true },
          { suffix: ': * ', token: `${fieldName}: *`, desc: t('Has any value (exists)'), keepOpen: true },
        ]
      : [
          { suffix: ': ', token: `${fieldName}: `, desc: t('Equals or contains (: )'), keepOpen: true },
          { suffix: ': (', token: `${fieldName}: (`, desc: t('Match multiple values (OR)'), keepOpen: true },
          { suffix: ': * ', token: `${fieldName}: *`, desc: t('Has any value (exists)'), keepOpen: true },
        ];

    return rawOps
      .filter((op) => {
        if (!filterOpPrefix) return true;
        if (filterOpPrefix === '!') return false;
        return op.suffix.trimStart().startsWith(filterOpPrefix);
      })
      .map((op) => {
        const insertion = `${fieldName}${op.suffix}`;
        const { nextQuery, nextCursor } = spliceSuggestion(input, ctx.replaceStart, ctx.replaceEnd, insertion);
        return {
          key: `op:${fieldName}:${op.suffix.trim()}`,
          category: 'operator',
          nextQuery,
          nextCursor,
          displayToken: op.token.trimEnd(),
          description: op.desc,
          keepOpen: op.keepOpen,
        };
      });
  };

  const getFilteredFields = (query: string): EsFieldCapability[] => {
    const showSubfields = query.includes('.');
    const candidates = fields.filter((f) => f.searchable !== false && (showSubfields || !f.isSubfield));
    if (!query) {
      return candidates.slice(0, 20);
    }
    const q = query.toLowerCase();
    const starts: EsFieldCapability[] = [];
    const contains: EsFieldCapability[] = [];
    for (const f of candidates) {
      const lowerName = f.name.toLowerCase();
      if (lowerName.startsWith(q)) {
        starts.push(f);
      } else if (lowerName.includes(q)) {
        contains.push(f);
      }
    }
    return [...starts, ...contains].slice(0, 15);
  };

  // Stage 1: Field suggestions (+ exact-match operator shortcuts + free-text fallback)
  if (ctx.stage === 'field') {
    const exactField = ctx.partial ? findFieldMeta(ctx.partial, fields) : undefined;
    if (exactField) {
      items.push(...buildOperatorItems(exactField.name, exactField));
    }

    for (const f of getFilteredFields(ctx.partial)) {
      if (exactField && f.name === exactField.name) continue;
      items.push(buildFieldItem(f));
    }

    if (!lowerPartial || 'not'.startsWith(lowerPartial)) {
      const beforePrefix = input.slice(0, ctx.replaceStart).trimEnd();
      if (!/\bNOT$/i.test(beforePrefix)) {
        const { nextQuery, nextCursor } = spliceSuggestion(input, ctx.replaceStart, ctx.replaceEnd, 'NOT ');
        items.push({
          key: 'conn:NOT',
          category: 'connector',
          nextQuery,
          nextCursor,
          displayToken: 'NOT',
          description: t('Exclude matching records'),
          badge: 'logic',
          keepOpen: true,
        });
      }
    }

    if (ctx.partial.trim().length >= 2 && ctx.replaceStart === 0 && ctx.replaceEnd === input.length) {
      items.push({
        key: `freetext:${ctx.partial}`,
        category: 'free_text',
        nextQuery: input,
        nextCursor: input.length,
        displayToken: `"${ctx.partial}"`,
        description: t('Search text across all fields (Press Enter)'),
        badge: 'text',
        keepOpen: false,
        submitImmediately: true,
      });
    }

    return { context: ctx, items };
  }

  // Stage 2: Operator suggestions after `<field> `
  if (ctx.stage === 'operator' && ctx.field) {
    items.push(...buildOperatorItems(ctx.field, ctx.fieldMeta, ctx.partial));
    if (!ctx.partial) {
      for (const conn of [
        { token: 'AND ', label: 'AND', desc: t('Combine another condition (both match)') },
        { token: 'OR ', label: 'OR', desc: t('Match either condition') },
      ]) {
        const { nextQuery, nextCursor } = spliceSuggestion(input, cursorPos, cursorPos, conn.token);
        items.push({
          key: `op-conn:${conn.label}`,
          category: 'connector',
          nextQuery,
          nextCursor,
          displayToken: conn.label,
          description: conn.desc,
          badge: 'logic',
          keepOpen: true,
        });
      }
    }
    return { context: ctx, items };
  }

  // Stage 3: Value suggestions after `field: ` / `field >= ` / `field: (`
  if (ctx.stage === 'value' && ctx.field) {
    const seenLiterals = new Set<string>();

    const pushValueOption = (rawVal: string, desc: string, badge?: string, rawInsertionOverride?: string) => {
      if (lowerPartial && !rawVal.toLowerCase().includes(lowerPartial)) {
        return;
      }
      const literal = rawInsertionOverride ?? `${formatKqlValueLiteral(rawVal, ctx.fieldMeta)} `;
      if (seenLiterals.has(literal)) return;
      seenLiterals.add(literal);

      const { nextQuery, nextCursor } = spliceSuggestion(input, ctx.replaceStart, ctx.replaceEnd, literal);
      items.push({
        key: `val:${ctx.field}:${literal.trim()}`,
        category: 'value',
        nextQuery,
        nextCursor,
        displayToken: literal.trimEnd(),
        description: desc,
        badge,
        keepOpen: true,
      });
    };

    // Boolean literals
    if (ctx.fieldMeta?.type === 'boolean') {
      pushValueOption('true', t('Boolean true'), 'boolean');
      pushValueOption('false', t('Boolean false'), 'boolean');
    }

    // Relative time literals for date fields
    if (isDateEsField(ctx.fieldMeta)) {
      pushValueOption('now-15m', t('Last 15 minutes'), 'date', '"now-15m" ');
      pushValueOption('now-1h', t('Last 1 hour'), 'date', '"now-1h" ');
      pushValueOption('now-24h', t('Last 24 hours'), 'date', '"now-24h" ');
      pushValueOption('now-7d', t('Last 7 days'), 'date', '"now-7d" ');
    }

    // Real top values from Elasticsearch
    for (const bucket of topValueBuckets) {
      if (!bucket.value) continue;
      pushValueOption(bucket.value, t('Suggested value from data'), `${bucket.count}`);
    }

    // Sample values from loaded table rows as instant fallback
    for (const sampleVal of extractSampleValuesFromRows(ctx.field, sampleRows)) {
      pushValueOption(sampleVal, t('Sample value from loaded rows'));
    }

    // Special KQL helpers (`*` exists and `(` multi-value group) when operator is `:` outside a group
    if (ctx.operator === ':' && !ctx.insideFieldGroup) {
      if (!lowerPartial || '*'.startsWith(lowerPartial)) {
        pushValueOption('*', t('Has any value (exists)'), 'KQL', '* ');
      }
      if (!lowerPartial) {
        const { nextQuery, nextCursor } = spliceSuggestion(input, ctx.replaceStart, ctx.replaceEnd, '(');
        items.push({
          key: `val:${ctx.field}:group`,
          category: 'operator',
          nextQuery,
          nextCursor,
          displayToken: '(',
          description: t('Match multiple values (OR)'),
          badge: 'group',
          keepOpen: true,
        });
      }
    }

    return { context: ctx, items };
  }

  // Stage 4: Inside `field: ("a" ` -> suggest closing `)` or `OR `
  if (ctx.stage === 'group_connector') {
    const groupConnectors = [
      { insert: ') ', label: ')', desc: t('Finish value group') },
      { insert: 'OR ', label: 'OR', desc: t('Add another value to group') },
      { insert: 'AND NOT ', label: 'AND NOT', desc: t('Exclude value in group') },
    ];
    for (const gc of groupConnectors) {
      if (lowerPartial && !gc.label.toLowerCase().startsWith(lowerPartial)) continue;
      const { nextQuery, nextCursor } = spliceSuggestion(input, ctx.replaceStart, ctx.replaceEnd, gc.insert);
      items.push({
        key: `gconn:${gc.label}`,
        category: 'connector',
        nextQuery,
        nextCursor,
        displayToken: gc.label,
        description: gc.desc,
        badge: 'group',
        keepOpen: true,
      });
    }
    return { context: ctx, items };
  }

  // Stage 5: Connector stage after a completed clause (`status >= 500 `)
  const connectors = [
    { insert: 'AND ', label: 'AND', desc: t('Combine another condition (both match)') },
    { insert: 'OR ', label: 'OR', desc: t('Match either condition') },
    { insert: 'AND NOT ', label: 'AND NOT', desc: t('Exclude next condition') },
    ...(ctx.openExprParens > 0 ? [{ insert: ') ', label: ')', desc: t('Close condition group') }] : []),
  ];

  for (const conn of connectors) {
    if (lowerPartial && !conn.label.toLowerCase().startsWith(lowerPartial)) continue;
    const { nextQuery, nextCursor } = spliceSuggestion(input, ctx.replaceStart, ctx.replaceEnd, conn.insert);
    items.push({
      key: `conn:${conn.label}`,
      category: 'connector',
      nextQuery,
      nextCursor,
      displayToken: conn.label,
      description: conn.desc,
      badge: 'logic',
      keepOpen: true,
    });
  }

  // Auto-insert `AND ` when user starts typing a new field name directly after a completed clause
  if (ctx.needsLeadingAnd && ctx.partial) {
    for (const f of getFilteredFields(ctx.partial)) {
      items.push(buildFieldItem(f, 'AND '));
    }
  }

  return { context: ctx, items };
}
