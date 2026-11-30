// SPDX-License-Identifier: Apache-2.0

export interface SanitizeResult {
  sanitizedText: string;
  maskedCount: number;
  maskedTypes: string[];
}

export interface CompressedContextResult {
  text: string;
  originalLength: number;
  compressedLength: number;
  deduplicatedLines: number;
}

export interface NL2FilterResult {
  level?: 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';
  keyword?: string;
  collectionName?: string;
  statusCategory?: 'all' | 'success' | 'error';
  minDurationMs?: number;
  hours?: number;
}

const SANITIZE_PATTERNS: Array<{ type: string; regex: RegExp; replacement: string }> = [
  {
    type: 'jwt',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  {
    type: 'bearer_token',
    regex: /\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi,
    replacement: '$1[REDACTED_TOKEN]',
  },
  {
    type: 'api_key',
    regex: /\b(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    type: 'secret_kv',
    regex: /((?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)\s*[:=]\s*['"]?)([^'"\s,&}]+)/gi,
    replacement: '$1[REDACTED_SECRET]',
  },
  {
    type: 'email',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    type: 'ipv4',
    regex: /\b(?!(?:127\.0\.0\.1|0\.0\.0\.0)\b)(?:\d{1,3}\.){3}\d{1,3}\b/g,
    replacement: '[REDACTED_IP]',
  },
];

export function sanitizeLogText(rawText: string): SanitizeResult {
  if (!rawText) {
    return { sanitizedText: '', maskedCount: 0, maskedTypes: [] };
  }

  let text = rawText;
  let maskedCount = 0;
  const types = new Set<string>();

  for (const rule of SANITIZE_PATTERNS) {
    const matches = text.match(rule.regex);
    if (matches && matches.length > 0) {
      maskedCount += matches.length;
      types.add(rule.type);
      text = text.replace(rule.regex, rule.replacement);
    }
  }

  return {
    sanitizedText: text,
    maskedCount,
    maskedTypes: [...types],
  };
}

export function compressLogContext(rawText: string, maxChars = 8000): CompressedContextResult {
  const originalLength = rawText.length;
  const lines = rawText.split(/\r?\n/);
  const out: string[] = [];
  let deduplicatedLines = 0;
  let prevNormalized = '';
  let repeatCount = 0;

  const normalizeSignature = (line: string) =>
    line
      .replace(/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<TS>')
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '<UUID>')
      .trim();

  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (!trimmed) continue;
    const sig = normalizeSignature(trimmed);
    if (sig && sig === prevNormalized) {
      repeatCount += 1;
      deduplicatedLines += 1;
      continue;
    }
    if (repeatCount > 0) {
      out.push(`  ... [repeated ${repeatCount} more times]`);
      repeatCount = 0;
    }
    prevNormalized = sig;
    out.push(trimmed.length > 1200 ? `${trimmed.slice(0, 1200)}...` : trimmed);
  }
  if (repeatCount > 0) {
    out.push(`  ... [repeated ${repeatCount} more times]`);
  }

  let joined = out.join('\n');
  if (joined.length > maxChars) {
    const half = Math.floor(maxChars / 2) - 40;
    joined = `${joined.slice(0, half)}\n... [truncated ${joined.length - maxChars} chars] ...\n${joined.slice(-half)}`;
  }

  return {
    text: joined,
    originalLength,
    compressedLength: joined.length,
    deduplicatedLines,
  };
}

export function heuristicNLToFilter(query: string): NL2FilterResult {
  const q = query.trim();
  const lower = q.toLowerCase();
  const result: NL2FilterResult = {};

  if (/\b(error|errors|exception|crash|fail|failed|500|5xx|lỗi|异常|报错|错误)\b/i.test(lower)) {
    result.level = 'ERROR';
    result.statusCategory = 'error';
  } else if (/\b(warn|warning|cảnh báo|警告)\b/i.test(lower)) {
    result.level = 'WARN';
  } else if (/\b(debug|trace|调试)\b/i.test(lower)) {
    result.level = 'DEBUG';
  }

  const msMatch = lower.match(/(?:>|over|above|hơn|trên|超过|大于)\s*(\d+)\s*(ms|s|sec|seconds|giây|秒)/i);
  if (msMatch) {
    const num = Number(msMatch[1]);
    const unit = msMatch[2].toLowerCase();
    result.minDurationMs = unit.startsWith('m') ? num : num * 1000;
  } else if (/\b(slow|chậm|慢)\b/i.test(lower)) {
    result.minDurationMs = 500;
  }

  const hourMatch = lower.match(/(\d+)\s*(?:h|hr|hrs|hour|hours|giờ|tiếng|小时)/i);
  if (hourMatch) {
    result.hours = Math.min(720, Math.max(1, Number(hourMatch[1])));
  } else if (/\b(today|hôm nay|今天)\b/i.test(lower)) {
    result.hours = 24;
  } else if (/\b(week|7\s*days|tuần|7天|一周)\b/i.test(lower)) {
    result.hours = 168;
  }

  const tableMatch = q.match(
    /\b(?:on\s+(?:table|collection)|trên\s+bảng|table|collection|bảng|on|表)\s+[`"']?([A-Za-z_][A-Za-z0-9_]*)[`"']?/i,
  );
  if (tableMatch && tableMatch[1]) {
    result.collectionName = tableMatch[1];
  }

  const quotedKeyword = q.match(/["']([^"']{2,80})["']/);
  if (quotedKeyword && quotedKeyword[1]) {
    result.keyword = quotedKeyword[1];
  }

  return result;
}
