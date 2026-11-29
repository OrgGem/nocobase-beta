// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { MAX_ROWS, assertSafeSelect, limitRows } from '../utils/sql-safety';

describe('sql safety', () => {
  it('allows a plain SELECT and strips trailing semicolons', () => {
    expect(assertSafeSelect('SELECT * FROM users')).toBe('SELECT * FROM users');
    expect(assertSafeSelect('SELECT * FROM users;  ')).toBe('SELECT * FROM users');
  });

  it('allows scalar REPLACE function while rejecting REPLACE INTO', () => {
    expect(assertSafeSelect("SELECT REPLACE(name, 'a', 'b') AS clean_name FROM users")).toContain('REPLACE');
    expect(() => assertSafeSelect('REPLACE INTO users (id) VALUES (1)')).toThrow();
  });

  it('allows a WITH (CTE) query', () => {
    expect(assertSafeSelect('WITH x AS (SELECT 1) SELECT * FROM x')).toContain('WITH');
  });

  it('strips leading comments', () => {
    expect(assertSafeSelect('-- comment\nSELECT 1')).toBe('SELECT 1');
    expect(assertSafeSelect('/* block */ SELECT 1')).toBe('SELECT 1');
  });

  it('allows keywords inside string literals', () => {
    expect(assertSafeSelect("SELECT 'DELETE' AS label")).toContain('label');
  });

  it('rejects DDL, DML, and side-effect DB functions', () => {
    const statements = [
      'DROP TABLE users',
      'INSERT INTO users VALUES (1)',
      'DELETE FROM users',
      'UPDATE users SET a = 1',
      'CREATE TABLE x (id int)',
      "SELECT nextval('users_id_seq')",
      'SELECT pg_terminate_backend(123)',
    ];
    for (const sql of statements) {
      expect(() => assertSafeSelect(sql)).toThrow();
    }
  });

  it('rejects multiple statements', () => {
    expect(() => assertSafeSelect('SELECT 1; SELECT 2')).toThrow('Multiple statements');
  });

  it('rejects PRAGMA', () => {
    expect(() => assertSafeSelect('PRAGMA table_info(users)')).toThrow();
  });

  it('rejects null bytes', () => {
    expect(() => assertSafeSelect('SELECT 1\x00')).toThrow();
  });

  it('wraps queries with dialect-aware row limits and strips semicolons', () => {
    expect(limitRows('SELECT * FROM users;')).toBe(`SELECT * FROM (SELECT * FROM users) __dpm LIMIT ${MAX_ROWS}`);
    expect(limitRows('SELECT * FROM users', 25, 'mssql')).toBe('SELECT TOP (25) * FROM (SELECT * FROM users) AS __dpm');
    expect(limitRows('SELECT * FROM users', 25, 'oracle')).toBe(
      'SELECT * FROM (SELECT * FROM users) __dpm FETCH FIRST 25 ROWS ONLY',
    );
  });
});
