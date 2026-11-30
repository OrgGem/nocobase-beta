/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import type { Application } from '@nocobase/server';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import { JOB_STATUS, type FlowNodeModel, type Processor } from '@nocobase/plugin-workflow';
import { describe, expect, it, vi } from 'vitest';
import { CRYPTO_ALGORITHMS } from '../../shared/workflow';
import { executeWorkflowCrypto } from '../services/workflow-crypto';
import { CryptoToolkitInstruction } from '../workflow-instruction';

const secret = randomBytes(32).toString('base64');
const rowValues = {
  kind: 'aes-256',
  direction: 'own',
  purpose: 'both',
  privateEnvVar: 'CRYPTO_TOOLKIT_WORKFLOW_PRIVATE',
};

function fixture(row: Record<string, unknown> | null = rowValues, envSecret = secret) {
  const findOne = vi.fn(async () => row && { get: (field: string) => row[field] });
  const app = {
    environment: { getVariables: () => ({ WORKFLOW_AES: envSecret, CRYPTO_TOOLKIT_WORKFLOW_PRIVATE: envSecret }) },
    db: { getRepository: () => ({ findOne }) },
    i18n: { t: (key: string) => key },
  } as unknown as Application;
  const instruction = new CryptoToolkitInstruction({ app } as WorkflowPlugin);
  return { app, findOne, instruction };
}

const envConfig = { keySource: 'env', keyRef: 'WORKFLOW_AES' };

