/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import path from 'path';

export interface KemInstance {
  keygen(seed?: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array };
  encapsulate(publicKey: Uint8Array, msg?: Uint8Array): { cipherText: Uint8Array; sharedSecret: Uint8Array };
  decapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Uint8Array;
  lengths?: {
    publicKey?: number;
    secretKey?: number;
    cipherText?: number;
    seed?: number;
    msg?: number;
  };
}

export interface DsaInstance {
  keygen(seed?: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array };
  sign(msg: Uint8Array, secretKey: Uint8Array): Uint8Array;
  verify(signature: Uint8Array, msg: Uint8Array, publicKey: Uint8Array): boolean;
  lengths?: {
    publicKey?: number;
    secretKey?: number;
    signature?: number;
    seed?: number;
  };
}

export interface Argon2Options {
  t: number;
  m: number;
  p: number;
  dkLen?: number;
  maxmem?: number;
}

interface NobleCryptoModule {
  ml_kem768: KemInstance;
  ml_kem768_x25519: KemInstance;
  ml_dsa65: DsaInstance;
  argon2id(password: string | Uint8Array, salt: string | Uint8Array, opts: Argon2Options): Uint8Array;
  argon2idAsync(password: string | Uint8Array, salt: string | Uint8Array, opts: Argon2Options): Promise<Uint8Array>;
  blake3(msg: string | Uint8Array, opts?: { dkLen?: number; key?: Uint8Array }): Uint8Array;
}

export function resolveNobleRuntimePath(): string {
  try {
    return require.resolve('./noble-crypto-runtime');
  } catch {
    return require.resolve(path.resolve(__dirname, '../../../src/server/vendor/noble-crypto-runtime.js'));
  }
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const runtime = require(resolveNobleRuntimePath()) as NobleCryptoModule;

export const ml_kem768: KemInstance = runtime.ml_kem768;
export const ml_kem768_x25519: KemInstance = runtime.ml_kem768_x25519;
export const ml_dsa65: DsaInstance = runtime.ml_dsa65;
export const argon2id = runtime.argon2id;
export const argon2idAsync = runtime.argon2idAsync;
export const blake3 = runtime.blake3;
