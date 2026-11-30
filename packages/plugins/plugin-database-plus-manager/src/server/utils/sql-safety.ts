// SPDX-License-Identifier: Apache-2.0

export const MAX_ROWS = 200;

const FORBIDDEN_WORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'CREATE',
  'MERGE',
  'GRANT',
  'REVOKE',
  'VACUUM',
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'CALL',
  'EXEC',
  'EXECUTE',
  'SET',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'LOCK',
  'COPY',
  'RENAME',
  'INTO',
  'OUTFILE',
  'DUMPFILE',
]);

const FORBIDDEN_FUNCTIONS = new Set([
  'NEXTVAL',
  'SETVAL',
  'PG_TERMINATE_BACKEND',
  'PG_CANCEL_BACKEND',
  'PG_RELOAD_CONF',
  'PG_ROTATE_LOGFILE',
  'PG_ADVISORY_LOCK',
  'PG_ADVISORY_XACT_LOCK',
  'PG_SLEEP',
  'LO_IMPORT',
  'LO_EXPORT',
  'LO_UNLINK',
  'DBLINK',
  'DBLINK_EXEC',
  'PG_READ_FILE',
  'PG_READ_BINARY_FILE',
  'PG_LS_DIR',
]);

function stripLeadingComments(sql: string): string {
  let result = sql.replace(/^\s+/, '');
  for (;;) {
    if (result.startsWith('--')) {
      const newline = result.indexOf('\n');
      result = newline === -1 ? '' : result.slice(newline + 1).replace(/^\s+/, '');
    } else if (result.startsWith('/*')) {
      const end = result.indexOf('*/', 2);
      result = end === -1 ? '' : result.slice(end + 2).replace(/^\s+/, '');
    } else {
      return result;
    }
  }
}

function hasMultipleStatements(sql: string): boolean {
  let single = false;
  let double = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'" && !double) {
      if (single && sql[i + 1] === "'") {
        i += 1;
        continue;
      }
      single = !single;
    } else if (ch === '"' && !single) {
      double = !double;
    } else if (ch === ';' && !single && !double) {
      return true;
    }
  }
  return false;
}

function nextNonSpaceChar(sql: string, start: number): string {
  for (let idx = start; idx < sql.length; idx += 1) {
    if (!/\s/.test(sql[idx])) return sql[idx];
  }
  return '';
}

function containsForbiddenToken(sql: string): { found: boolean; word?: string } {
  let single = false;
  let double = false;
  let backtick = false;
  let word = '';
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (single) {
      if (ch === "'") {
        if (sql[i + 1] === "'") i += 1;
        else single = false;
      }
      continue;
    }
    if (double) {
      if (ch === '"') double = false;
      continue;
    }
    if (backtick) {
      if (ch === '`') backtick = false;
      continue;
    }
    if (ch === "'") single = true;
    else if (ch === '"') double = true;
    else if (ch === '`') backtick = true;
    else if (/[A-Za-z0-9_]/.test(ch)) word += ch;
    else {
      if (word) {
        const upper = word.toUpperCase();
        if (FORBIDDEN_WORDS.has(upper)) {
          return { found: true, word };
        }
        if (FORBIDDEN_FUNCTIONS.has(upper) && nextNonSpaceChar(sql, i) === '(') {
          return { found: true, word };
        }
      }
      word = '';
    }
  }
  if (word && FORBIDDEN_WORDS.has(word.toUpperCase())) {
    return { found: true, word };
  }
  return { found: false };
}