describe('workflow AES', () => {
  it.each(['aes-256-gcm', 'aes-256-cbc'])(
    'round-trips the 1 MiB boundary with hex encoding for %s',
    async (algorithm) => {
      const { app } = fixture();
      const config = { ...envConfig, algorithm, encoding: 'hex' };
      const input = 'a'.repeat(1024 * 1024);
      const encrypted = await executeWorkflowCrypto(app, { ...config, input });
      expect(await executeWorkflowCrypto(app, { ...config, operation: 'decrypt', input: encrypted })).toBe(input);
    },
  );
  it.each(CRYPTO_ALGORITHMS)('round-trips %s with base64 and hex wire encoding', async (algorithm) => {
    const { app } = fixture(null, randomBytes(Number(algorithm.split('-')[1]) / 8).toString('base64'));
    for (const encoding of ['base64', 'hex']) {
      const config = { ...envConfig, algorithm, encoding };
      const input = { message: 'Xin chào 🔐', number: 0, flag: false };
      const encrypted = await executeWorkflowCrypto(app, { ...config, input });
      expect(await executeWorkflowCrypto(app, { ...config, operation: 'decrypt', input: encrypted })).toEqual(input);
      expect(
        await executeWorkflowCrypto(app, { ...config, operation: 'decrypt', input: encrypted, autoParseJson: false }),
      ).toBe(JSON.stringify(input));
    }
  });

  it.each(['', 0, false, null])('preserves valid falsy input %s', async (input) => {
    const { app } = fixture();
    const encrypted = await executeWorkflowCrypto(app, { ...envConfig, input });
    expect(await executeWorkflowCrypto(app, { ...envConfig, operation: 'decrypt', input: encrypted })).toEqual(input);
  });

  it('uses the existing toolkit AES key without exposing or hashing its secret', async () => {
    const { app, findOne } = fixture();
    const input = await executeWorkflowCrypto(app, { keyRef: 'partner-api', input: 'payload' });
    expect(findOne).toHaveBeenCalledWith({ filter: { name: 'partner-api', enabled: true } });
    const [iv, tag, ciphertext] = String(input)
      .split(':')
      .map((part) => Buffer.from(part, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'base64'), iv);
    decipher.setAuthTag(tag);
    expect(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString()).toBe('payload');
    expect(input).not.toContain(secret);
  });

  it.each(['raw', 'hash'])('decrypts external IV-prefixed and colon CBC with %s keys', async (keyMode) => {
    const value = '0123456789abcdef0123456789abcdef';
    const key = keyMode === 'hash' ? createHash('sha256').update(value).digest() : Buffer.from(value);
    const { app } = fixture(null, value);
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    const ciphertext = Buffer.concat([cipher.update('{"id":42}'), cipher.final()]);
    const config = { ...envConfig, operation: 'decrypt', algorithm: 'aes-256-cbc', keyMode, keyEncoding: 'utf8' };
    for (const input of [
      Buffer.concat([iv, ciphertext]).toString('base64'),
      [iv, ciphertext].map((p) => p.toString('base64')).join(':'),
    ]) {
      expect(await executeWorkflowCrypto(app, { ...config, input })).toEqual({ id: 42 });
    }
  });

  it('decodes hexadecimal keys and uses a new IV on every encryption', async () => {
    const { app } = fixture(null, Buffer.from(secret, 'base64').toString('hex'));
    const config = { ...envConfig, keyEncoding: 'hex', input: 'same input' };
    const first = await executeWorkflowCrypto(app, config);
    expect(await executeWorkflowCrypto(app, config)).not.toBe(first);
    expect(await executeWorkflowCrypto(app, { ...config, operation: 'decrypt', input: first })).toBe('same input');
  });

  it('rejects tampering, shortened authentication tags and the wrong key', async () => {
    const { app } = fixture();
    const encrypted = String(await executeWorkflowCrypto(app, { ...envConfig, input: 'private input' }));
    for (const index of [0, 1, 2]) {
      const parts = encrypted.split(':');
      const bytes = Buffer.from(parts[index], 'base64');
      bytes[0] ^= 1;
      parts[index] = bytes.toString('base64');
      await expect(
        executeWorkflowCrypto(app, { ...envConfig, operation: 'decrypt', input: parts.join(':') }),
      ).rejects.toThrow('AES decryption failed');
    }
    const parts = encrypted.split(':');
    parts[1] = Buffer.alloc(4).toString('base64');
    await expect(
      executeWorkflowCrypto(app, { ...envConfig, operation: 'decrypt', input: parts.join(':') }),
    ).rejects.toThrow('Invalid AES ciphertext format');
    await expect(
      executeWorkflowCrypto(fixture(null, randomBytes(32).toString('base64')).app, {
        ...envConfig,
        operation: 'decrypt',
        input: encrypted,
      }),
    ).rejects.toThrow('AES decryption failed');
  });

  it.each([
    { operation: 'other' },
    { algorithm: 'des' },
    { encoding: 'utf8' },
    { keyMode: 'auto' },
    { keySource: 'literal' },
    { keyEncoding: 'binary' },
    { autoParseJson: 'false' },
    { input: undefined },
    { input: 'x'.repeat(1024 * 1024 + 1) },
    { keyRef: 'MISSING_CRYPTO_TEST_KEY' },
    { operation: 'decrypt', input: {} },
    { operation: 'decrypt', input: '%%:%%:%%' },
    { operation: 'decrypt', encoding: 'hex', input: 'ab:cd:ef:ab' },
  ])('rejects invalid input/configuration %#', async (override) => {
    const { instruction } = fixture();
    const result = await instruction.test({ ...envConfig, input: 'payload', ...override });
    expect(result.status).toBe(JOB_STATUS.ERROR);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it.each([
    null,
    { ...rowValues, kind: 'rsa-4096' },
    { ...rowValues, direction: 'partner' },
    { ...rowValues, purpose: 'sign' },
    { ...rowValues, privateEnvVar: 'UNMANAGED' },
  ])('rejects unavailable or inappropriate toolkit keys %#', async (row) => {
    const { instruction } = fixture(row);
    expect((await instruction.test({ keyRef: 'key', input: 'text' })).status).toBe(JOB_STATUS.ERROR);
  });

  it('rejects short keys, malformed base64 and managed AES-256 keys used with AES-128', async () => {
    for (const value of ['', 'a'.repeat(16), secret + '!']) {
      expect((await fixture(null, value).instruction.test({ ...envConfig, input: 'text' })).status).toBe(
        JOB_STATUS.ERROR,
      );
    }
    expect((await fixture().instruction.test({ keyRef: 'key', input: 'text', algorithm: 'aes-128-gcm' })).status).toBe(
      JOB_STATUS.ERROR,
    );
  });

  it('resolves input and key-reference variables and sanitizes unexpected failures', async () => {
    const { instruction, findOne } = fixture();
    const getParsedValue = vi.fn((value: unknown) => (value === 'input-expression' ? { id: 42 } : 'key'));
    const result = await instruction.run(
      { id: 7, config: { input: 'input-expression', keyRef: 'key-expression' } } as FlowNodeModel,
      null,
      { getParsedValue } as unknown as Processor,
    );
    expect(result.status).toBe(JOB_STATUS.RESOLVED);
    expect(getParsedValue).toHaveBeenCalledWith('input-expression', 7);
    expect(getParsedValue).toHaveBeenCalledWith('key-expression', 7);
    findOne.mockRejectedValueOnce(new Error(secret));
    expect(await instruction.test({ keyRef: 'key', input: 'text' })).toEqual({
      status: JOB_STATUS.ERROR,
      result: { error: 'Crypto operation failed.' },
    });
    getParsedValue.mockImplementationOnce(() => {
      throw new Error(secret);
    });
    expect(
      await instruction.run({ id: 7, config: {} } as FlowNodeModel, null, { getParsedValue } as unknown as Processor),
    ).toEqual({ status: JOB_STATUS.ERROR, result: { error: 'Could not resolve crypto workflow variables.' } });
  });
});