function badSqlError(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

export function assertSafeSelect(sql: unknown): string {
  if (typeof sql !== 'string') throw badSqlError('SQL must be a string');
  if (sql.includes('\0')) throw badSqlError('SQL must not contain null bytes');

  const raw = stripLeadingComments(sql.trim()).trim();
  if (!raw) throw badSqlError('SQL is required');

  const statement = raw.replace(/;+\s*$/, '').trim();
  if (!statement) throw badSqlError('SQL is required');

  if (hasMultipleStatements(statement)) {
    throw badSqlError('Multiple statements are not allowed');
  }

  const firstToken = statement.match(/^[A-Za-z]+/)?.[0]?.toUpperCase();
  if (firstToken !== 'SELECT' && firstToken !== 'WITH') {
    throw badSqlError(`Only SELECT queries are allowed (got ${firstToken || 'nothing'})`);
  }

  const forbidden = containsForbiddenToken(statement);
  if (forbidden.found) {
    throw badSqlError(`Keyword "${forbidden.word}" is not allowed in read-only queries`);
  }

  return statement;
}

export function normalizeSqlLimit(value: unknown, fallback = MAX_ROWS): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(MAX_ROWS, Math.max(1, Math.trunc(parsed)));
}

/** Upper-cased words outside quotes, identifiers and parentheses, in order, with their start offsets. */
function topLevelWords(sql: string): { words: string[]; starts: number[] } {
  const words: string[] = [];
  const starts: number[] = [];
  let depth = 0;
  let single = false;
  let double = false;
  let backtick = false;
  let bracket = false;
  let word = '';
  let start = 0;
  const flush = () => {
    if (word && depth === 0) {
      words.push(word.toUpperCase());
      starts.push(start);
    }
    word = '';
  };

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (single) {
      if (ch === "'") {
        if (sql[i + 1] === "'") i += 1;
        else single = false;
      }
      continue;
    }
    if (double) {
      if (ch === '"') double = false;
      continue;
    }
    if (backtick) {
      if (ch === '`') backtick = false;
      continue;
    }
    if (bracket) {
      if (ch === ']') bracket = false;
      continue;
    }

    if (ch === "'") single = true;
    else if (ch === '"') double = true;
    else if (ch === '`') backtick = true;
    else if (ch === '[') bracket = true;
    else if (/[A-Za-z0-9_]/.test(ch)) {
      if (!word) start = i;
      word += ch;
    } else {
      flush();
      if (ch === '(') depth += 1;
      else if (ch === ')') depth = Math.max(0, depth - 1);
    }
  }
  flush();
  return { words, starts };
}

export function limitRows(sql: string, limit = MAX_ROWS, dialect?: string): string {
  const cleanSql = sql.replace(/;+\s*$/, '').trim();
  const safeLimit = normalizeSqlLimit(limit, MAX_ROWS);
  if (dialect === 'mssql') {
    const { words, starts } = topLevelWords(cleanSql);
    const hasOrderBy = words.some((word, i) => word === 'ORDER' && words[i + 1] === 'BY');
    const hasTop = words.some(
      (word, i) =>
        word === 'TOP' &&
        (words[i - 1] === 'SELECT' || (['DISTINCT', 'ALL'].includes(words[i - 1]) && words[i - 2] === 'SELECT')),
    );
    const hasOffset = words.some(
      (word, i) => word === 'OFFSET' && ['ROW', 'ROWS'].some((rows) => [words[i + 1], words[i + 2]].includes(rows)),
    );
    if (hasOrderBy && !hasTop && !hasOffset) {
      return `${cleanSql} OFFSET 0 ROWS FETCH NEXT ${safeLimit} ROWS ONLY`;
    }
    // ORDER BY is valid inside a derived table or CTE only when TOP/OFFSET is present, so the user's paging still gets capped.
    if (words[0] !== 'WITH') {
      return `SELECT TOP (${safeLimit}) * FROM (${cleanSql}) AS __dpm`;
    }
    // A CTE cannot be nested in a derived table: move the main query into one more CTE and cap that instead.
    const main = words.indexOf('SELECT');
    if (main < 0) return cleanSql;
    const ctes = cleanSql.slice(0, starts[main]).trimEnd();
    return `${ctes}, __dpm AS (${cleanSql.slice(starts[main])}) SELECT TOP (${safeLimit}) * FROM __dpm`;
  }
  if (dialect === 'oracle') {
    return `SELECT * FROM (${cleanSql}) __dpm FETCH FIRST ${safeLimit} ROWS ONLY`;
  }
  return `SELECT * FROM (${cleanSql}) __dpm LIMIT ${safeLimit}`;
}
