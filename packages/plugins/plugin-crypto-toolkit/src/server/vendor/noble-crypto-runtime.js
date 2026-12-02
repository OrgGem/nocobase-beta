/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/* eslint-disable */
/**
 * Vendored pure-JS cryptographic primitives from audited @noble packages:
 * - @noble/post-quantum@0.7.1 (NIST FIPS 203 ML-KEM-768, X-Wing X25519+ML-KEM-768, NIST FIPS 204 ML-DSA-65)
 * - @noble/hashes@2.4.0 (RFC 9106 Argon2id, BLAKE3)
 *
 * Copyright (c) 2022-2026 Paul Miller (https://paulmillr.com)
 * SPDX-License-Identifier: MIT
 */
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
    for (var name in all) __defProp(target, name, { get: all[name], enumerable: !0 });
  },
  __copyProps = (to, from, except, desc) => {
    if ((from && typeof from == 'object') || typeof from == 'function')
      for (let key of __getOwnPropNames(from))
        !__hasOwnProp.call(to, key) &&
          key !== except &&
          __defProp(to, key, {
            get: () => from[key],
            enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable,
          });
    return to;
  };
var __toCommonJS = (mod2) => __copyProps(__defProp({}, '__esModule', { value: !0 }), mod2);

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/entry.mjs
var entry_exports = {};
__export(entry_exports, {
  argon2id: () => argon2id,
  argon2idAsync: () => argon2idAsync,
  blake3: () => blake3,
  ml_dsa65: () => ml_dsa65,
  ml_kem768: () => ml_kem768,
  ml_kem768_x25519: () => ml_kem768_x25519,
});
module.exports = __toCommonJS(entry_exports);

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/hashes/_u64.js
var U32_MASK64 = /* @__PURE__ */ (() => BigInt(4294967295))(),
  _32n = /* @__PURE__ */ BigInt(32);
function fromBig(n, le = !1) {
  return le
    ? { h: Number(n & U32_MASK64), l: Number((n >> _32n) & U32_MASK64) }
    : { h: Number((n >> _32n) & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
}
function split(lst, le = !1) {
  let len = lst.length,
    Ah = new Uint32Array(len),
    Al = new Uint32Array(len);
  for (let i = 0; i < len; i++) {
    let { h, l } = fromBig(lst[i], le);
    [Ah[i], Al[i]] = [h, l];
  }
  return [Ah, Al];
}
var fromNumH = (n) => (n / 2 ** 32) | 0,
  fromNumL = (n) => n >>> 0;
var rotrSH = (h, l, s) => (h >>> s) | (l << (32 - s)),
  rotrSL = (h, l, s) => (h << (32 - s)) | (l >>> s),
  rotrBH = (h, l, s) => (h << (64 - s)) | (l >>> (s - 32)),
  rotrBL = (h, l, s) => (h >>> (s - 32)) | (l << (64 - s)),
  rotr32H = (_h, l) => l,
  rotr32L = (h, _l) => h;
function add(Ah, Al, Bh, Bl) {
  let l = (Al >>> 0) + (Bl >>> 0);
  return { h: (Ah + Bh + ((l / 2 ** 32) | 0)) | 0, l: l | 0 };
}
var add3L = (Al, Bl, Cl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0),
  add3H = (low, Ah, Bh, Ch) => (Ah + Bh + Ch + ((low / 2 ** 32) | 0)) | 0;

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/hashes/utils.js
function isBytes(a) {
  return (
    a instanceof Uint8Array ||
    (ArrayBuffer.isView(a) &&
      a.constructor.name === 'Uint8Array' &&
      'BYTES_PER_ELEMENT' in a &&
      a.BYTES_PER_ELEMENT === 1)
  );
}
var atitle = (title) => (title ? `"${title}" ` : '');
function anumber(n, title = '') {
  if (typeof n != 'number') throw new TypeError(atitle(title) + 'expected number, got ' + typeof n);
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(atitle(title) + 'expected integer >= 0, got ' + n);
  return n;
}
function abool(value, title = '') {
  if (typeof value != 'boolean') throw new TypeError(atitle(title) + 'expected boolean, got type=' + typeof value);
  return value;
}
function abytes(value, length, title = '') {
  if (isBytes(value) && (length === void 0 || value.length === length)) return value;
  length !== void 0 && anumber(length, 'length');
  let bytes = isBytes(value),
    ofLen = length !== void 0 ? ` of length ${length}` : '',
    got = bytes ? `length=${value.length}` : `type=${typeof value}`,
    message = atitle(title) + 'expected Uint8Array' + ofLen + ', got ' + got;
  throw bytes ? new RangeError(message) : new TypeError(message);
}
function copyBytes(bytes) {
  return Uint8Array.from(abytes(bytes));
}
function ahash(h) {
  if (typeof h != 'function' || typeof h.create != 'function')
    throw new TypeError('expected hash wrapped by utils.createHasher');
  if ((anumber(h.outputLen), anumber(h.blockLen), h.outputLen < 1 || h.blockLen < 1))
    throw new Error('hash blockLen / outputLen must be >= 1');
}
var aobject = (value, label) => {
    if (value === null || typeof value != 'object' || Array.isArray(value))
      throw new TypeError((label === 'object' ? '' : `"${label}" `) + 'expected object, got type=' + typeof value);
  },
  aopts = (value, label) => {
    aobject(value, label);
    let proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new TypeError(`"${label}" expected plain object`);
    if (Object.hasOwn(value, '__proto__')) throw new TypeError(`"${label}.__proto__" is not allowed`);
  };
function aexists(instance, checkFinished = !0) {
  if (instance.destroyed) throw new Error('hash was destroyed');
  if (checkFinished && instance.finished) throw new Error('digest() was already called');
}
function aoutput(out, instance) {
  abytes(out, void 0, 'output');
  let min = instance.outputLen;
  if (!(out.length >= min)) throw new RangeError('"output" expected length >= ' + min);
}
function u8(arr) {
  return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
}
function u32(arr) {
  return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) arrays[i].fill(0);
}
function rotr(word, shift) {
  return (word << (32 - shift)) | (word >>> shift);
}
var isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
function byteSwap(word) {
  return ((word << 24) & 4278190080) | ((word << 8) & 16711680) | ((word >>> 8) & 65280) | ((word >>> 24) & 255);
}
var swap8IfBE = isLE ? (n) => n : (n) => byteSwap(n) >>> 0;
function byteSwap32(arr) {
  for (let i = 0; i < arr.length; i++) arr[i] = byteSwap(arr[i]);
  return arr;
}
var swap32IfBE = isLE ? (u) => u : byteSwap32,
  hasHexBuiltin = /* @__PURE__ */ (() =>
    // @ts-ignore
    typeof Uint8Array.from([]).toHex == 'function' && typeof Uint8Array.fromHex == 'function')(),
  hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
function bytesToHex(bytes) {
  if ((abytes(bytes), hasHexBuiltin)) return bytes.toHex();
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += hexes[bytes[i]];
  return hex;
}
function asciiToBase16(ch) {
  return ch >= 48 && ch <= 57
    ? ch - 48
    : ch >= 65 && ch <= 70
    ? ch - (65 - 10)
    : ch >= 97 && ch <= 102
    ? ch - (97 - 10)
    : void 0;
}
function hexToBytes(hex) {
  if (typeof hex != 'string') throw new TypeError('hex string expected, got ' + typeof hex);
  if (hasHexBuiltin)
    try {
      return Uint8Array.fromHex(hex);
    } catch (error) {
      throw error instanceof SyntaxError ? new RangeError(error.message) : error;
    }
  let hl = hex.length,
    al = hl / 2;
  if (hl % 2) throw new RangeError('hex string expected, got unpadded hex of length ' + hl);
  let array = new Uint8Array(al);
  for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
    let n1 = asciiToBase16(hex.charCodeAt(hi)),
      n2 = asciiToBase16(hex.charCodeAt(hi + 1));
    if (n1 === void 0 || n2 === void 0) {
      let char = hex[hi] + hex[hi + 1];
      throw new RangeError('hex string expected, got non-hex character "' + char + '" at index ' + hi);
    }
    array[ai] = n1 * 16 + n2;
  }
  return array;
}
function nextTick(onReject) {
  let host = globalThis;
  if (typeof host.scheduler?.yield == 'function') {
    let promise = host.scheduler.yield();
    return onReject && promise.catch(onReject), promise;
  }
  return new Promise((resolve) => host.setTimeout(resolve, 0));
}
function utf8ToBytes(str) {
  if (typeof str != 'string') throw new TypeError('string expected');
  let encoded = new TextEncoder().encode(str);
  try {
    return new Uint8Array(encoded);
  } finally {
    clean(encoded);
  }
}
function kdfInputToBytes(data, errorTitle = '') {
  return typeof data == 'string' ? utf8ToBytes(data) : abytes(data, void 0, errorTitle);
}
function concatBytes(...arrays) {
  let sum = 0;
  for (let i = 0; i < arrays.length; i++) {
    let a = arrays[i];
    abytes(a), (sum += a.length);
  }
  let res = new Uint8Array(sum);
  for (let i = 0, pad = 0; i < arrays.length; i++) {
    let a = arrays[i];
    res.set(a, pad), (pad += a.length);
  }
  return res;
}
function checkOpts(defaults, opts2, title = 'opts') {
  return (
    aopts(defaults, 'defaults'),
    opts2 !== void 0 && aopts(opts2, title),
    Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts2)
  );
}
function createHasher(hashCons, info = {}) {
  if (typeof hashCons != 'function') throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons);
  info = checkOpts({}, info, 'info');
  let hashC = (msg, opts2) => hashCons(opts2).update(msg).digest(),
    tmp = hashCons(void 0);
  return (
    (hashC.outputLen = tmp.outputLen),
    (hashC.blockLen = tmp.blockLen),
    (hashC.canXOF = tmp.canXOF),
    (hashC.create = (opts2) => hashCons(opts2)),
    Object.assign(hashC, info),
    Object.freeze(hashC)
  );
}
function randomBytes(bytesLength = 32) {
  anumber(bytesLength, 'bytesLength');
  let cr = typeof globalThis == 'object' ? globalThis.crypto : null;
  if (typeof cr?.getRandomValues != 'function') throw new Error('crypto.getRandomValues must be defined');
  if (bytesLength > 65536) throw new RangeError(`"bytesLength" expected <= 65536, got ${bytesLength}`);
  return cr.getRandomValues(new Uint8Array(bytesLength));
}
var oidNist = (suffix) => ({
  // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
  // Larger suffix values would need base-128 OID encoding and a different length byte.
  oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix]),
});

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/hashes/sha3.js
var _0n = BigInt(0),
  _1n = BigInt(1),
  _2n = BigInt(2),
  _7n = BigInt(7),
  _256n = BigInt(256),
  _0x71n = BigInt(113),
  SHA3_PI = [],
  SHA3_ROTL = [],
  _SHA3_IOTA = [];
for (let round = 0, R = _1n, x = 1, y = 0; round < 24; round++) {
  ([x, y] = [y, (2 * x + 3 * y) % 5]),
    SHA3_PI.push(2 * (5 * y + x)),
    SHA3_ROTL.push((((round + 1) * (round + 2)) / 2) % 64);
  let t = _0n;
  for (let j = 0; j < 7; j++)
    (R = ((R << _1n) ^ ((R >> _7n) * _0x71n)) % _256n), R & _2n && (t ^= _1n << ((_1n << BigInt(j)) - _1n));
  _SHA3_IOTA.push(t);
}
var IOTAS = split(_SHA3_IOTA, !0),
  SHA3_IOTA_H = IOTAS[0],
  SHA3_IOTA_L = IOTAS[1],
  rotlSH = (h, l, s) => (h << s) | (l >>> (32 - s)),
  rotlSL = (h, l, s) => (l << s) | (h >>> (32 - s)),
  rotlBH = (h, l, s) => (l << (s - 32)) | (h >>> (64 - s)),
  rotlBL = (h, l, s) => (h << (s - 32)) | (l >>> (64 - s)),
  rotlH = (h, l, s) => (s > 32 ? rotlBH(h, l, s) : rotlSH(h, l, s)),
  rotlL = (h, l, s) => (s > 32 ? rotlBL(h, l, s) : rotlSL(h, l, s)),
  B = new Uint32Array(5 * 2);
function keccakP(s, rounds = 24) {
  if (!(s instanceof Uint32Array)) throw new TypeError('"s" expected Uint32Array(50), got type=' + typeof s);
  if (s.length !== 50) throw new RangeError('"s" expected Uint32Array(50), got length=' + s.length);
  if ((anumber(rounds, 'rounds'), rounds < 1 || rounds > 24)) throw new Error('"rounds" expected integer 1..24');
  for (let round = 24 - rounds; round < 24; round++) {
    for (let x = 0; x < 10; x++) B[x] = s[x] ^ s[x + 10] ^ s[x + 20] ^ s[x + 30] ^ s[x + 40];
    for (let x = 0; x < 10; x += 2) {
      let idx1 = (x + 8) % 10,
        idx0 = (x + 2) % 10,
        B0 = B[idx0],
        B1 = B[idx0 + 1],
        Th = rotlH(B0, B1, 1) ^ B[idx1],
        Tl = rotlL(B0, B1, 1) ^ B[idx1 + 1];
      for (let y = 0; y < 50; y += 10) (s[x + y] ^= Th), (s[x + y + 1] ^= Tl);
    }
    let curH = s[2],
      curL = s[3];
    for (let t = 0; t < 24; t++) {
      let shift = SHA3_ROTL[t],
        Th = rotlH(curH, curL, shift),
        Tl = rotlL(curH, curL, shift),
        PI = SHA3_PI[t];
      (curH = s[PI]), (curL = s[PI + 1]), (s[PI] = Th), (s[PI + 1] = Tl);
    }
    for (let y = 0; y < 50; y += 10) {
      let b0 = s[y],
        b1 = s[y + 1],
        b2 = s[y + 2],
        b3 = s[y + 3];
      (s[y] ^= ~s[y + 2] & s[y + 4]),
        (s[y + 1] ^= ~s[y + 3] & s[y + 5]),
        (s[y + 2] ^= ~s[y + 4] & s[y + 6]),
        (s[y + 3] ^= ~s[y + 5] & s[y + 7]),
        (s[y + 4] ^= ~s[y + 6] & s[y + 8]),
        (s[y + 5] ^= ~s[y + 7] & s[y + 9]),
        (s[y + 6] ^= ~s[y + 8] & b0),
        (s[y + 7] ^= ~s[y + 9] & b1),
        (s[y + 8] ^= ~b0 & b2),
        (s[y + 9] ^= ~b1 & b3);
    }
    (s[0] ^= SHA3_IOTA_H[round]), (s[1] ^= SHA3_IOTA_L[round]);
  }
  clean(B);
}
var Keccak = class {
    state;
    pos = 0;
    posOut = 0;
    finished = !1;
    state32;
    destroyed = !1;
    blockLen;
    suffix;
    outputLen;
    canXOF;
    enableXOF = !1;
    rounds;
    // NOTE: we accept arguments in bytes instead of bits here.
    constructor(blockLen, suffix, outputLen, enableXOF = !1, rounds = 24) {
      if (
        (anumber(blockLen, 'blockLen'),
        anumber(suffix, 'suffix'),
        anumber(rounds, 'rounds'),
        abool(enableXOF, 'enableXOF'),
        (this.blockLen = blockLen),
        (this.suffix = suffix),
        (this.outputLen = outputLen),
        (this.enableXOF = enableXOF),
        (this.canXOF = enableXOF),
        (this.rounds = rounds),
        anumber(outputLen, 'outputLen'),
        !(0 < blockLen && blockLen < 200))
      )
        throw new Error('"blockLen" must be 1..199');
      (this.state = new Uint8Array(200)), (this.state32 = u32(this.state));
    }
    clone() {
      return this._cloneInto();
    }
    keccak() {
      swap32IfBE(this.state32),
        keccakP(this.state32, this.rounds),
        swap32IfBE(this.state32),
        (this.posOut = 0),
        (this.pos = 0);
    }
    update(data) {
      aexists(this), abytes(data);
      let { blockLen, state, state32 } = this,
        len = data.length,
        canUseU32 = blockLen % 4 === 0 && data.byteOffset % 4 === 0,
        blockLen32 = blockLen / 4,
        data32 = canUseU32 && len >= blockLen ? u32(data) : void 0;
      for (let pos = 0; pos < len; ) {
        if (data32 !== void 0 && this.pos === 0 && pos % 4 === 0 && len - pos >= blockLen) {
          for (let i = 0, o = pos / 4; i < blockLen32; i++) state32[i] ^= data32[o + i];
          (pos += blockLen), (this.pos = blockLen), this.keccak();
          continue;
        }
        let take = Math.min(blockLen - this.pos, len - pos);
        for (let i = 0; i < take; i++) state[this.pos++] ^= data[pos++];
        this.pos === blockLen && this.keccak();
      }
      return this;
    }
    finish() {
      if (this.finished) return;
      this.finished = !0;
      let { state, suffix, pos, blockLen } = this;
      (state[pos] ^= suffix),
        suffix & 128 && pos === blockLen - 1 && this.keccak(),
        (state[blockLen - 1] ^= 128),
        this.keccak();
    }
    writeInto(out) {
      aexists(this, !1), abytes(out), this.finish();
      let bufferOut = this.state,
        { blockLen } = this;
      for (let pos = 0, len = out.length; pos < len; ) {
        this.posOut >= blockLen && this.keccak();
        let take = Math.min(blockLen - this.posOut, len - pos);
        out.set(bufferOut.subarray(this.posOut, this.posOut + take), pos), (this.posOut += take), (pos += take);
      }
      return out;
    }
    xofInto(out) {
      if (!this.enableXOF) throw new Error('XOF is not enabled');
      return this.writeInto(out);
    }
    xof(bytes) {
      return anumber(bytes), this.xofInto(new Uint8Array(bytes));
    }
    digestInto(out) {
      if ((aoutput(out, this), this.finished)) throw new Error('digest() was already called');
      this.writeInto(out.length === this.outputLen ? out : out.subarray(0, this.outputLen)), this.destroy();
    }
    digest() {
      let out = new Uint8Array(this.outputLen);
      return this.digestInto(out), out;
    }
    destroy() {
      (this.destroyed = !0), clean(this.state);
    }
    _cloneInto(to) {
      let { blockLen, suffix, outputLen, rounds, enableXOF } = this;
      return (
        (to ||= new Keccak(blockLen, suffix, outputLen, enableXOF, rounds)),
        (to.blockLen = blockLen),
        to.state32.set(this.state32),
        (to.pos = this.pos),
        (to.posOut = this.posOut),
        (to.finished = this.finished),
        (to.rounds = rounds),
        (to.suffix = suffix),
        (to.outputLen = outputLen),
        (to.enableXOF = enableXOF),
        (to.canXOF = this.canXOF),
        (to.destroyed = this.destroyed),
        to
      );
    }
  },
  genKeccak = (suffix, blockLen, outputLen, info = {}) =>
    createHasher(() => new Keccak(blockLen, suffix, outputLen), info);
var sha3_256 = /* @__PURE__ */ genKeccak(6, 136, 32, /* @__PURE__ */ oidNist(8));
var sha3_512 = /* @__PURE__ */ genKeccak(6, 72, 64, /* @__PURE__ */ oidNist(10));
var genShake = (suffix, blockLen, outputLen, info = {}) =>
    createHasher(
      (opts2 = {}) => (
        (opts2 = checkOpts({}, opts2)),
        new Keccak(blockLen, suffix, opts2.dkLen === void 0 ? outputLen : opts2.dkLen, !0)
      ),
      info,
    ),
  shake128 = /* @__PURE__ */ genShake(31, 168, 16, /* @__PURE__ */ oidNist(11)),
  shake256 = /* @__PURE__ */ genShake(31, 136, 32, /* @__PURE__ */ oidNist(12));

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/curves/utils.js
function aarray(item, title, inner = () => {}) {
  if (!Array.isArray(item)) throw new TypeError(`"${title}" expected array, got type=${typeof item}`);
  for (let i = 0; i < item.length; i++) inner(item[i], `${title}[${i}]`);
  return item;
}
var abytes2 = (value, length, title) => abytes(value, length, title),
  anumber2 = anumber;
function aobject2(value, title = 'object') {
  if (value === null || typeof value != 'object' || Array.isArray(value))
    throw new TypeError(
      title === 'object' ? 'expected valid options object' : `"${title}" expected object, got type=${typeof value}`,
    );
  return value;
}
function afunction(value, title) {
  if (typeof value != 'function') throw new TypeError(`"${title}" is invalid: expected function, got ${typeof value}`);
  return value;
}
var bytesToHex2 = bytesToHex,
  concatBytes2 = (...arrays) => concatBytes(...arrays),
  hexToBytes2 = (hex) => hexToBytes(hex),
  isBytes2 = isBytes,
  randomBytes2 = (bytesLength) => randomBytes(bytesLength),
  _0n2 = /* @__PURE__ */ BigInt(0),
  _1n2 = /* @__PURE__ */ BigInt(1),
  atitle2 = (title) => (title ? `"${title}" ` : '');
function abool2(value, title = '') {
  if (typeof value != 'boolean') throw new TypeError(atitle2(title) + 'expected boolean, got type=' + typeof value);
  return value;
}
function abignumber(n) {
  if (typeof n == 'bigint') {
    if (!isPosBig(n)) throw new RangeError('positive bigint expected, got ' + n);
  } else anumber2(n);
  return n;
}
function asafenumber(value, title = '') {
  if (typeof value != 'number') {
    let prefix = title && `"${title}" `;
    throw new TypeError(prefix + 'expected number, got type=' + typeof value);
  }
  if (!Number.isSafeInteger(value)) {
    let prefix = title && `"${title}" `;
    throw new RangeError(prefix + 'expected safe integer, got ' + value);
  }
}
function hexToNumber(hex) {
  if (typeof hex != 'string') throw new TypeError('hex string expected, got ' + typeof hex);
  return hex === '' ? _0n2 : BigInt('0x' + hex);
}
function bytesToNumberBE(bytes) {
  return hexToNumber(bytesToHex(bytes));
}
function bytesToNumberLE(bytes) {
  return hexToNumber(bytesToHex(copyBytes2(abytes(bytes)).reverse()));
}
function numberToBytesBE(n, len) {
  if ((anumber(len), len === 0)) throw new Error('zero output length is invalid');
  n = abignumber(n);
  let expectedLen = len * 2,
    hex = n.toString(16);
  if (hex.length > expectedLen) throw new RangeError('number is too large');
  return hexToBytes(hex.padStart(expectedLen, '0'));
}
function numberToBytesLE(n, len) {
  return numberToBytesBE(n, len).reverse();
}
function copyBytes2(bytes) {
  return Uint8Array.from(abytes2(bytes));
}
function asciiToBytes(ascii) {
  if (typeof ascii != 'string') throw new TypeError('ascii string expected, got ' + typeof ascii);
  return Uint8Array.from(ascii, (c, i) => {
    let charCode = c.charCodeAt(0);
    if (c.length !== 1 || charCode > 127)
      throw new RangeError(`string contains non-ASCII character "${ascii[i]}" with code ${charCode} at position ${i}`);
    return charCode;
  });
}
function isPosBig(n) {
  return typeof n == 'bigint' && _0n2 <= n;
}
function inRange(n, min, max) {
  return isPosBig(n) && isPosBig(min) && isPosBig(max) && min <= n && n < max;
}
function aInRange(title, n, min, max) {
  if (!inRange(n, min, max))
    throw new RangeError('expected valid ' + title + ': ' + min + ' <= n < ' + max + ', got ' + n);
}
function bitLen(n) {
  if (n < _0n2) throw new Error('expected non-negative bigint, got ' + n);
  return n === _0n2 ? 0 : n.toString(2).length;
}
var bitMask = (n) => (asafenumber(n, 'n'), (_1n2 << BigInt(n)) - _1n2);
function validateObject(object, fields = {}, optFields = {}, title = 'object') {
  aobject2(object, title), aobject2(fields, 'fields'), aobject2(optFields, 'optFields');
  function checkField(fieldName, expectedType, isOpt) {
    let label = title === 'object' ? `param "${String(fieldName)}"` : `"${title}.${String(fieldName)}"`,
      val = object[fieldName];
    if (!Object.hasOwn(object, fieldName) && (isOpt ? val !== void 0 : expectedType !== 'function'))
      throw new TypeError(`${label} is invalid: expected own property`);
    if (isOpt && val === void 0) return;
    let current = typeof val;
    if (current !== expectedType || val === null)
      throw new TypeError(`${label} is invalid: expected ${expectedType}, got ${current}`);
  }
  let iter = (f, isOpt) => Object.entries(f).forEach(([k, v]) => checkField(k, v, isOpt));
  iter(fields, !1), iter(optFields, !0);
}

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/curves/abstract/modular.js
var _0n3 = /* @__PURE__ */ BigInt(0),
  _1n3 = /* @__PURE__ */ BigInt(1),
  _2n2 = /* @__PURE__ */ BigInt(2),
  _3n = /* @__PURE__ */ BigInt(3),
  _4n = /* @__PURE__ */ BigInt(4),
  _5n = /* @__PURE__ */ BigInt(5),
  _7n2 = /* @__PURE__ */ BigInt(7),
  _8n = /* @__PURE__ */ BigInt(8),
  _9n = /* @__PURE__ */ BigInt(9),
  _15n = /* @__PURE__ */ BigInt(15),
  _16n = /* @__PURE__ */ BigInt(16),
  POW_WINDOWED_MIN = /* @__PURE__ */ BigInt('0x10000000000000000');
function mod(a, b) {
  if (b <= _0n3) throw new Error('mod: expected positive modulus, got ' + b);
  let result = a % b;
  return result >= _0n3 ? result : b + result;
}
function pow(num, power, modulo) {
  if (modulo <= _1n3) throw new Error('pow: expected modulus > 1, got ' + modulo);
  if (typeof power != 'bigint') throw new TypeError('invalid exponent: expected bigint, got ' + typeof power);
  if (power < _0n3) throw new Error('invalid exponent, negatives unsupported');
  if (power === _0n3) return _1n3;
  if (power === _1n3) return num;
  let d = num % modulo;
  if ((d < _0n3 && (d += modulo), power < POW_WINDOWED_MIN)) {
    let p2 = _1n3;
    for (; power > _0n3; ) power & _1n3 && (p2 = (p2 * d) % modulo), (d = (d * d) % modulo), (power >>= _1n3);
    return p2;
  }
  let digits = [];
  for (; power > _0n3; ) digits.push(Number(power & _15n)), (power >>= _4n);
  let table = new Array(16);
  (table[0] = _1n3), (table[1] = d);
  for (let i = 2; i < 16; i++) table[i] = (table[i - 1] * d) % modulo;
  let p = table[digits[digits.length - 1]];
  for (let w = digits.length - 2; w >= 0; w--) {
    (p = (p * p) % modulo), (p = (p * p) % modulo), (p = (p * p) % modulo), (p = (p * p) % modulo);
    let digit = digits[w];
    digit !== 0 && (p = (p * table[digit]) % modulo);
  }
  return p;
}
function pow2(x, power, modulo) {
  if (modulo <= _1n3) throw new Error('pow2: expected modulus > 1, got ' + modulo);
  if (power < _0n3) throw new Error('pow2: expected non-negative exponent, got ' + power);
  let res = x;
  for (; power-- > _0n3; ) (res *= res), (res %= modulo);
  return res;
}
function invert(number, modulo) {
  if (number === _0n3) throw new Error('invert: expected non-zero number');
  if (modulo <= _1n3) throw new Error('invert: expected modulus > 1, got ' + modulo);
  let a = mod(number, modulo),
    b = modulo,
    x = _0n3,
    u = _1n3;
  for (; a !== _0n3; ) {
    let q = b / a,
      r = b - a * q,
      m = x - u * q;
    (b = a), (a = r), (x = u), (u = m);
  }
  if (b !== _1n3) throw new Error('invert: does not exist');
  return mod(x, modulo);
}
function assertIsSquare(Fp, root, n) {
  let F3 = Fp;
  if (!F3.eql(F3.sqr(root), n)) throw new Error('Cannot find square root');
}
function aoddModulus(order, fnName) {
  if ((order & _1n3) === _0n3) throw new Error(fnName + ': expected odd modulus, got ' + order);
}
function sqrt3mod4(Fp, n) {
  let F3 = Fp,
    p1div4 = (F3.ORDER + _1n3) / _4n,
    root = F3.pow(n, p1div4);
  return assertIsSquare(F3, root, n), root;
}
function sqrt5mod8(Fp, n) {
  let F3 = Fp,
    p5div8 = (F3.ORDER - _5n) / _8n,
    n2 = F3.mul(n, _2n2),
    v = F3.pow(n2, p5div8),
    nv = F3.mul(n, v),
    i = F3.mul(F3.mul(nv, _2n2), v),
    root = F3.mul(nv, F3.sub(i, F3.ONE));
  return assertIsSquare(F3, root, n), root;
}
function sqrt9mod16(P2) {
  let Fp_ = Field(P2),
    tn = tonelliShanks(P2),
    c1 = tn(Fp_, Fp_.neg(Fp_.ONE)),
    c2 = tn(Fp_, c1),
    c3 = tn(Fp_, Fp_.neg(c1)),
    c4 = (P2 + _7n2) / _16n;
  return (Fp, n) => {
    let F3 = Fp,
      tv1 = F3.pow(n, c4),
      tv2 = F3.mul(tv1, c1),
      tv3 = F3.mul(tv1, c2),
      tv4 = F3.mul(tv1, c3),
      e1 = F3.eql(F3.sqr(tv2), n),
      e2 = F3.eql(F3.sqr(tv3), n);
    (tv1 = F3.cmov(tv1, tv2, e1)), (tv2 = F3.cmov(tv4, tv3, e2));
    let e3 = F3.eql(F3.sqr(tv2), n),
      root = F3.cmov(tv1, tv2, e3);
    return assertIsSquare(F3, root, n), root;
  };
}
function tonelliShanks(P2) {
  if (P2 < _3n) throw new Error('sqrt is not defined for small field');
  aoddModulus(P2, 'tonelliShanks');
  let Q3 = P2 - _1n3,
    S = 0;
  for (; Q3 % _2n2 === _0n3; ) (Q3 /= _2n2), S++;
  let Z = _2n2,
    _Fp = Field(P2);
  for (; FpLegendre(_Fp, Z) === 1; ) if (Z++ > 1e3) throw new Error('Cannot find square root: probably non-prime P');
  if (S === 1) return sqrt3mod4;
  let cc = _Fp.pow(Z, Q3),
    Q1div2 = (Q3 + _1n3) / _2n2;
  return function (Fp, n) {
    let F3 = Fp;
    if (F3.is0(n)) return n;
    if (FpLegendre(F3, n) !== 1) throw new Error('Cannot find square root');
    let M = S,
      c = F3.mul(F3.ONE, cc),
      t = F3.pow(n, Q3),
      R = F3.pow(n, Q1div2);
    for (; !F3.eql(t, F3.ONE); ) {
      if (F3.is0(t)) throw new Error('Cannot find square root: probably non-prime P');
      let i = 1,
        t_tmp = F3.sqr(t);
      for (; !F3.eql(t_tmp, F3.ONE); )
        if ((i++, (t_tmp = F3.sqr(t_tmp)), i === M)) throw new Error('Cannot find square root');
      let exponent = _1n3 << BigInt(M - i - 1),
        b = F3.pow(c, exponent);
      (M = i), (c = F3.sqr(b)), (t = F3.mul(t, c)), (R = F3.mul(R, b));
    }
    return R;
  };
}
function FpSqrt(P2) {
  return (
    aoddModulus(P2, 'Fp.sqrt'),
    P2 % _4n === _3n ? sqrt3mod4 : P2 % _8n === _5n ? sqrt5mod8 : P2 % _16n === _9n ? sqrt9mod16(P2) : tonelliShanks(P2)
  );
}
var isNegativeLE = (num, modulo) => (mod(num, modulo) & _1n3) === _1n3,
  FIELD_FIELDS = [
    'create',
    'isValid',
    'is0',
    'neg',
    'inv',
    'sqrt',
    'sqr',
    'eql',
    'add',
    'sub',
    'mul',
    'pow',
    'div',
    'addN',
    'subN',
    'mulN',
    'sqrN',
  ];
function validateField(field) {
  if ((aobject2(field, 'field'), typeof field.ORDER != 'bigint'))
    throw new TypeError('param "ORDER" is invalid: expected bigint, got ' + typeof field.ORDER);
  asafenumber(field.BYTES, 'BYTES'), asafenumber(field.BITS, 'BITS');
  for (let name of FIELD_FIELDS) afunction(field[name], 'field.' + name);
  if (field.BYTES < 1 || field.BITS < 1) throw new Error('invalid field: expected BYTES/BITS > 0');
  if (field.ORDER <= _1n3) throw new Error('invalid field: expected ORDER > 1, got ' + field.ORDER);
  return field;
}
function FpInvertBatch(Fp, nums, passZero = !1) {
  validateField(Fp), aarray(nums, 'nums'), abool2(passZero, 'passZero');
  let F3 = Fp,
    inverted = new Array(nums.length).fill(passZero ? F3.ZERO : void 0),
    multipliedAcc = nums.reduce((acc, num, i) => (F3.is0(num) ? acc : ((inverted[i] = acc), F3.mul(acc, num))), F3.ONE),
    invertedAcc = F3.inv(multipliedAcc);
  return (
    nums.reduceRight(
      (acc, num, i) => (F3.is0(num) ? acc : ((inverted[i] = F3.mul(acc, inverted[i])), F3.mul(acc, num))),
      invertedAcc,
    ),
    inverted
  );
}
function FpLegendre(Fp, n) {
  validateField(Fp);
  let F3 = Fp;
  aoddModulus(F3.ORDER, 'FpLegendre');
  let p1mod2 = (F3.ORDER - _1n3) / _2n2,
    powered = F3.pow(n, p1mod2),
    yes = F3.eql(powered, F3.ONE),
    zero = F3.eql(powered, F3.ZERO),
    no = F3.eql(powered, F3.neg(F3.ONE));
  if (!yes && !zero && !no) throw new Error('invalid Legendre symbol result');
  return yes ? 1 : zero ? 0 : -1;
}
function nLength(n, nBitLength) {
  if ((nBitLength !== void 0 && anumber2(nBitLength), n <= _0n3))
    throw new Error('invalid n length: expected positive n, got ' + n);
  if (nBitLength !== void 0 && nBitLength < 1)
    throw new Error('invalid n length: expected positive bit length, got ' + nBitLength);
  let bits = bitLen(n);
  if (nBitLength !== void 0 && nBitLength < bits)
    throw new Error(`invalid n length: expected nBitLength (${nBitLength}) >= bitLen(n) (${bits})`);
  let _nBitLength = nBitLength !== void 0 ? nBitLength : bits,
    nByteLength = Math.ceil(_nBitLength / 8);
  return { nBitLength: _nBitLength, nByteLength };
}
var FIELD_SQRT = /* @__PURE__ */ new WeakMap(),
  _Field = class {
    ORDER;
    BITS;
    BYTES;
    isLE;
    ZERO = _0n3;
    ONE = _1n3;
    _lengths;
    _mod;
    constructor(ORDER, opts2 = {}) {
      if (ORDER <= _1n3) throw new Error('invalid field: expected ORDER > 1, got ' + ORDER);
      let _nbitLength;
      (this.isLE = !1),
        opts2 != null &&
          typeof opts2 == 'object' &&
          (typeof opts2.BITS == 'number' && (_nbitLength = opts2.BITS),
          typeof opts2.sqrt == 'function' && Object.defineProperty(this, 'sqrt', { value: opts2.sqrt, enumerable: !0 }),
          typeof opts2.isLE == 'boolean' && (this.isLE = opts2.isLE),
          opts2.allowedLengths && (this._lengths = Object.freeze(opts2.allowedLengths.slice())),
          typeof opts2.modFromBytes == 'boolean' && (this._mod = opts2.modFromBytes));
      let { nBitLength, nByteLength } = nLength(ORDER, _nbitLength);
      if (nByteLength > 2048) throw new Error('invalid field: expected ORDER of <= 2048 bytes');
      (this.ORDER = ORDER), (this.BITS = nBitLength), (this.BYTES = nByteLength), Object.freeze(this);
    }
    create(num) {
      return mod(num, this.ORDER);
    }
    isValid(num) {
      if (typeof num != 'bigint') throw new TypeError('invalid field element: expected bigint, got ' + typeof num);
      return _0n3 <= num && num < this.ORDER;
    }
    is0(num) {
      return num === _0n3;
    }
    // is valid and invertible
    isValidNot0(num) {
      return !this.is0(num) && this.isValid(num);
    }
    isOdd(num) {
      return (num & _1n3) === _1n3;
    }
    neg(num) {
      return mod(-num, this.ORDER);
    }
    eql(lhs, rhs) {
      return lhs === rhs;
    }
    sqr(num) {
      return mod(num * num, this.ORDER);
    }
    add(lhs, rhs) {
      return mod(lhs + rhs, this.ORDER);
    }
    sub(lhs, rhs) {
      return mod(lhs - rhs, this.ORDER);
    }
    mul(lhs, rhs) {
      return mod(lhs * rhs, this.ORDER);
    }
    pow(num, power) {
      return pow(num, power, this.ORDER);
    }
    div(lhs, rhs) {
      return mod(lhs * invert(rhs, this.ORDER), this.ORDER);
    }
    // Same as above, but doesn't normalize
    sqrN(num) {
      return num * num;
    }
    addN(lhs, rhs) {
      return lhs + rhs;
    }
    subN(lhs, rhs) {
      return lhs - rhs;
    }
    mulN(lhs, rhs) {
      return lhs * rhs;
    }
    inv(num) {
      return invert(num, this.ORDER);
    }
    sqrt(num) {
      let sqrt = FIELD_SQRT.get(this);
      return sqrt || FIELD_SQRT.set(this, (sqrt = FpSqrt(this.ORDER))), sqrt(this, num);
    }
    toBytes(num) {
      return this.isLE ? numberToBytesLE(num, this.BYTES) : numberToBytesBE(num, this.BYTES);
    }
    fromBytes(bytes, skipValidation = !1) {
      abytes2(bytes);
      let { _lengths: allowedLengths, BYTES, isLE: isLE2, ORDER, _mod: modFromBytes } = this;
      if (allowedLengths) {
        if (bytes.length < 1 || !allowedLengths.includes(bytes.length) || bytes.length > BYTES)
          throw new Error('Field.fromBytes: expected ' + allowedLengths + ' bytes, got ' + bytes.length);
        let padded = new Uint8Array(BYTES);
        padded.set(bytes, isLE2 ? 0 : padded.length - bytes.length), (bytes = padded);
      }
      if (bytes.length !== BYTES) throw new Error('Field.fromBytes: expected ' + BYTES + ' bytes, got ' + bytes.length);
      let scalar = isLE2 ? bytesToNumberLE(bytes) : bytesToNumberBE(bytes);
      if ((modFromBytes && (scalar = mod(scalar, ORDER)), !skipValidation && !this.isValid(scalar)))
        throw new Error('invalid field element: outside of range 0..ORDER');
      return scalar;
    }
    // TODO: we don't need it here, move out to separate fn
    invertBatch(lst) {
      return FpInvertBatch(this, lst, !0);
    }
    // We can't move this out because Fp6, Fp12 implement it
    // and it's unclear what to return in there.
    cmov(a, b, condition) {
      return abool2(condition, 'condition'), condition ? b : a;
    }
  };
function Field(ORDER, opts2 = {}) {
  return Object.freeze(_Field.prototype), new _Field(ORDER, opts2);
}

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/curves/abstract/fft.js
function checkU32(n, title = 'n') {
  if (typeof n != 'number') throw new TypeError(`wrong u32 integer "${title}": expected number, got type=${typeof n}`);
  if (!Number.isSafeInteger(n) || n < 0 || n > 4294967295)
    throw new RangeError(`wrong u32 integer "${title}": expected 0..4294967295, got ${n}`);
  return n;
}
function isPowerOfTwo(x) {
  return checkU32(x, 'x'), (x & (x - 1)) === 0 && x !== 0;
}
function reverseBits(n, bits) {
  if ((checkU32(n), typeof bits != 'number')) throw new TypeError('"bits" expected number, got type=' + typeof bits);
  if (!Number.isSafeInteger(bits) || bits < 0 || bits > 32)
    throw new Error(`expected integer 0 <= bits <= 32, got ${bits}`);
  let reversed = 0;
  for (let i = 0; i < bits; i++, n >>>= 1) reversed = (reversed << 1) | (n & 1);
  return reversed >>> 0;
}
function log2(n) {
  return checkU32(n), 31 - Math.clz32(n);
}
function bitReversalInplace(values) {
  if (!values || typeof values != 'object' || typeof values.length != 'number')
    throw new TypeError('"values" expected array-like, got type=' + typeof values);
  let n = values.length;
  if (!isPowerOfTwo(n)) throw new Error('expected positive power-of-two length, got ' + n);
  let bits = log2(n);
  for (let i = 0; i < n; i++) {
    let j = reverseBits(i, bits);
    if (i < j) {
      let tmp = values[i];
      (values[i] = values[j]), (values[j] = tmp);
    }
  }
  return values;
}
var FFTCore = (F3, coreOpts) => {
  validateObject(
    coreOpts,
    { N: 'number', roots: 'object', dit: 'boolean' },
    { invertButterflies: 'boolean', skipStages: 'number', brp: 'boolean' },
    'coreOpts',
  );
  let { N: N3, roots, dit, invertButterflies = !1, skipStages = 0, brp = !0 } = coreOpts;
  checkU32(N3, 'coreOpts.N');
  let bits = log2(N3);
  if (!isPowerOfTwo(N3)) throw new Error('FFT: Polynomial size should be power of two');
  checkU32(skipStages, 'coreOpts.skipStages');
  let maxSkipStages = bits === 0 ? 0 : bits - 1;
  if (skipStages > maxSkipStages)
    throw new Error(`FFT: wrong skipStages: expected 0 <= skipStages <= ${maxSkipStages}`);
  if (roots.length !== N3) throw new Error(`FFT: wrong roots length: expected ${N3}, got ${roots.length}`);
  let isDit = dit !== invertButterflies;
  return (values) => {
    if (values.length !== N3) throw new Error('FFT: wrong Polynomial length');
    dit && brp && bitReversalInplace(values);
    for (let i = 0, g = 1; i < bits - skipStages; i++) {
      let s = dit ? i + 1 + skipStages : bits - i,
        m = 1 << s,
        m2 = m >> 1,
        stride = N3 >> s;
      for (let k = 0; k < N3; k += m)
        for (let j = 0, grp = g++; j < m2; j++) {
          let rootPos = invertButterflies ? (dit ? N3 - grp : grp) : j * stride,
            i0 = k + j,
            i1 = k + j + m2,
            omega = roots[rootPos],
            b = values[i1],
            a = values[i0];
          if (isDit) {
            let t = F3.mul(b, omega);
            (values[i0] = F3.add(a, t)), (values[i1] = F3.sub(a, t));
          } else
            invertButterflies
              ? ((values[i0] = F3.add(b, a)), (values[i1] = F3.mul(F3.sub(b, a), omega)))
              : ((values[i0] = F3.add(a, b)), (values[i1] = F3.mul(F3.sub(a, b), omega)));
        }
    }
    return !dit && brp && bitReversalInplace(values), values;
  };
};

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/post-quantum/utils.js
var abytesDoc = abytes;
var randomBytes3 = randomBytes;
function aarray2(item, title, inner = () => {}) {
  if (!Array.isArray(item)) throw new TypeError(`"${title}" expected array, got type=${typeof item}`);
  for (let i = 0; i < item.length; i++) inner(item[i], `${title}[${i}]`);
  return item;
}
function aobject3(value, title = 'object') {
  if (value === null || typeof value != 'object' || Array.isArray(value))
    throw new TypeError(
      title === 'object' ? 'expected valid options object' : `"${title}" expected object, got type=${typeof value}`,
    );
  return value;
}
function equalBytes(a, b) {
  if (((a = abytes(a)), (b = abytes(b)), a.length !== b.length)) return !1;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
function copyBytes3(bytes) {
  return new Uint8Array(abytes(bytes));
}
function validateOpts(opts2) {
  if (isBytes(opts2)) throw new TypeError('"opts" expected object, got Uint8Array');
  aobject3(opts2, 'opts');
  let proto = Object.getPrototypeOf(opts2);
  if (proto !== null && proto !== Object.prototype) throw new TypeError('"opts" expected a plain object');
}
var VER_OPT_KEYS = /* @__PURE__ */ Object.freeze(['context']),
  SIG_OPT_KEYS = /* @__PURE__ */ Object.freeze(['context', 'extraEntropy']);
function checkOptKeys(opts2, allowed) {
  validateOpts(opts2);
  let normalized = Object.assign(/* @__PURE__ */ Object.create(null), opts2);
  for (let [k, v] of Object.entries(normalized))
    if (v !== void 0 && !allowed.includes(k))
      throw new TypeError('unexpected option "' + String(k) + '"; expected one of: ' + allowed.join(', '));
  return Object.freeze(normalized);
}
function validateVerOpts(opts2, allowed = VER_OPT_KEYS) {
  let normalized = checkOptKeys(opts2, allowed);
  return normalized.context !== void 0 && abytes(normalized.context, void 0, 'opts.context'), normalized;
}
function validateSigOpts(opts2, allowed = SIG_OPT_KEYS) {
  let normalized = checkOptKeys(opts2, allowed);
  return (
    normalized.context !== void 0 && abytes(normalized.context, void 0, 'opts.context'),
    normalized.extraEntropy !== !1 &&
      normalized.extraEntropy !== void 0 &&
      abytes(normalized.extraEntropy, void 0, 'opts.extraEntropy'),
    normalized
  );
}
function splitCoder(label, ...lengths) {
  let getLength = (c) => (typeof c == 'number' ? c : c.bytesLen),
    bytesLen = lengths.reduce((sum, a) => sum + getLength(a), 0);
  return {
    bytesLen,
    encode: (bufs) => {
      let res = new Uint8Array(bytesLen);
      for (let i = 0, pos = 0; i < lengths.length; i++) {
        let c = lengths[i],
          l = getLength(c),
          b = typeof c == 'number' ? bufs[i] : c.encode(bufs[i]);
        abytes(b, l, label), res.set(b, pos), typeof c != 'number' && b.fill(0), (pos += l);
      }
      return res;
    },
    decode: (buf) => {
      abytes(buf, bytesLen, label);
      let res = [];
      for (let c of lengths) {
        let l = getLength(c),
          b = buf.subarray(0, l);
        res.push(typeof c == 'number' ? b : c.decode(b)), (buf = buf.subarray(l));
      }
      return res;
    },
  };
}
function vecCoder(c, vecLen) {
  let coder = c,
    bytesLen = vecLen * coder.bytesLen;
  return {
    bytesLen,
    encode: (u) => {
      let uArr = aarray2(u, 'u');
      if (uArr.length !== vecLen)
        throw new RangeError(`vecCoder.encode: wrong length=${uArr.length}. Expected: ${vecLen}`);
      let res = new Uint8Array(bytesLen);
      for (let i = 0, pos = 0; i < uArr.length; i++) {
        let b = coder.encode(uArr[i]);
        res.set(b, pos), b.fill(0), (pos += b.length);
      }
      return res;
    },
    decode: (a) => {
      abytes(a, bytesLen);
      let r = [];
      for (let i = 0; i < a.length; i += coder.bytesLen) r.push(coder.decode(a.subarray(i, i + coder.bytesLen)));
      return r;
    },
  };
}
function cleanBytes(...list) {
  for (let t of list)
    if (Array.isArray(t)) for (let b of t) b.fill(0);
    else t.fill(0);
}
function getMask(bits) {
  if ((anumber(bits, 'bits'), bits > 32)) throw new RangeError('"bits" expected <= 32, got ' + bits);
  return bits === 32 ? 4294967295 : ~(-1 << bits) >>> 0;
}
var EMPTY = /* @__PURE__ */ Uint8Array.of();
function getMessage(msg, ctx = EMPTY) {
  if ((abytes(msg, void 0, 'msg'), abytes(ctx, void 0, 'ctx'), ctx.length > 255))
    throw new RangeError('context should be 255 bytes or less');
  return concatBytes(new Uint8Array([0, ctx.length]), ctx, msg);
}
var oidNistP = /* @__PURE__ */ Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2]),
  XOF_OID_OUTPUT_LEN = /* @__PURE__ */ (() => ({
    '060960864801650304020b': 32,
    // id-shake128, SHAKE128(M, 256)
    '060960864801650304020c': 64,
    // id-shake256, SHAKE256(M, 512)
  }))();
function checkHash(hash, requiredStrength = 0) {
  if (typeof hash != 'function' || typeof hash.create != 'function')
    throw new TypeError('"hash" expected hash function, got type=' + typeof hash);
  ahash(hash), anumber(requiredStrength, 'requiredStrength');
  let oid = hash.oid;
  if ((abytes(oid, void 0, 'hash.oid'), !equalBytes(oid.subarray(0, 10), oidNistP)))
    throw new Error('"hash.oid" is invalid: expected NIST hash');
  let xofLen = XOF_OID_OUTPUT_LEN[bytesToHex(oid)];
  if (xofLen !== void 0 && hash.outputLen !== xofLen)
    throw new Error('Pre-hash XOF output length must be ' + xofLen + ' bytes for this OID, got: ' + hash.outputLen);
  let collisionResistance = (hash.outputLen * 8) / 2;
  if (requiredStrength > collisionResistance)
    throw new Error('Pre-hash security strength too low: ' + collisionResistance + ', required: ' + requiredStrength);
}
function getMessagePrehash(hash, msg, ctx = EMPTY) {
  if ((checkHash(hash), abytes(msg, void 0, 'msg'), abytes(ctx, void 0, 'ctx'), ctx.length > 255))
    throw new RangeError('context should be 255 bytes or less');
  let hashed = hash(msg);
  return concatBytes(new Uint8Array([1, ctx.length]), ctx, hash.oid, hashed);
}

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/post-quantum/_crystals.js
var genCrystals = (opts2) => {
    let { newPoly: newPoly2, N: N3, Q: Q3, F: F3, ROOT_OF_UNITY: ROOT_OF_UNITY3, brvBits, isKyber } = opts2,
      mod2 = (a, modulo = Q3) => {
        let result = a % modulo | 0;
        return (result >= 0 ? result | 0 : (modulo + result) | 0) | 0;
      },
      smod = (a, modulo = Q3) => {
        let r = mod2(a, modulo) | 0;
        return (r > modulo >> 1 ? (r - modulo) | 0 : r) | 0;
      };
    function getZettas() {
      let out = newPoly2(N3);
      for (let i = 0; i < N3; i++) {
        let b = reverseBits(i, brvBits),
          p = BigInt(ROOT_OF_UNITY3) ** BigInt(b) % BigInt(Q3);
        out[i] = Number(p) | 0;
      }
      return out;
    }
    let nttZetas = getZettas(),
      inv = (_a) => {
        throw new Error('not implemented');
      },
      field = isKyber
        ? {
            add: (a, b) => {
              let r = (a + b) | 0;
              return r >= Q3 ? (r - Q3) | 0 : r;
            },
            sub: (a, b) => {
              let r = (a - b) | 0;
              return r < 0 ? (r + Q3) | 0 : r;
            },
            mul: (a, b) => mod2((a | 0) * (b | 0)) | 0,
            inv,
          }
        : {
            add: (a, b) => mod2((a | 0) + (b | 0)) | 0,
            sub: (a, b) => mod2((a | 0) - (b | 0)) | 0,
            mul: (a, b) => mod2((a | 0) * (b | 0)) | 0,
            inv,
          },
      nttOpts = {
        N: N3,
        roots: nttZetas,
        invertButterflies: !0,
        skipStages: isKyber ? 1 : 0,
        brp: !1,
      },
      dif = FFTCore(field, { dit: !1, ...nttOpts }),
      dit = FFTCore(field, { dit: !0, ...nttOpts }),
      NTT = {
        encode: (r) => dif(r),
        decode: (r) => {
          dit(r);
          for (let i = 0; i < r.length; i++) r[i] = mod2(F3 * r[i]);
          return r;
        },
      };
    return {
      mod: mod2,
      smod,
      nttZetas,
      NTT: {
        encode: (r) => NTT.encode(r),
        decode: (r) => NTT.decode(r),
      },
      bitsCoder: (d, c) => {
        for (let i = 0, bufLen = 0; i < N3; i++) (bufLen += d), bufLen > 32 && getMask(bufLen), (bufLen %= 8);
        let mask = getMask(d),
          bytesLen = d * (N3 / 8);
        return {
          bytesLen,
          encode: (poly_) => {
            let poly = poly_,
              r = new Uint8Array(bytesLen);
            for (let i = 0, buf = 0, bufLen = 0, pos = 0; i < poly.length; i++)
              for (buf |= (c.encode(poly[i]) & mask) << bufLen, bufLen += d; bufLen >= 8; bufLen -= 8, buf >>= 8)
                r[pos++] = buf & 255;
            return r;
          },
          decode: (bytes) => {
            let r = newPoly2(N3);
            for (let i = 0, buf = 0, bufLen = 0, pos = 0; i < bytes.length; i++)
              for (buf |= bytes[i] << bufLen, bufLen += 8; bufLen >= d; bufLen -= d, buf >>= d)
                r[pos++] = c.decode(buf & mask);
            return r;
          },
        };
      },
    };
  },
  createXofShake = (shake) => (seed, blockLen) => {
    blockLen || (blockLen = shake.blockLen);
    let _seed = new Uint8Array(seed.length + 2);
    _seed.set(seed);
    let seedLen = seed.length,
      buf = new Uint8Array(blockLen),
      h = shake.create({}),
      calls = 0,
      xofs = 0;
    return {
      stats: () => ({ calls, xofs }),
      get: (x, y) => (
        (_seed[seedLen + 0] = x),
        (_seed[seedLen + 1] = y),
        h.destroy(),
        (h = shake.create({}).update(_seed)),
        calls++,
        () => (xofs++, h.xofInto(buf))
      ),
      clean: () => {
        h.destroy(), cleanBytes(buf, _seed);
      },
    };
  },
  XOF128 = /* @__PURE__ */ createXofShake(shake128),
  XOF256 = /* @__PURE__ */ createXofShake(shake256);

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/post-quantum/ml-kem.js
var N = 256,
  Q = 3329,
  F = 3303,
  ROOT_OF_UNITY = 17,
  crystals = /* @__PURE__ */ genCrystals({
    N,
    Q,
    F,
    ROOT_OF_UNITY,
    newPoly: (n) => new Uint16Array(n),
    brvBits: 7,
    isKyber: !0,
  }),
  PARAMS = /* @__PURE__ */ (() =>
    Object.freeze({
      512: Object.freeze({ N, Q, K: 2, ETA1: 3, ETA2: 2, du: 10, dv: 4, RBGstrength: 128 }),
      768: Object.freeze({ N, Q, K: 3, ETA1: 2, ETA2: 2, du: 10, dv: 4, RBGstrength: 192 }),
      1024: Object.freeze({ N, Q, K: 4, ETA1: 2, ETA2: 2, du: 11, dv: 5, RBGstrength: 256 }),
    }))(),
  compress = (d) => {
    if (d >= 12) return { encode: (i) => i, decode: (i) => (i >= Q ? i - Q : i) };
    let a = 2 ** (d - 1);
    return {
      // This only matches standalone Compress_d after bitsCoder masks the result into Z_(2^d).
      encode: (i) => ((i << d) + Q / 2) / Q,
      // const decompress = (i: number) => round((Q / 2 ** d) * i);
      decode: (i) => (i * Q + a) >>> d,
    };
  },
  byteCoder = (d) =>
    crystals.bitsCoder(
      d,
      d === 12 ? { encode: (i) => i, decode: (i) => (i >= Q ? i - Q : i) } : { encode: (i) => i, decode: (i) => i },
    ),
  polyCoder = (d) => (d === 12 ? byteCoder(12) : crystals.bitsCoder(d, compress(d)));
function polyAdd(a_, b_) {
  let a = a_,
    b = b_;
  for (let i = 0; i < N; i++) {
    let r = a[i] + b[i];
    a[i] = r >= Q ? r - Q : r;
  }
}
function polySub(a_, b_) {
  let a = a_,
    b = b_;
  for (let i = 0; i < N; i++) {
    let r = a[i] - b[i];
    a[i] = r < 0 ? r + Q : r;
  }
}
function BaseCaseMultiply(a0, a1, b0, b1, zeta) {
  let c0 = crystals.mod(crystals.mod(a1 * b1) * zeta + a0 * b0),
    c1 = crystals.mod(a0 * b1 + a1 * b0);
  return { c0, c1 };
}
function MultiplyNTTs(f_, g_) {
  let f = f_,
    g = g_;
  for (let i = 0; i < N / 2; i++) {
    let z = crystals.nttZetas[64 + (i >> 1)];
    i & 1 && (z = -z);
    let { c0, c1 } = BaseCaseMultiply(f[2 * i + 0], f[2 * i + 1], g[2 * i + 0], g[2 * i + 1], z);
    (f[2 * i + 0] = c0), (f[2 * i + 1] = c1);
  }
  return f;
}
function SampleNTT(xof_) {
  let xof = xof_,
    r = new Uint16Array(N);
  for (let j = 0; j < N; ) {
    let b = xof();
    if (b.length % 3) throw new Error('SampleNTT: unaligned block');
    for (let i = 0; j < N && i + 3 <= b.length; i += 3) {
      let d1 = ((b[i + 0] >> 0) | (b[i + 1] << 8)) & 4095,
        d2 = ((b[i + 1] >> 4) | (b[i + 2] << 4)) & 4095;
      d1 < Q && (r[j++] = d1), j < N && d2 < Q && (r[j++] = d2);
    }
  }
  return r;
}
var sampleCBDBytes = (buf, eta) => {
  let r = new Uint16Array(N),
    b32 = u32(buf);
  swap32IfBE(b32);
  let len = 0;
  for (let i = 0, p = 0, bb = 0, t0 = 0; i < b32.length; i++) {
    let b = b32[i];
    for (let j = 0; j < 32; j++)
      (bb += b & 1),
        (b >>= 1),
        (len += 1),
        len === eta
          ? ((t0 = bb), (bb = 0))
          : len === 2 * eta && ((r[p++] = crystals.mod(t0 - bb)), (bb = 0), (len = 0));
  }
  if ((swap32IfBE(b32), len)) throw new Error(`sampleCBD: leftover bits: ${len}`);
  return r;
};
function sampleCBD(PRF_, seed, nonce, eta) {
  return sampleCBDBytes(PRF_((eta * N) / 4, seed, nonce), eta);
}
var genKPKE = (opts_) => {
  let opts2 = opts_,
    { K, PRF, XOF, HASH512, ETA1, ETA2, du, dv } = opts2,
    poly1 = polyCoder(1),
    polyV = polyCoder(dv),
    polyU = polyCoder(du),
    publicCoder = splitCoder('publicKey', vecCoder(polyCoder(12), K), 32),
    secretCoder = vecCoder(polyCoder(12), K),
    cipherCoder = splitCoder('ciphertext', vecCoder(polyU, K), polyV),
    seedCoder = splitCoder('seed', 32, 32),
    encryptCore = (tHat, getA, msg, seed) => {
      let rHat = [];
      for (let i = 0; i < K; i++) rHat.push(crystals.NTT.encode(sampleCBD(PRF, seed, i, ETA1)));
      let tmp2 = new Uint16Array(N),
        u = [];
      for (let i = 0; i < K; i++) {
        let e1 = sampleCBD(PRF, seed, K + i, ETA2),
          tmp = new Uint16Array(N);
        for (let j = 0; j < K; j++) {
          let aij = getA(i, j);
          polyAdd(tmp, MultiplyNTTs(aij, rHat[j]));
        }
        polyAdd(e1, crystals.NTT.decode(tmp)),
          u.push(e1),
          polyAdd(tmp2, MultiplyNTTs(tHat[i], rHat[i])),
          cleanBytes(tmp);
      }
      let e2 = sampleCBD(PRF, seed, 2 * K, ETA2);
      polyAdd(e2, crystals.NTT.decode(tmp2));
      let v = poly1.decode(msg);
      return polyAdd(v, e2), cleanBytes(tHat, rHat, tmp2, e2), cipherCoder.encode([u, v]);
    };
  return {
    secretCoder,
    lengths: {
      secretKey: secretCoder.bytesLen,
      publicKey: publicCoder.bytesLen,
      cipherText: cipherCoder.bytesLen,
    },
    keygen: (seed) => {
      abytesDoc(seed, 32, 'seed');
      let seedDst = new Uint8Array(33);
      seedDst.set(seed), (seedDst[32] = K);
      let seedHash = HASH512(seedDst),
        [rho, sigma] = seedCoder.decode(seedHash),
        sHat = [],
        tHat = [];
      for (let i = 0; i < K; i++) sHat.push(crystals.NTT.encode(sampleCBD(PRF, sigma, i, ETA1)));
      let x = XOF(rho);
      for (let i = 0; i < K; i++) {
        let e = crystals.NTT.encode(sampleCBD(PRF, sigma, K + i, ETA1));
        for (let j = 0; j < K; j++) {
          let aji = SampleNTT(x.get(j, i));
          polyAdd(e, MultiplyNTTs(aji, sHat[j]));
        }
        tHat.push(e);
      }
      x.clean();
      let res = {
        publicKey: publicCoder.encode([tHat, rho]),
        secretKey: secretCoder.encode(sHat),
      };
      return cleanBytes(rho, sigma, sHat, tHat, seedDst, seedHash), res;
    },
    encrypt: (publicKey, msg, seed) => {
      let [tHat, rho] = publicCoder.decode(publicKey),
        x = XOF(rho),
        res = encryptCore(tHat, (i, j) => SampleNTT(x.get(i, j)), msg, seed);
      return x.clean(), res;
    },
    // Expands the full Â matrix (public data derived from rho) once, so repeated encryptions
    // against the same ek skip the K² SampleNTT XOF expansions. Cached polys are copied per
    // call because encryptCore mutates its inputs in place.
    prepare: (publicKey) => {
      let [tHat, rho] = publicCoder.decode(publicKey),
        x = XOF(rho),
        A = [];
      for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) A.push(SampleNTT(x.get(i, j)));
      return (
        x.clean(),
        {
          encrypt: (msg, seed) =>
            encryptCore(
              tHat.map((p) => p.slice()),
              (i, j) => A[i * K + j].slice(),
              msg,
              seed,
            ),
          clean: () => cleanBytes(tHat, A),
        }
      );
    },
    decrypt: (cipherText, privateKey) => {
      let [u, v] = cipherCoder.decode(cipherText),
        sk = secretCoder.decode(privateKey),
        tmp = new Uint16Array(N);
      for (let i = 0; i < K; i++) polyAdd(tmp, MultiplyNTTs(sk[i], crystals.NTT.encode(u[i])));
      polySub(v, crystals.NTT.decode(tmp));
      let res = poly1.encode(v);
      return cleanBytes(tmp, sk, u, v), res;
    },
  };
};
function createKyber(opts2) {
  let rawOpts = opts2,
    KPKE = genKPKE(rawOpts),
    { HASH256, HASH512, KDF } = rawOpts,
    { secretCoder: KPKESecretCoder, lengths } = KPKE,
    secretCoder = splitCoder('secretKey', lengths.secretKey, lengths.publicKey, 32, 32),
    msgLen = 32,
    seedLen = 64,
    validateModulus = (publicKey, fn) => {
      let eke = publicKey.subarray(0, 384 * rawOpts.K),
        ek = KPKESecretCoder.encode(KPKESecretCoder.decode(copyBytes3(eke))),
        ok = equalBytes(ek, eke);
      if ((cleanBytes(ek), !ok)) throw new Error(`ML-KEM.${fn}: wrong publicKey modulus`);
    },
    kemLengths = Object.freeze({
      ...lengths,
      seed: 64,
      msg: msgLen,
      msgRand: msgLen,
      secretKey: secretCoder.bytesLen,
    });
  return Object.freeze({
    info: Object.freeze({ type: 'ml-kem' }),
    lengths: kemLengths,
    keygen: (seed) => {
      let ownSeed = seed === void 0,
        s = ownSeed ? randomBytes3(seedLen) : seed,
        sk,
        publicKeyHash;
      try {
        abytesDoc(s, seedLen, 'seed');
        let keys = KPKE.keygen(s.subarray(0, 32)),
          publicKey = keys.publicKey;
        (sk = keys.secretKey), (publicKeyHash = HASH256(publicKey));
        let secretKey = secretCoder.encode([sk, publicKey, publicKeyHash, s.subarray(32)]);
        return {
          publicKey,
          secretKey,
        };
      } finally {
        sk !== void 0 && cleanBytes(sk),
          publicKeyHash !== void 0 && cleanBytes(publicKeyHash),
          ownSeed && cleanBytes(s);
      }
    },
    getPublicKey: (secretKey) => {
      let [_sk, publicKey, _publicKeyHash, _z] = secretCoder.decode(secretKey);
      return Uint8Array.from(publicKey);
    },
    encapsulate: (publicKey, msg) => {
      let ownMsg = msg === void 0,
        m = ownMsg ? randomBytes3(msgLen) : msg,
        kr;
      try {
        return (
          abytesDoc(publicKey, lengths.publicKey, 'publicKey'),
          abytesDoc(m, msgLen, 'message'),
          validateModulus(publicKey, 'encapsulate'),
          (kr = HASH512.create().update(m).update(HASH256(publicKey)).digest()),
          {
            cipherText: KPKE.encrypt(publicKey, m, kr.subarray(32, 64)),
            sharedSecret: kr.subarray(0, 32),
          }
        );
      } finally {
        kr !== void 0 && cleanBytes(kr.subarray(32)), ownMsg && cleanBytes(m);
      }
    },
    decapsulate: (cipherText, secretKey) => {
      abytesDoc(secretKey, secretCoder.bytesLen, 'secretKey'), abytesDoc(cipherText, lengths.cipherText, 'cipherText');
      let k768 = secretCoder.bytesLen - 96,
        start = k768 + 32,
        test = HASH256(secretKey.subarray(k768 / 2, start));
      if (!equalBytes(test, secretKey.subarray(start, start + 32)))
        throw new Error('invalid secretKey: hash check failed');
      let [sk, publicKey, publicKeyHash, z] = secretCoder.decode(secretKey),
        msg = KPKE.decrypt(cipherText, sk),
        kr = HASH512.create().update(msg).update(publicKeyHash).digest(),
        Khat = kr.subarray(0, 32),
        cipherText2 = KPKE.encrypt(publicKey, msg, kr.subarray(32, 64)),
        isValid = equalBytes(cipherText, cipherText2),
        Kbar = KDF.create({ dkLen: 32 }).update(z).update(cipherText).digest();
      return cleanBytes(msg, cipherText2, kr.subarray(32), isValid ? Kbar : Khat), isValid ? Khat : Kbar;
    },
    /**
     * Experimental prototype: pre-expand a public key so repeated encapsulate/decapsulate
     * against the same key skip re-validation, H(ek), t̂ decoding and the K² SampleNTT
     * XOF expansions of Â. Only public data is cached; see {@link KEMPrepared}.
     */
    prepare: (publicKey) => {
      abytesDoc(publicKey, lengths.publicKey, 'publicKey'), validateModulus(publicKey, 'prepare');
      let ek = copyBytes3(publicKey),
        publicKeyHash = HASH256(ek),
        cached = KPKE.prepare(ek);
      return Object.freeze({
        publicKey: ek,
        encapsulate: (msg) => {
          let ownMsg = msg === void 0,
            m = ownMsg ? randomBytes3(msgLen) : msg,
            kr;
          try {
            return (
              abytesDoc(m, msgLen, 'message'),
              (kr = HASH512.create().update(m).update(publicKeyHash).digest()),
              {
                cipherText: cached.encrypt(m, kr.subarray(32, 64)),
                sharedSecret: kr.subarray(0, 32),
              }
            );
          } finally {
            kr !== void 0 && cleanBytes(kr.subarray(32)), ownMsg && cleanBytes(m);
          }
        },
        decapsulate: (cipherText, secretKey) => {
          abytesDoc(secretKey, secretCoder.bytesLen, 'secretKey'),
            abytesDoc(cipherText, lengths.cipherText, 'cipherText');
          let [sk, ekEmbedded, storedHash, z] = secretCoder.decode(secretKey);
          if (!equalBytes(ekEmbedded, ek) || !equalBytes(storedHash, publicKeyHash))
            throw new Error('ML-KEM.decapsulate: secretKey does not match prepared publicKey');
          let msg = KPKE.decrypt(cipherText, sk),
            kr = HASH512.create().update(msg).update(publicKeyHash).digest(),
            Khat = kr.subarray(0, 32),
            cipherText2 = cached.encrypt(msg, kr.subarray(32, 64)),
            isValid = equalBytes(cipherText, cipherText2),
            Kbar = KDF.create({ dkLen: 32 }).update(z).update(cipherText).digest();
          return cleanBytes(msg, cipherText2, kr.subarray(32), isValid ? Kbar : Khat), isValid ? Khat : Kbar;
        },
        clean: cached.clean,
      });
    },
  });
}
function shakePRF(dkLen, key, nonce) {
  return shake256
    .create({ dkLen })
    .update(key)
    .update(new Uint8Array([nonce]))
    .digest();
}
var opts = /* @__PURE__ */ (() => ({
    HASH256: sha3_256,
    HASH512: sha3_512,
    KDF: shake256,
    XOF: XOF128,
    PRF: shakePRF,
  }))(),
  mk = (params) =>
    createKyber({
      ...opts,
      ...params,
    });
var ml_kem768 = /* @__PURE__ */ (() => mk(PARAMS[768]))();

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/post-quantum/ml-dsa.js
var INTERNAL_SIG_OPT_KEYS = /* @__PURE__ */ Object.freeze(['extraEntropy', 'externalMu']),
  INTERNAL_VER_OPT_KEYS = /* @__PURE__ */ Object.freeze(['externalMu']);
function validateInternalOpts(opts2, allowed) {
  let normalized = checkOptKeys(opts2, allowed);
  return normalized.externalMu !== void 0 && abool2(normalized.externalMu, 'opts.externalMu'), normalized;
}
var N2 = 256,
  Q2 = 8380417,
  ROOT_OF_UNITY2 = 1753,
  F2 = 8347681,
  D = 13,
  GAMMA2_1 = Math.floor((Q2 - 1) / 88) | 0,
  GAMMA2_2 = Math.floor((Q2 - 1) / 32) | 0,
  PARAMS2 = /* @__PURE__ */ (() =>
    Object.freeze({
      2: Object.freeze({
        K: 4,
        L: 4,
        D,
        GAMMA1: 2 ** 17,
        GAMMA2: GAMMA2_1,
        TAU: 39,
        ETA: 2,
        OMEGA: 80,
      }),
      3: Object.freeze({
        K: 6,
        L: 5,
        D,
        GAMMA1: 2 ** 19,
        GAMMA2: GAMMA2_2,
        TAU: 49,
        ETA: 4,
        OMEGA: 55,
      }),
      5: Object.freeze({
        K: 8,
        L: 7,
        D,
        GAMMA1: 2 ** 19,
        GAMMA2: GAMMA2_2,
        TAU: 60,
        ETA: 2,
        OMEGA: 75,
      }),
    }))(),
  newPoly = (n) => new Int32Array(n),
  crystals2 = /* @__PURE__ */ genCrystals({
    N: N2,
    Q: Q2,
    F: F2,
    ROOT_OF_UNITY: ROOT_OF_UNITY2,
    newPoly,
    isKyber: !1,
    brvBits: 8,
  }),
  id = (n) => n,
  polyCoder2 = (d, compress2 = id, verify = id) =>
    crystals2.bitsCoder(d, {
      encode: (i) => compress2(verify(i)),
      decode: (i) => verify(compress2(i)),
    }),
  polyAdd2 = (a_, b_) => {
    let a = a_,
      b = b_;
    for (let i = 0; i < a.length; i++) a[i] = crystals2.mod(a[i] + b[i]);
    return a;
  },
  polySub2 = (a_, b_) => {
    let a = a_,
      b = b_;
    for (let i = 0; i < a.length; i++) a[i] = crystals2.mod(a[i] - b[i]);
    return a;
  },
  polyShiftl = (p_) => {
    let p = p_;
    for (let i = 0; i < N2; i++) p[i] <<= D;
    return p;
  },
  polyChknorm = (p_, B2) => {
    let p = p_;
    for (let i = 0; i < N2; i++) if (Math.abs(crystals2.smod(p[i])) >= B2) return !0;
    return !1;
  },
  MultiplyNTTs2 = (a_, b_) => {
    let a = a_,
      b = b_,
      c = newPoly(N2);
    for (let i = 0; i < a.length; i++) c[i] = crystals2.mod(a[i] * b[i]);
    return c;
  };
function RejNTTPoly(xof_) {
  let xof = xof_,
    r = newPoly(N2);
  for (let j = 0; j < N2; ) {
    let b = xof();
    if (b.length % 3) throw new Error('RejNTTPoly: unaligned block');
    for (let i = 0; j < N2 && i <= b.length - 3; i += 3) {
      let t = (b[i + 0] | (b[i + 1] << 8) | (b[i + 2] << 16)) & 8388607;
      t < Q2 && (r[j++] = t);
    }
  }
  return r;
}
function getDilithium(opts_) {
  let opts2 = opts_,
    { K, L, GAMMA1, GAMMA2, TAU, ETA, OMEGA } = opts2,
    { CRH_BYTES, TR_BYTES, C_TILDE_BYTES, XOF128: XOF1282, XOF256: XOF2562, securityLevel } = opts2;
  if (![2, 4].includes(ETA)) throw new Error('Wrong ETA');
  if (![1 << 17, 1 << 19].includes(GAMMA1)) throw new Error('Wrong GAMMA1');
  if (![GAMMA2_1, GAMMA2_2].includes(GAMMA2)) throw new Error('Wrong GAMMA2');
  let BETA = TAU * ETA,
    decompose = (r) => {
      let rPlus = crystals2.mod(r),
        r0 = crystals2.smod(rPlus, 2 * GAMMA2) | 0;
      return rPlus - r0 === Q2 - 1
        ? { r1: 0, r0: (r0 - 1) | 0 }
        : { r1: Math.floor((rPlus - r0) / (2 * GAMMA2)) | 0, r0 };
    },
    HighBits = (r) => decompose(r).r1,
    LowBits = (r) => decompose(r).r0,
    MakeHint = (z, r) => (z <= GAMMA2 || z > Q2 - GAMMA2 || (z === Q2 - GAMMA2 && r === 0) ? 0 : 1),
    HINT_M = Math.floor((Q2 - 1) / (2 * GAMMA2)),
    UseHint = (h, r) => {
      let { r1, r0 } = decompose(r);
      return h === 1 ? (r0 > 0 ? crystals2.mod(r1 + 1, HINT_M) | 0 : crystals2.mod(r1 - 1, HINT_M) | 0) : r1 | 0;
    },
    Power2Round = (r) => {
      let rPlus = crystals2.mod(r),
        r0 = crystals2.smod(rPlus, 2 ** D) | 0;
      return { r1: Math.floor((rPlus - r0) / 2 ** D) | 0, r0 };
    },
    hintCoder = {
      bytesLen: OMEGA + K,
      encode: (h_) => {
        let h = h_;
        if (h === !1) throw new Error('hint.encode: hint is false');
        let res = new Uint8Array(OMEGA + K);
        for (let i = 0, k = 0; i < K; i++) {
          for (let j = 0; j < N2; j++) h[i][j] !== 0 && (res[k++] = j);
          res[OMEGA + i] = k;
        }
        return res;
      },
      decode: (buf) => {
        let h = [],
          k = 0;
        for (let i = 0; i < K; i++) {
          let hi = newPoly(N2);
          if (buf[OMEGA + i] < k || buf[OMEGA + i] > OMEGA) return !1;
          for (let j = k; j < buf[OMEGA + i]; j++) {
            if (j > k && buf[j] <= buf[j - 1]) return !1;
            hi[buf[j]] = 1;
          }
          (k = buf[OMEGA + i]), h.push(hi);
        }
        for (let j = k; j < OMEGA; j++) if (buf[j] !== 0) return !1;
        return h;
      },
    },
    ETACoder = polyCoder2(
      ETA === 2 ? 3 : 4,
      (i) => ETA - i,
      (i) => {
        if (!(-ETA <= i && i <= ETA))
          throw new Error(`malformed key s1/s3 ${i} outside of ETA range [${-ETA}, ${ETA}]`);
        return i;
      },
    ),
    T0Coder = polyCoder2(13, (i) => (1 << (D - 1)) - i),
    T1Coder = polyCoder2(10),
    ZCoder = polyCoder2(GAMMA1 === 1 << 17 ? 18 : 20, (i) => crystals2.smod(GAMMA1 - i)),
    W1Coder = polyCoder2(GAMMA2 === GAMMA2_1 ? 6 : 4),
    W1Vec = vecCoder(W1Coder, K),
    publicCoder = splitCoder('publicKey', 32, vecCoder(T1Coder, K)),
    secretCoder = splitCoder(
      'secretKey',
      32,
      32,
      TR_BYTES,
      vecCoder(ETACoder, L),
      vecCoder(ETACoder, K),
      vecCoder(T0Coder, K),
    ),
    sigCoder = splitCoder('signature', C_TILDE_BYTES, vecCoder(ZCoder, L), hintCoder),
    CoefFromHalfByte = ETA === 2 ? (n) => (n < 15 ? 2 - (n % 5) : !1) : (n) => (n < 9 ? 4 - n : !1);
  function RejBoundedPoly(xof_) {
    let xof = xof_,
      r = newPoly(N2);
    for (let j = 0; j < N2; ) {
      let b = xof();
      for (let i = 0; j < N2 && i < b.length; i += 1) {
        let d1 = CoefFromHalfByte(b[i] & 15),
          d2 = CoefFromHalfByte((b[i] >> 4) & 15);
        d1 !== !1 && (r[j++] = d1), j < N2 && d2 !== !1 && (r[j++] = d2);
      }
    }
    return r;
  }
  let SampleInBall = (seed) => {
      let pre = newPoly(N2),
        s = shake256.create({}).update(seed),
        buf = new Uint8Array(shake256.blockLen);
      s.xofInto(buf);
      let masks = buf.slice(0, 8);
      for (let i = N2 - TAU, pos = 8, maskPos = 0, maskBit = 0; i < N2; i++) {
        let b = i + 1;
        for (; b > i; ) (b = buf[pos++]), !(pos < shake256.blockLen) && (s.xofInto(buf), (pos = 0));
        (pre[i] = pre[b]),
          (pre[b] = 1 - (((masks[maskPos] >> maskBit++) & 1) << 1)),
          maskBit >= 8 && (maskPos++, (maskBit = 0));
      }
      return pre;
    },
    polyPowerRound = (p_) => {
      let p = p_,
        res0 = newPoly(N2),
        res1 = newPoly(N2);
      for (let i = 0; i < p.length; i++) {
        let { r0, r1 } = Power2Round(p[i]);
        (res0[i] = r0), (res1[i] = r1);
      }
      return { r0: res0, r1: res1 };
    },
    polyUseHint = (u_, h_) => {
      let u = u_,
        h = h_;
      for (let i = 0; i < N2; i++) u[i] = UseHint(h[i], u[i]);
      return u;
    },
    polyMakeHint = (a_, b_) => {
      let a = a_,
        b = b_,
        v = newPoly(N2),
        cnt = 0;
      for (let i = 0; i < N2; i++) {
        let h = MakeHint(a[i], b[i]);
        (v[i] = h), (cnt += h);
      }
      return { v, cnt };
    },
    signRandBytes = 32,
    seedCoder = splitCoder('seed', 32, 64, 32),
    internal = Object.freeze({
      info: Object.freeze({ type: 'internal-ml-dsa' }),
      lengths: Object.freeze({
        secretKey: secretCoder.bytesLen,
        publicKey: publicCoder.bytesLen,
        seed: 32,
        signature: sigCoder.bytesLen,
        signRand: signRandBytes,
      }),
      keygen: (seed) => {
        let seedDst = new Uint8Array(34),
          randSeed = seed === void 0;
        randSeed && (seed = randomBytes3(32)),
          abytesDoc(seed, 32, 'seed'),
          seedDst.set(seed),
          randSeed && cleanBytes(seed),
          (seedDst[32] = K),
          (seedDst[33] = L);
        let [rho, rhoPrime, K_] = seedCoder.decode(shake256(seedDst, { dkLen: seedCoder.bytesLen })),
          xofPrime = XOF2562(rhoPrime),
          s1 = [];
        for (let i = 0; i < L; i++) s1.push(RejBoundedPoly(xofPrime.get(i & 255, (i >> 8) & 255)));
        let s2 = [];
        for (let i = L; i < L + K; i++) s2.push(RejBoundedPoly(xofPrime.get(i & 255, (i >> 8) & 255)));
        let s1Hat = s1.map((i) => crystals2.NTT.encode(i.slice())),
          t0 = [],
          t1 = [],
          xof = XOF1282(rho),
          t = newPoly(N2);
        for (let i = 0; i < K; i++) {
          cleanBytes(t);
          for (let j = 0; j < L; j++) {
            let aij = RejNTTPoly(xof.get(j, i));
            polyAdd2(t, MultiplyNTTs2(aij, s1Hat[j]));
          }
          crystals2.NTT.decode(t);
          let { r0, r1 } = polyPowerRound(polyAdd2(t, s2[i]));
          t0.push(r0), t1.push(r1);
        }
        let publicKey = publicCoder.encode([rho, t1]),
          tr = shake256(publicKey, { dkLen: TR_BYTES }),
          secretKey = secretCoder.encode([rho, K_, tr, s1, s2, t0]);
        return (
          xof.clean(),
          xofPrime.clean(),
          cleanBytes(rho, rhoPrime, K_, s1, s2, s1Hat, t, t0, t1, tr, seedDst),
          {
            publicKey,
            secretKey,
          }
        );
      },
      getPublicKey: (secretKey) => {
        let [rho, _K, _tr, s1, s2, _t0] = secretCoder.decode(secretKey),
          xof = XOF1282(rho),
          s1Hat = s1.map((p) => crystals2.NTT.encode(p.slice())),
          t1 = [],
          tmp = newPoly(N2);
        for (let i = 0; i < K; i++) {
          tmp.fill(0);
          for (let j = 0; j < L; j++) {
            let aij = RejNTTPoly(xof.get(j, i));
            polyAdd2(tmp, MultiplyNTTs2(aij, s1Hat[j]));
          }
          crystals2.NTT.decode(tmp), polyAdd2(tmp, s2[i]);
          let { r1 } = polyPowerRound(tmp);
          t1.push(r1);
        }
        return xof.clean(), cleanBytes(tmp, s1Hat, _t0, s1, s2), publicCoder.encode([rho, t1]);
      },
      // NOTE: random is optional.
      sign: (msg, secretKey, opts3 = {}) => {
        (opts3 = validateSigOpts(opts3, INTERNAL_SIG_OPT_KEYS)),
          (opts3 = validateInternalOpts(opts3, INTERNAL_SIG_OPT_KEYS));
        let { extraEntropy: random, externalMu = !1 } = opts3;
        externalMu && abytesDoc(msg, CRH_BYTES, 'mu');
        let ownRnd = random === !1 || random === void 0,
          rnd = random === !1 ? new Uint8Array(32) : random === void 0 ? randomBytes3(signRandBytes) : random;
        abytesDoc(rnd, 32, 'extraEntropy');
        let decoded = (() => {
            try {
              return secretCoder.decode(secretKey);
            } catch (error) {
              throw (ownRnd && cleanBytes(rnd), error);
            }
          })(),
          [rho, _K, tr, s1, s2, t0] = decoded,
          A = [],
          xof = XOF1282(rho);
        for (let i = 0; i < K; i++) {
          let pv = [];
          for (let j = 0; j < L; j++) pv.push(RejNTTPoly(xof.get(j, i)));
          A.push(pv);
        }
        xof.clean();
        for (let i = 0; i < L; i++) crystals2.NTT.encode(s1[i]);
        for (let i = 0; i < K; i++) crystals2.NTT.encode(s2[i]), crystals2.NTT.encode(t0[i]);
        let mu = externalMu
            ? msg
            : // 6: µ ← H(tr||M, 512)
              //    ▷ Compute message representative µ
              shake256.create({ dkLen: CRH_BYTES }).update(tr).update(msg).digest(),
          rhoprime = shake256.create({ dkLen: CRH_BYTES }).update(_K).update(rnd).update(mu).digest();
        ownRnd && cleanBytes(rnd), abytesDoc(rhoprime, CRH_BYTES);
        let x256 = XOF2562(rhoprime, ZCoder.bytesLen);
        main_loop: for (let kappa = 0; ; ) {
          let y = [];
          for (let i = 0; i < L; i++, kappa++) y.push(ZCoder.decode(x256.get(kappa & 255, kappa >> 8)()));
          let z = y.map((i) => crystals2.NTT.encode(i.slice())),
            w = [];
          for (let i = 0; i < K; i++) {
            let wi = newPoly(N2);
            for (let j = 0; j < L; j++) polyAdd2(wi, MultiplyNTTs2(A[i][j], z[j]));
            crystals2.NTT.decode(wi), w.push(wi);
          }
          let w1 = w.map((j) => j.map(HighBits)),
            cTilde = shake256.create({ dkLen: C_TILDE_BYTES }).update(mu).update(W1Vec.encode(w1)).digest(),
            cHat = crystals2.NTT.encode(SampleInBall(cTilde)),
            cs1 = s1.map((i) => MultiplyNTTs2(i, cHat));
          for (let i = 0; i < L; i++)
            if ((polyAdd2(crystals2.NTT.decode(cs1[i]), y[i]), polyChknorm(cs1[i], GAMMA1 - BETA))) {
              cleanBytes(cTilde, cs1, cHat, w1, w, z, y);
              continue main_loop;
            }
          let cnt = 0,
            h = [];
          for (let i = 0; i < K; i++) {
            let cs2 = crystals2.NTT.decode(MultiplyNTTs2(s2[i], cHat)),
              r0 = polySub2(w[i], cs2).map(LowBits);
            if (polyChknorm(r0, GAMMA2 - BETA)) {
              cleanBytes(cTilde, cs1, cHat, w1, w, z, y, h, cs2, r0);
              continue main_loop;
            }
            let ct0 = crystals2.NTT.decode(MultiplyNTTs2(t0[i], cHat));
            if (polyChknorm(ct0, GAMMA2)) {
              cleanBytes(cTilde, cs1, cHat, w1, w, z, y, h, cs2, r0, ct0);
              continue main_loop;
            }
            polyAdd2(r0, ct0);
            let hint = polyMakeHint(r0, w1[i]);
            h.push(hint.v), (cnt += hint.cnt);
          }
          if (cnt > OMEGA) {
            cleanBytes(cTilde, cs1, cHat, w1, w, z, y, h);
            continue;
          }
          x256.clean();
          let res = sigCoder.encode([cTilde, cs1, h]);
          return (
            cleanBytes(cTilde, cs1, h, cHat, w1, w, z, y, rhoprime, s1, s2, t0, ...A), externalMu || cleanBytes(mu), res
          );
        }
        throw new Error('Unreachable code path reached, report this error');
      },
      verify: (sig, msg, publicKey, opts3 = {}) => {
        opts3 = validateInternalOpts(opts3, INTERNAL_VER_OPT_KEYS);
        let { externalMu = !1 } = opts3;
        externalMu && abytesDoc(msg, CRH_BYTES, 'mu');
        let [rho, t1] = publicCoder.decode(publicKey),
          tr = shake256(publicKey, { dkLen: TR_BYTES });
        if (sig.length !== sigCoder.bytesLen) return !1;
        let [cTilde, z, h] = sigCoder.decode(sig);
        if (h === !1) return !1;
        for (let i = 0; i < L; i++) if (polyChknorm(z[i], GAMMA1 - BETA)) return !1;
        let mu = externalMu
            ? msg
            : // 7: µ ← H(tr||M, 512)
              shake256.create({ dkLen: CRH_BYTES }).update(tr).update(msg).digest(),
          c = crystals2.NTT.encode(SampleInBall(cTilde)),
          zNtt = z.map((i) => i.slice());
        for (let i = 0; i < L; i++) crystals2.NTT.encode(zNtt[i]);
        let wTick1 = [],
          xof = XOF1282(rho);
        for (let i = 0; i < K; i++) {
          let ct12d = MultiplyNTTs2(crystals2.NTT.encode(polyShiftl(t1[i])), c),
            Az = newPoly(N2);
          for (let j = 0; j < L; j++) {
            let aij = RejNTTPoly(xof.get(j, i));
            polyAdd2(Az, MultiplyNTTs2(aij, zNtt[j]));
          }
          let wApprox = crystals2.NTT.decode(polySub2(Az, ct12d));
          wTick1.push(polyUseHint(wApprox, h[i]));
        }
        xof.clean();
        let c2 = shake256.create({ dkLen: C_TILDE_BYTES }).update(mu).update(W1Vec.encode(wTick1)).digest();
        for (let t of h) if (!(t.reduce((acc, i) => acc + i, 0) <= OMEGA)) return !1;
        for (let t of z) if (polyChknorm(t, GAMMA1 - BETA)) return !1;
        return equalBytes(cTilde, c2);
      },
    });
  return Object.freeze({
    info: Object.freeze({ type: 'ml-dsa' }),
    internal,
    securityLevel,
    keygen: internal.keygen,
    lengths: internal.lengths,
    getPublicKey: internal.getPublicKey,
    sign: (msg, secretKey, opts3 = {}) => {
      opts3 = validateSigOpts(opts3);
      let M = getMessage(msg, opts3.context),
        res = internal.sign(M, secretKey, {
          extraEntropy: opts3.extraEntropy,
          externalMu: !1,
        });
      return cleanBytes(M), res;
    },
    verify: (sig, msg, publicKey, opts3 = {}) => (
      (opts3 = validateVerOpts(opts3)),
      abytesDoc(sig, void 0, 'signature'),
      internal.verify(sig, getMessage(msg, opts3.context), publicKey, { externalMu: !1 })
    ),
    prehash: (hash) => {
      checkHash(hash, securityLevel);
      let rawHash = hash;
      return Object.freeze({
        info: Object.freeze({ type: 'hashml-dsa' }),
        securityLevel,
        lengths: internal.lengths,
        keygen: internal.keygen,
        getPublicKey: internal.getPublicKey,
        sign: (msg, secretKey, opts3 = {}) => {
          opts3 = validateSigOpts(opts3);
          let M = getMessagePrehash(rawHash, msg, opts3.context),
            res = internal.sign(M, secretKey, {
              extraEntropy: opts3.extraEntropy,
              externalMu: !1,
            });
          return cleanBytes(M), res;
        },
        verify: (sig, msg, publicKey, opts3 = {}) => (
          (opts3 = validateVerOpts(opts3)),
          abytesDoc(sig, void 0, 'signature'),
          internal.verify(sig, getMessagePrehash(rawHash, msg, opts3.context), publicKey, {
            externalMu: !1,
          })
        ),
      });
    },
  });
}
var ml_dsa65 = /* @__PURE__ */ (() =>
  getDilithium({
    ...PARAMS2[3],
    CRH_BYTES: 64,
    TR_BYTES: 64,
    C_TILDE_BYTES: 48,
    XOF128,
    XOF256,
    securityLevel: 192,
  }))();

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/curves/abstract/curve.js
var _0n4 = /* @__PURE__ */ BigInt(0),
  _1n4 = /* @__PURE__ */ BigInt(1),
  _4n2 = /* @__PURE__ */ BigInt(4),
  BLIND_BYTES = 16,
  BLIND_BITS = 128,
  FW_WINDOW = 5,
  TABLE_BYTES_MAX = /* @__PURE__ */ (() => 2 ** 31)();
function validatePointCons(Point) {
  let pc = Point;
  if (typeof pc != 'function') throw new TypeError('"Point" expected constructor, got type=' + typeof Point);
  afunction(pc.fromAffine, 'Point.fromAffine'),
    afunction(pc.fromBytes, 'Point.fromBytes'),
    afunction(pc.fromHex, 'Point.fromHex'),
    aobject2(pc.BASE, 'Point.BASE'),
    aobject2(pc.ZERO, 'Point.ZERO'),
    validateField(pc.Fp),
    validateField(pc.Fn);
}
function normalizeZ(c, points) {
  validatePointCons(c), validateMSMPoints(points, c);
  let invertedZs = FpInvertBatch(
    c.Fp,
    points.map((p) => p.Z),
  );
  return points.map((p, i) => c.fromAffine(p.toAffine(invertedZs[i])));
}
function validateW(W, bits, min = 1) {
  if (!Number.isSafeInteger(W) || W < min || W > bits)
    throw new Error('invalid window size, expected [' + min + '..' + bits + '], got W=' + W);
}
function validateTableBytes(numPoints, fpBytes) {
  let bytes = numPoints * (4 * fpBytes + 128);
  if (bytes > TABLE_BYTES_MAX)
    throw new Error(
      'invalid window size: table would need ~' +
        Math.ceil(bytes / 2 ** 20) +
        ' MiB, max ' +
        TABLE_BYTES_MAX / 2 ** 20 +
        ' MiB',
    );
}
function probeRandomBytes(randomBytes4, length) {
  if (randomBytes4 !== void 0) {
    afunction(randomBytes4, 'randomBytes');
    try {
      let probe = randomBytes4(length);
      if (!isBytes2(probe) || probe.length !== length) return;
    } catch {
      return;
    }
    return randomBytes4;
  }
}
function validateMSMPoints(points, c) {
  aarray(points, 'points'),
    points.forEach((p, i) => {
      if (!(p instanceof c)) throw new Error('invalid point at index ' + i);
    });
}
function validateMSMScalars(scalars, field, maxScalar) {
  if (!Array.isArray(scalars)) throw new Error('array of scalars expected');
  scalars.forEach((s, i) => {
    if (!(maxScalar === void 0 ? field.isValid(s) : isPosBig(s) && s < maxScalar))
      throw new Error('invalid scalar at index ' + i);
  });
}
var pointWindowSizes = /* @__PURE__ */ new WeakMap();
function getWindowSize(P2) {
  return pointWindowSizes.get(P2) || 1;
}
function oddMultiples(p, size) {
  let dbl = p.double(),
    t = [p];
  for (let j = 1; j < size; j++) t.push(t[j - 1].add(dbl));
  return t;
}
function wnafDigits(n, W) {
  let size = 2 ** W,
    half = size / 2,
    mask = BigInt(size - 1),
    d = [];
  for (; n > _0n4; ) {
    let w = 0;
    n & _1n4 && ((w = Number(n & mask)), w >= half && (w -= size), (n -= BigInt(w))), d.push(w), (n >>= _1n4);
  }
  return d;
}
function signedWindowDigits(n, W, windows) {
  let size = 2 ** W,
    half = size / 2,
    mask = BigInt(size - 1),
    shiftBy = BigInt(W),
    d = [];
  for (let w = 0; w < windows; w++) {
    let v = Number(n & mask);
    (n >>= shiftBy), v > half && ((v -= size), (n += _1n4)), d.push(v);
  }
  if (n !== _0n4) throw new Error('invalid wnaf');
  return d;
}
function wnafWalk(zero, tables, digits) {
  let max = 0;
  for (let d of digits) max = Math.max(max, d.length);
  let acc = zero;
  for (let bit = max - 1; bit >= 0; bit--) {
    bit !== max - 1 && (acc = acc.double());
    for (let i = 0; i < digits.length; i++) {
      let w = digits[i][bit];
      if (w) {
        let item = tables[i][(Math.abs(w) - 1) >> 1];
        acc = acc.add(w < 0 ? item.negate() : item);
      }
    }
  }
  return acc;
}
var ScalarMultiplier = class {
  Point;
  BASE;
  ZERO;
  randomBytes;
  wnafPrecomputes = /* @__PURE__ */ new WeakMap();
  baseCanBeBlinded;
  bits;
  // Parametrized with a given Point class (not individual point)
  constructor(Point, randomBytes4) {
    validatePointCons(Point),
      (this.randomBytes = probeRandomBytes(randomBytes4, BLIND_BYTES)),
      (this.Point = Point),
      (this.BASE = Point.BASE),
      (this.ZERO = Point.ZERO),
      (this.bits = Point.Fn.BITS);
  }
  /**
   * Creates a signed fixed-window wNAF precomputation table: for every window w, the
   * multiples `[1..2^(W−1)]⋅2^(w⋅W)⋅P`, flattened. All doublings are baked into the table,
   * so cached multiplication is additions-only. `windows = ceil(bits/W) + 1`: the extra
   * window absorbs the final carry of signed-digit recoding.
   * For a 256-bit curve and W=6, the table is 44⋅32 = 1408 points.
   * @param point - Point instance
   * @param W - window size
   * @param bits - scalar bitlength the table must cover
   */
  buildWnafTable(point, W, bits) {
    let windows = Math.ceil(bits / W) + 1,
      half = 2 ** (W - 1),
      comp = [],
      base = point;
    for (let w = 0; w < windows; w++) {
      let acc = base;
      for (let i = 0; i < half; i++) comp.push(acc), (acc = acc.add(base));
      base = comp[comp.length - 1].double();
    }
    return { W, bits, windows, comp };
  }
  /**
   * Implements ec multiplication using precomputed signed fixed-window wNAF tables.
   * Constant-time: fixed window count with one table addition per window — zero digits feed
   * the fake accumulator — and no doublings; the lookup scans the whole window slice.
   * Scalar bounds are validated by the public entry points ({@link ScalarMultiplier.mulCT},
   * {@link ScalarMultiplier.mulCTBlinded}, {@link ScalarMultiplier.mulUnsafe});
   * signedWindowDigits throws if `n` exceeds the table.
   * @returns real and fake (for const-time) points
   */
  wnafCachedCT(precomputes, n) {
    let { W, windows, comp } = precomputes,
      half = 2 ** (W - 1),
      digits = signedWindowDigits(n, W, windows),
      p = this.ZERO,
      f = this.BASE;
    for (let w = 0; w < windows; w++) {
      let digit = digits[w],
        start = w * half,
        idx = Math.abs(digit) - 1,
        sel = comp[start];
      for (let i = 1; i < half; i++) sel = i === idx ? comp[start + i] : sel;
      let neg = sel.negate();
      digit === 0 ? (f = f.add(comp[start])) : (p = p.add(digit < 0 ? neg : sel));
    }
    return { p, f };
  }
  // Cache key is point identity plus (W, bits); at most two entries exist per point (public-width
  // `Fn.BITS` and blinded `Fn.BITS + BLIND_BITS`). Callers must not reuse the same point with
  // incompatible `transform(...)` layouts and expect a separate cache entry.
  getWnafPrecomputes(W, point, bits, transform) {
    let entries = this.wnafPrecomputes.get(point),
      comp = entries?.find((entry) => entry.W === W && entry.bits === bits);
    return (
      comp ||
        ((comp = this.buildWnafTable(point, W, bits)),
        typeof transform == 'function' && (comp = { ...comp, comp: transform(comp.comp) }),
        entries || ((entries = []), this.wnafPrecomputes.set(point, entries)),
        entries.push(comp)),
      comp
    );
  }
  assertPoint(point) {
    if (!(point instanceof this.Point))
      throw new TypeError('"point" expected Point instance, got type=' + typeof point);
  }
  // Shared prologue of the constant-time entry points. Rejects scalar 0: in key/signature-style
  // callers a zero scalar means broken upstream plumbing, and concrete Points already reject it.
  // Uses inRange instead of Fn.isValidNot0: validateField() only certifies the arithmetic subset.
  validateMulInput(point, scalar) {
    if ((this.assertPoint(point), !inRange(scalar, _1n4, this.Point.Fn.ORDER))) throw new Error('invalid scalar');
  }
  // Constant-time dispatch shared by mulCT / mulCTBlinded. Un-precomputed points (W===1, e.g.
  // ECDH peer keys) skip building a throwaway cached table in favor of a small fixed-window
  // multiply. `n` must be < 2^bits.
  runCT(point, n, bits, transform) {
    let W = getWindowSize(point);
    return W === 1
      ? this.fixedWindowCT(point, n, bits)
      : this.wnafCachedCT(this.getWnafPrecomputes(W, point, bits, transform), n);
  }
  mulCT(point, scalar, transform) {
    return this.validateMulInput(point, scalar), this.runCT(point, scalar, this.bits, transform);
  }
  mulCTBlinded(point, scalar, transform) {
    if ((this.validateMulInput(point, scalar), this.randomBytes === void 0))
      throw new Error('randomBytes is required for scalar blinding');
    let bits = this.Point.Fn.BITS + BLIND_BITS,
      blind = this.randomBytes(BLIND_BYTES);
    if (!isBytes2(blind) || blind.length !== BLIND_BYTES) throw new Error('randomBytes returned invalid byte array');
    blind[0] = (blind[0] & 63) | 128;
    let n = scalar + bytesToNumberBE(blind) * this.Point.Fn.ORDER;
    return this.runCT(point, n, bits, transform);
  }
  /**
   * Constant-time multiplication `n*point` for an un-precomputed point, via a small fixed window.
   * A cached wNAF table only pays off when reused; a flat 2^FW_WINDOW table (`size-1` adds) is
   * far cheaper to build for a single use. The point-operation sequence is independent of `n`:
   * build the table, then per window exactly FW_WINDOW doublings, a data-oblivious scan over
   * every table entry, and one addition (adds the identity when the window digit is 0 — never
   * skipped).
   *
   * `n` must be `< 2^bits`. Assumes complete addition (adding the identity costs the same as any
   * add), which holds for the Weierstrass/Edwards point types used here. The table is left in
   * projective form (no normalizeZ): normalizing this small a table costs more than the
   * mixed-add savings it would buy for a single multiply.
   * @returns real point `p`; `f` duplicates it only to match {@link wnafCachedCT}'s return shape
   * (this path needs no fake accumulator — its op-count is already scalar-independent).
   */
  fixedWindowCT(point, n, bits) {
    let W = FW_WINDOW,
      size = 1 << W,
      mask = bitMask(W),
      table = new Array(size);
    table[0] = this.ZERO;
    for (let i = 1; i < size; i++) table[i] = table[i - 1].add(point);
    let windows = Math.ceil(bits / W),
      acc = this.ZERO;
    for (let window = windows - 1; window >= 0; window--) {
      if (window !== windows - 1) for (let d = 0; d < W; d++) acc = acc.double();
      let digit = Number((n >> BigInt(window * W)) & mask),
        sel = table[0];
      for (let i = 1; i < size; i++) sel = i === digit ? table[i] : sel;
      acc = acc.add(sel);
    }
    return { p: acc, f: acc };
  }
  shouldBlind(point, cofactor) {
    return this.randomBytes === void 0
      ? !1
      : cofactor === _1n4
      ? !0
      : point !== this.BASE
      ? !1
      : (this.baseCanBeBlinded === void 0 &&
          (this.baseCanBeBlinded = this.mulUnsafe(this.BASE, this.Point.Fn.ORDER).is0()),
        this.baseCanBeBlinded);
  }
  mulSecret(point, scalar, cofactor, transform) {
    return this.shouldBlind(point, cofactor)
      ? this.mulCTBlinded(point, scalar, transform)
      : this.mulCT(point, scalar, transform);
  }
  mulUnsafe(point, scalar, transform) {
    if ((this.assertPoint(point), !isPosBig(scalar))) throw new Error('invalid scalar');
    let W = getWindowSize(point);
    if (W === 1 || scalar >= this.Point.Fn.ORDER) return mulAddUnsafe(this.Point, [point], [scalar], !0);
    let precomputes = this.getWnafPrecomputes(W, point, this.bits, transform);
    return this.wnafCachedCT(precomputes, scalar).p;
  }
  // Remembers the window size used for precomputed wNAF multiplication of the given point
  // and drops any previously built tables. Usually only the base point is precomputed.
  // W=1 resets the point to the un-precomputed (table-less) paths.
  // W is additionally capped so tables stay under ~2 GiB ({@link TABLE_BYTES_MAX}).
  setWindowSize(point, W) {
    this.assertPoint(point), validateW(W, this.bits);
    let windows = Math.ceil((this.bits + BLIND_BITS) / W) + 1;
    validateTableBytes(windows * 2 ** (W - 1), this.Point.Fp.BYTES),
      pointWindowSizes.set(point, W),
      this.wnafPrecomputes.delete(point);
  }
  // True when a window size is set: tables themselves are built lazily on first multiply.
  hasWindowSize(point) {
    return getWindowSize(point) !== 1;
  }
};
function mulAddUnsafe(c, points, scalars, allowOversized = !1) {
  if (
    (validatePointCons(c),
    validateMSMPoints(points, c),
    abool2(allowOversized, 'allowOversized'),
    validateMSMScalars(scalars, c.Fn, allowOversized ? c.Fn.ORDER ** _4n2 : void 0),
    points.length !== scalars.length)
  )
    throw new Error('arrays of points and scalars must have equal length');
  let tables = points.map((p) => oddMultiples(p, 4)),
    digits = scalars.map((n) => wnafDigits(n, 4));
  return wnafWalk(c.ZERO, tables, digits);
}
function createField(order, field, isLE2) {
  if (field) {
    if (field.ORDER !== order) throw new Error('Field.ORDER must match order: Fp == p, Fn == n');
    return validateField(field), field;
  } else return Field(order, { isLE: isLE2 });
}
function createCurveFields(type, CURVE, curveOpts = {}, FpFnLE) {
  if (type !== 'weierstrass' && type !== 'edwards') throw new Error('expected curve type "weierstrass" or "edwards"');
  if ((FpFnLE === void 0 && (FpFnLE = type === 'edwards'), !CURVE || typeof CURVE != 'object'))
    throw new Error(`expected valid ${type} CURVE object`);
  validateObject(curveOpts);
  for (let p of ['p', 'n', 'h']) {
    let val = CURVE[p];
    if (!(isPosBig(val) && val !== _0n4)) throw new Error(`CURVE.${p} must be positive bigint`);
  }
  let Fp = createField(CURVE.p, curveOpts.Fp, FpFnLE),
    Fn = createField(CURVE.n, curveOpts.Fn, FpFnLE),
    params = ['Gx', 'Gy', 'a', type === 'weierstrass' ? 'b' : 'd'];
  for (let p of params)
    if (!Fp.isValid(CURVE[p])) throw new Error(`CURVE.${p} must be valid field element of CURVE.Fp`);
  return (CURVE = Object.freeze(Object.assign({}, CURVE))), { CURVE, Fp, Fn };
}
function createKeygen(randomSecretKey, getPublicKey) {
  return function (seed) {
    let secretKey = randomSecretKey(seed);
    return { secretKey, publicKey: getPublicKey(secretKey) };
  };
}

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/curves/abstract/edwards.js
var _0n5 = /* @__PURE__ */ BigInt(0),
  _1n5 = /* @__PURE__ */ BigInt(1),
  _2n3 = /* @__PURE__ */ BigInt(2),
  _4n3 = /* @__PURE__ */ BigInt(4),
  _8n2 = /* @__PURE__ */ BigInt(8);
function isEdValidXY(Fp, CURVE, x, y) {
  let x2 = Fp.sqr(x),
    y2 = Fp.sqr(y),
    left = Fp.add(Fp.mul(CURVE.a, x2), y2),
    right = Fp.add(Fp.ONE, Fp.mul(CURVE.d, Fp.mul(x2, y2)));
  return Fp.eql(left, right);
}
function edwards(params, extraOpts = {}) {
  validateObject(extraOpts, {}, {}, 'extraOpts');
  let opts2 = extraOpts,
    validated = createCurveFields('edwards', params, opts2, opts2.FpFnLE),
    { Fp, Fn } = validated,
    CURVE = validated.CURVE,
    { h: cofactor } = CURVE;
  if (FpLegendre(Fp, CURVE.a) !== 1)
    throw new Error('edwards: CURVE.a must be a square in Fp for complete addition formulas');
  if (FpLegendre(Fp, CURVE.d) !== -1)
    throw new Error('edwards: CURVE.d must be a non-square in Fp for complete addition formulas');
  validateObject(opts2, {}, { uvRatio: 'function', randomBytes: 'function' });
  let randomBytes4 = opts2.randomBytes === void 0 ? randomBytes2 : opts2.randomBytes,
    MASK = _2n3 << (BigInt(Fp.BYTES * 8) - _1n5);
  function isOdd(n) {
    if (!Fp.isOdd) throw new Error('Field does not have .isOdd()');
    return Fp.isOdd(n);
  }
  let uvRatio2 =
    opts2.uvRatio === void 0
      ? (u, v) => {
          try {
            return { isValid: !0, value: Fp.sqrt(Fp.div(u, v)) };
          } catch {
            return { isValid: !1, value: _0n5 };
          }
        }
      : opts2.uvRatio;
  if (!isEdValidXY(Fp, CURVE, CURVE.Gx, CURVE.Gy)) throw new Error('bad curve params: generator point');
  let mulA = Fp.eql(CURVE.a, Fp.neg(Fp.ONE))
    ? (x) => Fp.neg(x)
    : Fp.eql(CURVE.a, Fp.ONE)
    ? (x) => x
    : (x) => Fp.mul(CURVE.a, x);
  function acoord(title, n, banZero = !1) {
    let min = banZero ? _1n5 : _0n5;
    return aInRange('coordinate ' + title, n, min, MASK), n;
  }
  function aedpoint(other) {
    if (!(other instanceof Point)) throw new Error('EdwardsPoint expected');
  }
  class Point {
    static BASE = new Point(CURVE.Gx, CURVE.Gy, Fp.ONE, Fp.mul(CURVE.Gx, CURVE.Gy));
    static ZERO = new Point(Fp.ZERO, Fp.ONE, Fp.ONE, Fp.ZERO);
    static Fp = Fp;
    static Fn = Fn;
    X;
    Y;
    Z;
    T;
    constructor(X, Y, Z, T) {
      (this.X = acoord('x', X)),
        (this.Y = acoord('y', Y)),
        (this.Z = acoord('z', Z, !0)),
        (this.T = acoord('t', T)),
        Object.freeze(this);
    }
    static CURVE() {
      return CURVE;
    }
    /**
     * Create one extended Edwards point from affine coordinates.
     * Does NOT validate that the point is on-curve or torsion-free.
     * Use `.assertValidity()` on adversarial inputs.
     */
    static fromAffine(p) {
      if (p instanceof Point) throw new Error('extended point not allowed');
      let { x, y } = p || {};
      return acoord('x', x), acoord('y', y), new Point(x, y, Fp.ONE, Fp.mul(x, y));
    }
    // Uses algo from RFC8032 5.1.3.
    static fromBytes(bytes, zip215 = !1) {
      let len = Fp.BYTES,
        { a, d } = CURVE;
      (bytes = copyBytes2(abytes2(bytes, len, 'point'))), abool2(zip215, 'zip215');
      let normed = copyBytes2(bytes),
        lastByte = bytes[len - 1];
      normed[len - 1] = lastByte & -129;
      let y = bytesToNumberLE(normed),
        max = zip215 ? MASK : Fp.ORDER;
      aInRange('point.y', y, _0n5, max);
      let y2 = Fp.sqr(y),
        u = Fp.sub(y2, Fp.ONE),
        v = Fp.sub(Fp.mulN(d, y2), a),
        { isValid, value: x } = uvRatio2(u, v);
      if (!isValid) throw new Error('bad point: invalid y coordinate');
      let isXOdd = isOdd(x),
        isLastByteOdd = (lastByte & 128) !== 0;
      if (!zip215 && Fp.is0(x) && isLastByteOdd) throw new Error('bad point: x=0 and x_0=1');
      return isLastByteOdd !== isXOdd && (x = Fp.neg(x)), Point.fromAffine({ x, y });
    }
    static fromHex(hex, zip215 = !1) {
      return Point.fromBytes(hexToBytes2(hex), zip215);
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    precompute(windowSize = 6, isLazy = !0) {
      return wnaf.setWindowSize(this, windowSize), isLazy || this.multiply(_2n3), this;
    }
    // Useful in fromAffine() - not for fromBytes(), which always created valid points.
    assertValidity() {
      let p = this,
        { a, d } = CURVE;
      if (p.is0()) throw new Error('bad point: ZERO');
      let { X, Y, Z, T } = p,
        X2 = Fp.sqr(X),
        Y2 = Fp.sqr(Y),
        Z2 = Fp.sqr(Z),
        Z4 = Fp.sqr(Z2),
        aX2 = Fp.mul(X2, a),
        left = Fp.mul(Fp.add(aX2, Y2), Z2),
        right = Fp.add(Z4, Fp.mul(d, Fp.mul(X2, Y2)));
      if (!Fp.eql(left, right)) throw new Error('bad point: equation left != right (1)');
      let XY = Fp.mul(X, Y),
        ZT = Fp.mul(Z, T);
      if (!Fp.eql(XY, ZT)) throw new Error('bad point: equation left != right (2)');
    }
    // Compare one point to another.
    equals(other) {
      aedpoint(other);
      let { X: X1, Y: Y1, Z: Z1 } = this,
        { X: X2, Y: Y2, Z: Z2 } = other,
        X1Z2 = Fp.mul(X1, Z2),
        X2Z1 = Fp.mul(X2, Z1),
        Y1Z2 = Fp.mul(Y1, Z2),
        Y2Z1 = Fp.mul(Y2, Z1);
      return Fp.eql(X1Z2, X2Z1) && Fp.eql(Y1Z2, Y2Z1);
    }
    is0() {
      return this.equals(Point.ZERO);
    }
    negate() {
      return new Point(Fp.neg(this.X), this.Y, this.Z, Fp.neg(this.T));
    }
    // Fast algo for doubling Extended Point.
    // https://hyperelliptic.org/EFD/g1p/auto-twisted-extended.html#doubling-dbl-2008-hwcd
    // Cost: 4M + 4S + 1*a + 6add + 1*2.
    double() {
      let { X: X1, Y: Y1, Z: Z1 } = this,
        A = Fp.sqr(X1),
        B2 = Fp.sqr(Y1),
        C = Fp.mul(Fp.sqr(Z1), _2n3),
        D2 = mulA(A),
        x1y1 = Fp.addN(X1, Y1),
        E = Fp.sub(Fp.subN(Fp.sqr(x1y1), A), B2),
        G2 = Fp.addN(D2, B2),
        F3 = Fp.subN(G2, C),
        H = Fp.subN(D2, B2),
        X3 = Fp.mul(E, F3),
        Y3 = Fp.mul(G2, H),
        T3 = Fp.mul(E, H),
        Z3 = Fp.mul(F3, G2);
      return new Point(X3, Y3, Z3, T3);
    }
    // Fast algo for adding 2 Extended Points.
    // https://hyperelliptic.org/EFD/g1p/auto-twisted-extended.html#addition-add-2008-hwcd
    // Cost: 9M + 1*a + 1*d + 7add.
    add(other) {
      aedpoint(other);
      let { d } = CURVE,
        { X: X1, Y: Y1, Z: Z1, T: T1 } = this,
        { X: X2, Y: Y2, Z: Z2, T: T2 } = other,
        A = Fp.mul(X1, X2),
        B2 = Fp.mul(Y1, Y2),
        C = Fp.mul(Fp.mulN(T1, d), T2),
        D2 = Fp.mul(Z1, Z2),
        E = Fp.sub(Fp.subN(Fp.mulN(Fp.addN(X1, Y1), Fp.addN(X2, Y2)), A), B2),
        F3 = Fp.subN(D2, C),
        G2 = Fp.addN(D2, C),
        H = Fp.sub(B2, mulA(A)),
        X3 = Fp.mul(E, F3),
        Y3 = Fp.mul(G2, H),
        T3 = Fp.mul(E, H),
        Z3 = Fp.mul(F3, G2);
      return new Point(X3, Y3, Z3, T3);
    }
    subtract(other) {
      return aedpoint(other), this.add(other.negate());
    }
    // Constant-time multiplication.
    multiply(scalar) {
      if (!Fn.isValidNot0(scalar)) throw new RangeError('invalid scalar: expected 1 <= sc < curve.n');
      let { p, f } = wnaf.mulSecret(this, scalar, cofactor, normalize);
      return normalize([p, f])[0];
    }
    // Non-constant-time multiplication. Uses double-and-add algorithm.
    // It's faster, but should only be used when you don't care about
    // an exposed private key e.g. sig verification.
    // Keeps the same subgroup-scalar contract: 0 is allowed for public-scalar callers, but
    // n and larger values are rejected instead of being reduced mod n to the identity point.
    multiplyUnsafe(scalar) {
      if (!Fn.isValid(scalar)) throw new RangeError('invalid scalar: expected 0 <= sc < curve.n');
      return scalar === _0n5
        ? Point.ZERO
        : this.is0() || scalar === _1n5
        ? this
        : wnaf.mulUnsafe(this, scalar, normalize);
    }
    // Checks if point is of small order.
    // If you add something to small order point, you will have "dirty"
    // point with torsion component.
    // Clears cofactor and checks if the result is 0.
    isSmallOrder() {
      return this.clearCofactor().is0();
    }
    // Multiplies point by curve order and checks if the result is 0.
    // Returns `false` is the point is dirty.
    isTorsionFree() {
      return wnaf.mulUnsafe(this, CURVE.n).is0();
    }
    // Converts Extended point to default (x, y) coordinates.
    // Can accept precomputed Z^-1 - for example, from invertBatch.
    toAffine(invertedZ) {
      let p = this,
        iz = invertedZ;
      if (iz != null && typeof iz != 'bigint')
        throw new TypeError('"invertedZ" expected bigint, got type=' + typeof iz);
      let { X, Y, Z } = p,
        is0 = p.is0();
      iz == null && (iz = is0 ? Fp.create(_8n2) : Fp.inv(Z));
      let x = Fp.mul(X, iz),
        y = Fp.mul(Y, iz),
        zz = Fp.mul(Z, iz);
      if (is0) return { x: Fp.ZERO, y: Fp.ONE };
      if (!Fp.eql(zz, Fp.ONE)) throw new Error('invZ was invalid');
      return { x, y };
    }
    clearCofactor() {
      return cofactor === _1n5
        ? this
        : cofactor === _2n3
        ? this.double()
        : cofactor === _4n3
        ? this.double().double()
        : cofactor === _8n2
        ? this.double().double().double()
        : this.multiplyUnsafe(cofactor);
    }
    toBytes() {
      let { x, y } = this.toAffine(),
        bytes = Fp.toBytes(y);
      return (bytes[bytes.length - 1] |= isOdd(x) ? 128 : 0), bytes;
    }
    toHex() {
      return bytesToHex2(this.toBytes());
    }
    toString() {
      return `<Point ${this.is0() ? 'ZERO' : this.toHex()}>`;
    }
  }
  let normalize = (points) => normalizeZ(Point, points),
    wnaf = new ScalarMultiplier(Point, randomBytes4);
  return wnaf.bits >= 6 && Point.BASE.precompute(6), Object.freeze(Point.prototype), Object.freeze(Point), Point;
}

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/curves/abstract/montgomery.js
var _0n6 = /* @__PURE__ */ BigInt(0),
  _1n6 = /* @__PURE__ */ BigInt(1),
  _2n4 = /* @__PURE__ */ BigInt(2);
function cmask(P2, swap) {
  return P2 + swap - ((swap >> _1n6) << _1n6);
}
function cswap(P2) {
  let offset = BigInt(6) * P2;
  return (mask, x_2, x_3) => {
    let sum = x_2 + x_3,
      a = ((offset + x_3 - x_2) * mask + x_2) % P2;
    return { x_2: a, x_3: sum - a };
  };
}
function validateOpts2(curve) {
  return (
    validateObject(
      curve,
      {
        P: 'bigint',
        type: 'string',
        adjustScalarBytes: 'function',
        powPminus2: 'function',
      },
      {
        randomBytes: 'function',
        scalarMultBase: 'function',
      },
    ),
    Object.freeze({ ...curve })
  );
}
function montgomery(curveDef) {
  let CURVE = validateOpts2(curveDef),
    { P: P2, type, adjustScalarBytes: adjustScalarBytes2, powPminus2, randomBytes: rand } = CURVE,
    mulBaseHook = CURVE.scalarMultBase,
    is25519 = type === 'x25519';
  if (!is25519 && type !== 'x448') throw new Error('invalid type');
  let randomBytes_ = rand === void 0 ? randomBytes2 : rand,
    montgomeryBits = is25519 ? 255 : 448,
    swap = cswap(P2),
    fieldLen = is25519 ? 32 : 56,
    Gu = BigInt(is25519 ? 9 : 5),
    a24 = BigInt(is25519 ? 121665 : 39081),
    minScalar = is25519 ? _2n4 ** BigInt(254) : _2n4 ** BigInt(447),
    maxAdded = is25519 ? BigInt(8) * (_2n4 ** BigInt(251) - _1n6) : BigInt(4) * (_2n4 ** BigInt(445) - _1n6),
    maxScalar = minScalar + maxAdded + _1n6,
    modP = (n) => mod(n, P2),
    GuBytes = encodeU(Gu);
  function encodeU(u) {
    return numberToBytesLE(modP(u), fieldLen);
  }
  function decodeU(u) {
    let _u = copyBytes2(abytes2(u, fieldLen, 'uCoordinate'));
    return is25519 && (_u[31] &= 127), modP(bytesToNumberLE(_u));
  }
  function decodeScalar(scalar) {
    return bytesToNumberLE(adjustScalarBytes2(copyBytes2(abytes2(scalar, fieldLen, 'scalar'))));
  }
  let lowOrderU = new Set(
    is25519
      ? [
          _0n6,
          _1n6,
          P2 - _1n6,
          BigInt('325606250916557431795983626356110631294008115727848805560023387167927233504'),
          BigInt('39382357235489614581723060781553021112529911719440698176882885853963445705823'),
        ]
      : [_0n6, _1n6, P2 - _1n6],
  );
  function scalarMult(scalar, u) {
    let pointU = decodeU(u);
    if (lowOrderU.has(pointU)) throw new Error('invalid private or public key received');
    let pu = montgomeryLadder(pointU, decodeScalar(scalar));
    if (pu === _0n6) throw new Error('invalid private or public key received');
    return encodeU(pu);
  }
  function scalarMultBase(scalar) {
    if (mulBaseHook === void 0) return scalarMult(scalar, GuBytes);
    let k = decodeScalar(scalar);
    aInRange('scalar', k, minScalar, maxScalar);
    let pu = modP(mulBaseHook(k));
    if (pu === _0n6) throw new Error('invalid private or public key received');
    return encodeU(pu);
  }
  let getPublicKey = scalarMultBase,
    getSharedSecret = scalarMult;
  function montgomeryLadder(u, scalar) {
    aInRange('u', u, _0n6, P2), aInRange('scalar', scalar, minScalar, maxScalar);
    let k = scalar,
      x_1 = u,
      x_2 = _1n6,
      z_2 = _0n6,
      x_3 = u,
      z_3 = _1n6,
      kx = k ^ (k >> _1n6);
    for (let t = BigInt(montgomeryBits - 1); t >= _0n6; t--) {
      let mask2 = cmask(P2, kx >> t);
      ({ x_2, x_3 } = swap(mask2, x_2, x_3)), ({ x_2: z_2, x_3: z_3 } = swap(mask2, z_2, z_3));
      let A = x_2 + z_2,
        AA = modP(A * A),
        B2 = x_2 - z_2,
        BB = modP(B2 * B2),
        E = AA - BB,
        C = x_3 + z_3,
        D2 = x_3 - z_3,
        DA = modP(D2 * A),
        CB = modP(C * B2),
        dacb = DA + CB,
        da_cb = DA - CB;
      (x_3 = modP(dacb * dacb)),
        (z_3 = modP(x_1 * modP(da_cb * da_cb))),
        (x_2 = modP(AA * BB)),
        (z_2 = modP(E * (AA + modP(a24 * E))));
    }
    let mask = cmask(P2, k);
    ({ x_2, x_3 } = swap(mask, x_2, x_3)), ({ x_2: z_2, x_3: z_3 } = swap(mask, z_2, z_3));
    let z2 = powPminus2(z_2);
    return modP(x_2 * z2);
  }
  let lengths = {
      secretKey: fieldLen,
      publicKey: fieldLen,
      seed: fieldLen,
    },
    randomSecretKey = (seed) => (
      (seed = seed === void 0 ? randomBytes_(fieldLen) : seed), abytes2(seed, lengths.seed, 'seed'), seed
    ),
    utils = { randomSecretKey };
  return (
    Object.freeze(lengths),
    Object.freeze(utils),
    Object.freeze({
      keygen: createKeygen(randomSecretKey, getPublicKey),
      getSharedSecret,
      getPublicKey,
      scalarMult,
      scalarMultBase,
      utils,
      GuBytes: GuBytes.slice(),
      lengths,
    })
  );
}

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/hashes/_md.js
var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225,
]);

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/curves/ed25519.js
var _0n7 = /* @__PURE__ */ BigInt(0),
  _1n7 = /* @__PURE__ */ BigInt(1),
  _2n5 = /* @__PURE__ */ BigInt(2),
  _3n2 = /* @__PURE__ */ BigInt(3),
  _5n2 = /* @__PURE__ */ BigInt(5),
  _8n3 = /* @__PURE__ */ BigInt(8),
  ed25519_CURVE_p = /* @__PURE__ */ BigInt('0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffed'),
  ed25519_CURVE = /* @__PURE__ */ (() => ({
    p: ed25519_CURVE_p,
    n: BigInt('0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed'),
    h: _8n3,
    a: BigInt('0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffec'),
    d: BigInt('0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3'),
    Gx: BigInt('0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51a'),
    Gy: BigInt('0x6666666666666666666666666666666666666666666666666666666666666658'),
  }))();
function ed25519_pow_2_252_3(x) {
  let _10n = BigInt(10),
    _20n = BigInt(20),
    _40n = BigInt(40),
    _80n = BigInt(80),
    P2 = ed25519_CURVE_p,
    b2 = (((x * x) % P2) * x) % P2,
    b4 = (pow2(b2, _2n5, P2) * b2) % P2,
    b5 = (pow2(b4, _1n7, P2) * x) % P2,
    b10 = (pow2(b5, _5n2, P2) * b5) % P2,
    b20 = (pow2(b10, _10n, P2) * b10) % P2,
    b40 = (pow2(b20, _20n, P2) * b20) % P2,
    b80 = (pow2(b40, _40n, P2) * b40) % P2,
    b160 = (pow2(b80, _80n, P2) * b80) % P2,
    b240 = (pow2(b160, _80n, P2) * b80) % P2,
    b250 = (pow2(b240, _10n, P2) * b10) % P2;
  return { pow_p_5_8: (pow2(b250, _2n5, P2) * x) % P2, b2 };
}
function adjustScalarBytes(bytes) {
  return (bytes[0] &= 248), (bytes[31] &= 127), (bytes[31] |= 64), bytes;
}
var ED25519_SQRT_M1 = /* @__PURE__ */ BigInt(
  '19681161376707505956807079304988542015446066515923890162744021073123829784752',
);
function uvRatio(u, v) {
  let P2 = ed25519_CURVE_p,
    v3 = mod(v * v * v, P2),
    v7 = mod(v3 * v3 * v, P2),
    pow3 = ed25519_pow_2_252_3(u * v7).pow_p_5_8,
    x = mod(u * v3 * pow3, P2),
    vx2 = mod(v * x * x, P2),
    root1 = x,
    root2 = mod(x * ED25519_SQRT_M1, P2),
    useRoot1 = vx2 === u,
    useRoot2 = vx2 === mod(-u, P2),
    noRoot = vx2 === mod(-u * ED25519_SQRT_M1, P2);
  return (
    useRoot1 && (x = root1),
    (useRoot2 || noRoot) && (x = root2),
    isNegativeLE(x, P2) && (x = mod(-x, P2)),
    { isValid: useRoot1 || useRoot2, value: x }
  );
}
var ed25519_Point = /* @__PURE__ */ edwards(ed25519_CURVE, { uvRatio });
var x25519 = /* @__PURE__ */ (() => {
  let P2 = ed25519_CURVE_p,
    powPminus2 = (x) => {
      let { pow_p_5_8, b2 } = ed25519_pow_2_252_3(x);
      return mod(pow2(pow_p_5_8, _3n2, P2) * b2, P2);
    };
  return montgomery({
    P: P2,
    type: 'x25519',
    powPminus2,
    adjustScalarBytes,
    // ~3x faster fixed-base: [k]B on the birationally-equivalent Edwards curve using cached
    // base tables, mapped back via u = (1+y)/(1-y) = (Z+Y)/(Z-Y) with one Fermat inversion.
    // Same construction as libsodium's crypto_scalarmult_curve25519_base.
    scalarMultBase: (k) => {
      let kn = mod(k, ed25519_Point.Fn.ORDER);
      if (kn === _0n7) return _0n7;
      let p = ed25519_Point.BASE.multiply(kn);
      return mod((p.Z + p.Y) * powPminus2(mod(p.Z - p.Y, P2)), P2);
    },
  });
})();

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/post-quantum/hybrid.js
var validateKEM = (kem, title) => {
  let k = aobject3(kem, title);
  return (
    aobject3(k.lengths, `${title}.lengths`),
    afunction(k.keygen, `${title}.keygen`),
    afunction(k.getPublicKey, `${title}.getPublicKey`),
    afunction(k.encapsulate, `${title}.encapsulate`),
    afunction(k.decapsulate, `${title}.decapsulate`),
    k
  );
};
function ecKeygen(curve, allowZeroKey = !1) {
  let c = aobject3(curve, 'curve');
  aobject3(c.lengths, 'curve.lengths'),
    afunction(c.keygen, 'curve.keygen'),
    afunction(c.getPublicKey, 'curve.getPublicKey'),
    abool2(allowZeroKey, 'allowZeroKey');
  let lengths = curve.lengths,
    keygen = curve.keygen;
  if (allowZeroKey) {
    if (!('getSharedSecret' in curve && 'sign' in curve && 'verify' in curve))
      throw new Error('allowZeroKey requires a Weierstrass curve');
    let Fn = curve.Point.Fn;
    keygen = (seed = randomBytes3(lengths.seed)) => {
      abytes(seed, lengths.seed, 'seed');
      let seedScalar = Fn.isLE ? bytesToNumberLE(seed) : bytesToNumberBE(seed),
        secretKey = Fn.toBytes(Fn.create(seedScalar));
      return {
        secretKey,
        publicKey: curve.getPublicKey(secretKey),
      };
    };
  }
  return {
    lengths: { secretKey: lengths.secretKey, publicKey: lengths.publicKey, seed: lengths.seed },
    keygen: (seed) => keygen(seed),
    getPublicKey: (secretKey) => curve.getPublicKey(secretKey),
  };
}
function _ecdhKem(curve, allowZeroKey = !1) {
  let kg = ecKeygen(curve, allowZeroKey);
  if (!curve.getSharedSecret) throw new Error('wrong curve');
  let decapsulate = (cipherText, secretKey) => {
    let res = curve.getSharedSecret(secretKey, cipherText);
    return curve.lengths.publicKeyHasPrefix ? res.subarray(1) : res;
  };
  return {
    lengths: { ...kg.lengths, msg: kg.lengths.seed, cipherText: kg.lengths.publicKey },
    keygen: kg.keygen,
    getPublicKey: kg.getPublicKey,
    encapsulate(publicKey, rand = randomBytes3(curve.lengths.seed)) {
      let seed = copyBytes3(rand),
        ek;
      try {
        ek = kg.keygen(seed).secretKey;
        let sharedSecret = decapsulate(publicKey, ek),
          cipherText = curve.getPublicKey(ek);
        return { sharedSecret, cipherText };
      } finally {
        cleanBytes(seed), ek && cleanBytes(ek);
      }
    },
    decapsulate,
  };
}
function positiveLength(value, title) {
  let length = anumber(value, title);
  if (length === 0) throw new RangeError(`"${title}" expected integer greater than 0, got 0`);
  return length;
}
function splitLengths(lst, name) {
  let coder = splitCoder(
    name,
    ...lst.map((i) => {
      if (typeof i.lengths[name] != 'number') throw new Error('wrong length: ' + name);
      return positiveLength(i.lengths[name], name);
    }),
  );
  return positiveLength(coder.bytesLen, name), coder;
}
function expandSeedXof(xof) {
  return (seed, seedLen) => xof(seed, { dkLen: seedLen });
}
function combineKeys(realSeedLen, expandSeed_, ...ck_) {
  let expandSeed = expandSeed_,
    ck = ck_,
    seedCoder = splitLengths(ck, 'seed'),
    pkCoder = splitLengths(ck, 'publicKey'),
    rootSeedLen = positiveLength(realSeedLen === void 0 ? seedCoder.bytesLen : realSeedLen, 'realSeedLen');
  function expandDecapsulationKey(seed) {
    abytes(seed, rootSeedLen);
    let expandedRaw = expandSeed(seed, seedCoder.bytesLen),
      expandedSeed = expandedRaw.buffer === seed.buffer ? copyBytes3(expandedRaw) : expandedRaw,
      expanded = [],
      keySecret = [],
      secretKey = [],
      publicKey = [],
      ok = !1;
    try {
      for (let part of seedCoder.decode(expandedSeed)) expanded.push(copyBytes3(part));
      for (let i = 0; i < ck.length; i++) {
        let keys = ck[i].keygen(expanded[i]);
        keySecret.push(keys.secretKey), secretKey.push(copyBytes3(keys.secretKey)), publicKey.push(keys.publicKey);
      }
      return (ok = !0), { secretKey, publicKey };
    } finally {
      cleanBytes(expandedSeed, expanded, keySecret), ok || cleanBytes(secretKey);
    }
  }
  let keygen = (seed) => {
    let root = seed === void 0 ? randomBytes3(rootSeedLen) : copyBytes3(seed),
      res;
    try {
      let { publicKey: pk, secretKey } = expandDecapsulationKey(root);
      try {
        res = {
          secretKey: root,
          publicKey: pkCoder.encode(pk),
        };
      } finally {
        cleanBytes(pk, secretKey);
      }
      return res;
    } finally {
      res || cleanBytes(root);
    }
  };
  return {
    info: { lengths: { seed: rootSeedLen, publicKey: pkCoder.bytesLen, secretKey: rootSeedLen } },
    // Composite secret keys are root seeds, so public-key derivation reruns key expansion from
    // that seed instead of decoding a packed child-secret-key structure.
    getPublicKey: (secretKey) => {
      let keys = keygen(secretKey);
      return cleanBytes(keys.secretKey), keys.publicKey;
    },
    keygen,
    expandDecapsulationKey,
    realSeedLen: rootSeedLen,
  };
}
function combineKEMS(realSeedLen, realMsgLen, expandSeed, combiner, ...kems) {
  if (
    (realSeedLen !== void 0 && positiveLength(realSeedLen, 'realSeedLen'),
    realMsgLen !== void 0 && positiveLength(realMsgLen, 'realMsgLen'),
    typeof expandSeed != 'function')
  )
    throw new TypeError('"expandSeed" expected function, got type=' + typeof expandSeed);
  if (typeof combiner != 'function') throw new TypeError('"combiner" expected function, got type=' + typeof combiner);
  let rawCombiner = combiner,
    rawKems = kems;
  if (rawKems.length === 0) throw new RangeError('combineKEMS requires at least one KEM');
  for (let i = 0; i < rawKems.length; i++) validateKEM(rawKems[i], `kems[${i}]`);
  let keys = combineKeys(realSeedLen, expandSeed, ...rawKems),
    ctCoder = splitLengths(rawKems, 'cipherText'),
    pkCoder = splitLengths(rawKems, 'publicKey'),
    msgCoder = splitLengths(rawKems, 'msg'),
    sharedSecretLen = positiveLength(realMsgLen === void 0 ? msgCoder.bytesLen : realMsgLen, 'realMsgLen'),
    lengths = Object.freeze({
      ...keys.info.lengths,
      msg: sharedSecretLen,
      msgRand: msgCoder.bytesLen,
      cipherText: ctCoder.bytesLen,
    }),
    combine = (publicKeys, cipherTexts, sharedSecrets) => {
      let combined = rawCombiner(publicKeys, cipherTexts, sharedSecrets);
      try {
        return copyBytes3(abytes(combined, sharedSecretLen, 'sharedSecret'));
      } catch (error) {
        if (isBytes(combined)) {
          let overlaps = (value) =>
            combined.buffer === value.buffer &&
            combined.byteOffset < value.byteOffset + value.byteLength &&
            value.byteOffset < combined.byteOffset + combined.byteLength;
          publicKeys.some(overlaps) || cipherTexts.some(overlaps) || cleanBytes(combined);
        }
        throw error;
      }
    };
  return Object.freeze({
    lengths,
    getPublicKey: keys.getPublicKey,
    keygen: keys.keygen,
    encapsulate(pk, randomness = randomBytes3(msgCoder.bytesLen)) {
      let pks = pkCoder.decode(pk),
        rand = msgCoder.decode(randomness),
        sharedSecret = [],
        cipherText = [];
      try {
        for (let i = 0; i < rawKems.length; i++) {
          let enc = rawKems[i].encapsulate(pks[i], rand[i]);
          sharedSecret.push(enc.sharedSecret), cipherText.push(enc.cipherText);
        }
        let encodedCipherText = ctCoder.encode(cipherText);
        return {
          // Detach the combiner result before cleanup: a caller-provided combiner may alias one of
          // the child sharedSecret buffers, and those child buffers are zeroized immediately below.
          sharedSecret: combine(pks, cipherText, sharedSecret),
          cipherText: encodedCipherText,
        };
      } finally {
        cleanBytes(sharedSecret, cipherText);
      }
    },
    decapsulate(ct, seed) {
      let cts = ctCoder.decode(ct),
        { publicKey, secretKey } = keys.expandDecapsulationKey(seed),
        sharedSecret = [];
      try {
        for (let i = 0; i < rawKems.length; i++) sharedSecret.push(rawKems[i].decapsulate(cts[i], secretKey[i]));
        return combine(publicKey, cts, sharedSecret);
      } finally {
        cleanBytes(secretKey, sharedSecret);
      }
    },
  });
}
var x25519kem = /* @__PURE__ */ _ecdhKem(x25519);
var ml_kem768_x25519 = /* @__PURE__ */ (() =>
  combineKEMS(
    32,
    32,
    expandSeedXof(shake256),
    // Awesome label, so much escaping hell in a single line.
    (pk, ct, ss) => sha3_256(concatBytes2(ss[0], ss[1], ct[1], pk[1], asciiToBytes('\\.//^\\'))),
    ml_kem768,
    x25519kem,
  ))();

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/hashes/_blake.js
var BSIGMA = /* @__PURE__ */ Uint8Array.from([
  0,
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
  13,
  14,
  15,
  14,
  10,
  4,
  8,
  9,
  15,
  13,
  6,
  1,
  12,
  0,
  2,
  11,
  7,
  5,
  3,
  11,
  8,
  12,
  0,
  5,
  2,
  15,
  13,
  10,
  14,
  3,
  6,
  7,
  1,
  9,
  4,
  7,
  9,
  3,
  1,
  13,
  12,
  11,
  14,
  2,
  6,
  5,
  10,
  4,
  0,
  15,
  8,
  9,
  0,
  5,
  7,
  2,
  4,
  10,
  15,
  14,
  1,
  11,
  12,
  6,
  8,
  3,
  13,
  2,
  12,
  6,
  10,
  0,
  11,
  8,
  3,
  4,
  13,
  7,
  5,
  15,
  14,
  1,
  9,
  12,
  5,
  1,
  15,
  14,
  13,
  4,
  10,
  0,
  7,
  6,
  3,
  9,
  2,
  8,
  11,
  13,
  11,
  7,
  14,
  12,
  1,
  3,
  9,
  5,
  0,
  15,
  4,
  8,
  6,
  2,
  10,
  6,
  15,
  14,
  9,
  11,
  3,
  0,
  8,
  12,
  2,
  13,
  7,
  1,
  4,
  10,
  5,
  10,
  2,
  8,
  4,
  7,
  6,
  1,
  5,
  15,
  11,
  9,
  14,
  3,
  12,
  13,
  0,
  0,
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
  13,
  14,
  15,
  14,
  10,
  4,
  8,
  9,
  15,
  13,
  6,
  1,
  12,
  0,
  2,
  11,
  7,
  5,
  3,
  // Blake1, unused in others
  11,
  8,
  12,
  0,
  5,
  2,
  15,
  13,
  10,
  14,
  3,
  6,
  7,
  1,
  9,
  4,
  7,
  9,
  3,
  1,
  13,
  12,
  11,
  14,
  2,
  6,
  5,
  10,
  4,
  0,
  15,
  8,
  9,
  0,
  5,
  7,
  2,
  4,
  10,
  15,
  14,
  1,
  11,
  12,
  6,
  8,
  3,
  13,
  2,
  12,
  6,
  10,
  0,
  11,
  8,
  3,
  4,
  13,
  7,
  5,
  15,
  14,
  1,
  9,
]);
function G1s(a, b, c, d, x) {
  return (a = (a + b + x) | 0), (d = rotr(d ^ a, 16)), (c = (c + d) | 0), (b = rotr(b ^ c, 12)), { a, b, c, d };
}
function G2s(a, b, c, d, x) {
  return (a = (a + b + x) | 0), (d = rotr(d ^ a, 8)), (c = (c + d) | 0), (b = rotr(b ^ c, 7)), { a, b, c, d };
}

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/hashes/blake2.js
var B2B_IV = /* @__PURE__ */ Uint32Array.from([
    4089235720,
    1779033703,
    2227873595,
    3144134277,
    4271175723,
    1013904242,
    1595750129,
    2773480762,
    2917565137,
    1359893119,
    725511199,
    2600822924,
    4215389547,
    528734635,
    327033209,
    1541459225,
  ]),
  BBUF = /* @__PURE__ */ new Uint32Array(32);
function G1b(a, b, c, d, msg, x) {
  let Xl = msg[x],
    Xh = msg[x + 1],
    Al = BBUF[2 * a],
    Ah = BBUF[2 * a + 1],
    Bl = BBUF[2 * b],
    Bh = BBUF[2 * b + 1],
    Cl = BBUF[2 * c],
    Ch = BBUF[2 * c + 1],
    Dl = BBUF[2 * d],
    Dh = BBUF[2 * d + 1],
    ll = add3L(Al, Bl, Xl);
  (Ah = add3H(ll, Ah, Bh, Xh)), (Al = ll | 0);
  let xh = Dh ^ Ah,
    xl = Dl ^ Al;
  (Dh = rotr32H(xh, xl)),
    (Dl = rotr32L(xh, xl)),
    ({ h: Ch, l: Cl } = add(Ch, Cl, Dh, Dl)),
    (xh = Bh ^ Ch),
    (xl = Bl ^ Cl),
    (Bh = rotrSH(xh, xl, 24)),
    (Bl = rotrSL(xh, xl, 24)),
    (BBUF[2 * a] = Al),
    (BBUF[2 * a + 1] = Ah),
    (BBUF[2 * b] = Bl),
    (BBUF[2 * b + 1] = Bh),
    (BBUF[2 * c] = Cl),
    (BBUF[2 * c + 1] = Ch),
    (BBUF[2 * d] = Dl),
    (BBUF[2 * d + 1] = Dh);
}
function G2b(a, b, c, d, msg, x) {
  let Xl = msg[x],
    Xh = msg[x + 1],
    Al = BBUF[2 * a],
    Ah = BBUF[2 * a + 1],
    Bl = BBUF[2 * b],
    Bh = BBUF[2 * b + 1],
    Cl = BBUF[2 * c],
    Ch = BBUF[2 * c + 1],
    Dl = BBUF[2 * d],
    Dh = BBUF[2 * d + 1],
    ll = add3L(Al, Bl, Xl);
  (Ah = add3H(ll, Ah, Bh, Xh)), (Al = ll | 0);
  let xh = Dh ^ Ah,
    xl = Dl ^ Al;
  (Dh = rotrSH(xh, xl, 16)),
    (Dl = rotrSL(xh, xl, 16)),
    ({ h: Ch, l: Cl } = add(Ch, Cl, Dh, Dl)),
    (xh = Bh ^ Ch),
    (xl = Bl ^ Cl),
    (Bh = rotrBH(xh, xl, 63)),
    (Bl = rotrBL(xh, xl, 63)),
    (BBUF[2 * a] = Al),
    (BBUF[2 * a + 1] = Ah),
    (BBUF[2 * b] = Bl),
    (BBUF[2 * b + 1] = Bh),
    (BBUF[2 * c] = Cl),
    (BBUF[2 * c + 1] = Ch),
    (BBUF[2 * d] = Dl),
    (BBUF[2 * d + 1] = Dh);
}
function checkBlake2Opts(outputLen, opts2 = {}, keyLen, saltLen, persLen) {
  if ((anumber(keyLen), outputLen <= 0 || outputLen > keyLen))
    throw new Error('"dkLen" must be 1..' + keyLen + ', got ' + outputLen);
  let { key, salt, personalization } = opts2;
  if (key !== void 0 && (key.length < 1 || key.length > keyLen))
    throw new Error('"key" expected to be undefined or of length=1..' + keyLen);
  salt !== void 0 && abytes(salt, saltLen, 'salt'),
    personalization !== void 0 && abytes(personalization, persLen, 'personalization');
}
var _BLAKE2 = class {
    buffer;
    buffer32;
    finished = !1;
    destroyed = !1;
    length = 0;
    pos = 0;
    blockLen;
    outputLen;
    canXOF = !1;
    constructor(blockLen, outputLen) {
      anumber(blockLen),
        anumber(outputLen),
        (this.blockLen = blockLen),
        (this.outputLen = outputLen),
        (this.buffer = new Uint8Array(blockLen)),
        (this.buffer32 = u32(this.buffer));
    }
    update(data) {
      aexists(this), abytes(data);
      let { blockLen, buffer, buffer32 } = this,
        len = data.length,
        offset = data.byteOffset,
        buf = data.buffer;
      for (let pos = 0; pos < len; ) {
        this.pos === blockLen &&
          (swap32IfBE(buffer32), this.compress(buffer32, 0, !1), swap32IfBE(buffer32), (this.pos = 0));
        let take = Math.min(blockLen - this.pos, len - pos),
          dataOffset = offset + pos;
        if (take === blockLen && !(dataOffset % 4) && pos + take < len) {
          let data32 = new Uint32Array(buf, dataOffset, Math.floor((len - pos) / 4));
          swap32IfBE(data32);
          for (let pos32 = 0; pos + blockLen < len; pos32 += buffer32.length, pos += blockLen)
            (this.length += blockLen), this.compress(data32, pos32, !1);
          swap32IfBE(data32);
          continue;
        }
        buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos),
          (this.pos += take),
          (this.length += take),
          (pos += take);
      }
      return this;
    }
    digestInto(out) {
      if ((aexists(this), aoutput(out, this), out.byteOffset & 3))
        throw new RangeError('"output" expected 4-byte aligned byteOffset, got ' + out.byteOffset);
      let { pos, buffer32 } = this;
      (this.finished = !0),
        this.buffer.fill(0, pos),
        swap32IfBE(buffer32),
        this.compress(buffer32, 0, !0),
        swap32IfBE(buffer32);
      let state = this.get(),
        out32 = out === this.buffer ? buffer32 : u32(out),
        full = Math.floor(this.outputLen / 4);
      for (let i = 0; i < full; i++) out32[i] = swap8IfBE(state[i]);
      let tail = this.outputLen % 4;
      if (!tail) return;
      let off = full * 4,
        word = state[full];
      for (let i = 0; i < tail; i++) out[off + i] = word >>> (8 * i);
    }
    digest() {
      let { buffer, outputLen } = this;
      this.digestInto(buffer);
      let res = buffer.slice(0, outputLen);
      return this.destroy(), res;
    }
    _cloneInto(to) {
      let { buffer, length, finished, destroyed, outputLen, pos } = this;
      return (
        (to ||= new this.constructor({ dkLen: outputLen })),
        to.set(...this.get()),
        to.buffer.set(buffer),
        (to.destroyed = destroyed),
        (to.finished = finished),
        (to.length = length),
        (to.pos = pos),
        (to.outputLen = outputLen),
        to
      );
    }
    clone() {
      return this._cloneInto();
    }
  },
  _BLAKE2b = class extends _BLAKE2 {
    // Same IV words as SHA-512 / BLAKE2b, encoded as LE u32 low/high halves.
    v0l = B2B_IV[0] | 0;
    v0h = B2B_IV[1] | 0;
    v1l = B2B_IV[2] | 0;
    v1h = B2B_IV[3] | 0;
    v2l = B2B_IV[4] | 0;
    v2h = B2B_IV[5] | 0;
    v3l = B2B_IV[6] | 0;
    v3h = B2B_IV[7] | 0;
    v4l = B2B_IV[8] | 0;
    v4h = B2B_IV[9] | 0;
    v5l = B2B_IV[10] | 0;
    v5h = B2B_IV[11] | 0;
    v6l = B2B_IV[12] | 0;
    v6h = B2B_IV[13] | 0;
    v7l = B2B_IV[14] | 0;
    v7h = B2B_IV[15] | 0;
    constructor(opts2 = {}) {
      opts2 = checkOpts({}, opts2);
      let olen = opts2.dkLen === void 0 ? 64 : opts2.dkLen;
      super(128, olen), checkBlake2Opts(olen, opts2, 64, 16, 16);
      let { key, personalization, salt } = opts2,
        keyLength = 0;
      if (
        (key !== void 0 && (abytes(key, void 0, 'key'), (keyLength = key.length)),
        (this.v0l ^= this.outputLen | (keyLength << 8) | 65536 | (1 << 24)),
        salt !== void 0)
      ) {
        abytes(salt, void 0, 'salt');
        let slt = u32(copyBytes(salt));
        (this.v4l ^= swap8IfBE(slt[0])),
          (this.v4h ^= swap8IfBE(slt[1])),
          (this.v5l ^= swap8IfBE(slt[2])),
          (this.v5h ^= swap8IfBE(slt[3]));
      }
      if (personalization !== void 0) {
        abytes(personalization, void 0, 'personalization');
        let pers = u32(copyBytes(personalization));
        (this.v6l ^= swap8IfBE(pers[0])),
          (this.v6h ^= swap8IfBE(pers[1])),
          (this.v7l ^= swap8IfBE(pers[2])),
          (this.v7h ^= swap8IfBE(pers[3]));
      }
      if (key !== void 0) {
        let tmp = new Uint8Array(this.blockLen);
        tmp.set(key), this.update(tmp), clean(tmp);
      }
    }
    // prettier-ignore
    get() {
    let { v0l, v0h, v1l, v1h, v2l, v2h, v3l, v3h, v4l, v4h, v5l, v5h, v6l, v6h, v7l, v7h } = this;
    return [v0l, v0h, v1l, v1h, v2l, v2h, v3l, v3h, v4l, v4h, v5l, v5h, v6l, v6h, v7l, v7h];
  }
    // prettier-ignore
    set(v0l, v0h, v1l, v1h, v2l, v2h, v3l, v3h, v4l, v4h, v5l, v5h, v6l, v6h, v7l, v7h) {
    this.v0l = v0l | 0, this.v0h = v0h | 0, this.v1l = v1l | 0, this.v1h = v1h | 0, this.v2l = v2l | 0, this.v2h = v2h | 0, this.v3l = v3l | 0, this.v3h = v3h | 0, this.v4l = v4l | 0, this.v4h = v4h | 0, this.v5l = v5l | 0, this.v5h = v5h | 0, this.v6l = v6l | 0, this.v6h = v6h | 0, this.v7l = v7l | 0, this.v7h = v7h | 0;
  }
    compress(msg, offset, isLast) {
      let { v0l, v0h, v1l, v1h, v2l, v2h, v3l, v3h, v4l, v4h, v5l, v5h, v6l, v6h, v7l, v7h } = this;
      (BBUF[0] = v0l),
        (BBUF[1] = v0h),
        (BBUF[2] = v1l),
        (BBUF[3] = v1h),
        (BBUF[4] = v2l),
        (BBUF[5] = v2h),
        (BBUF[6] = v3l),
        (BBUF[7] = v3h),
        (BBUF[8] = v4l),
        (BBUF[9] = v4h),
        (BBUF[10] = v5l),
        (BBUF[11] = v5h),
        (BBUF[12] = v6l),
        (BBUF[13] = v6h),
        (BBUF[14] = v7l),
        (BBUF[15] = v7h),
        BBUF.set(B2B_IV, 16);
      let l = fromNumL(this.length),
        h = fromNumH(this.length);
      (BBUF[24] = B2B_IV[8] ^ l),
        (BBUF[25] = B2B_IV[9] ^ h),
        isLast && ((BBUF[28] = ~BBUF[28]), (BBUF[29] = ~BBUF[29]));
      let j = 0,
        s = BSIGMA;
      for (let i = 0; i < 12; i++)
        G1b(0, 4, 8, 12, msg, offset + 2 * s[j++]),
          G2b(0, 4, 8, 12, msg, offset + 2 * s[j++]),
          G1b(1, 5, 9, 13, msg, offset + 2 * s[j++]),
          G2b(1, 5, 9, 13, msg, offset + 2 * s[j++]),
          G1b(2, 6, 10, 14, msg, offset + 2 * s[j++]),
          G2b(2, 6, 10, 14, msg, offset + 2 * s[j++]),
          G1b(3, 7, 11, 15, msg, offset + 2 * s[j++]),
          G2b(3, 7, 11, 15, msg, offset + 2 * s[j++]),
          G1b(0, 5, 10, 15, msg, offset + 2 * s[j++]),
          G2b(0, 5, 10, 15, msg, offset + 2 * s[j++]),
          G1b(1, 6, 11, 12, msg, offset + 2 * s[j++]),
          G2b(1, 6, 11, 12, msg, offset + 2 * s[j++]),
          G1b(2, 7, 8, 13, msg, offset + 2 * s[j++]),
          G2b(2, 7, 8, 13, msg, offset + 2 * s[j++]),
          G1b(3, 4, 9, 14, msg, offset + 2 * s[j++]),
          G2b(3, 4, 9, 14, msg, offset + 2 * s[j++]);
      (this.v0l ^= BBUF[0] ^ BBUF[16]),
        (this.v0h ^= BBUF[1] ^ BBUF[17]),
        (this.v1l ^= BBUF[2] ^ BBUF[18]),
        (this.v1h ^= BBUF[3] ^ BBUF[19]),
        (this.v2l ^= BBUF[4] ^ BBUF[20]),
        (this.v2h ^= BBUF[5] ^ BBUF[21]),
        (this.v3l ^= BBUF[6] ^ BBUF[22]),
        (this.v3h ^= BBUF[7] ^ BBUF[23]),
        (this.v4l ^= BBUF[8] ^ BBUF[24]),
        (this.v4h ^= BBUF[9] ^ BBUF[25]),
        (this.v5l ^= BBUF[10] ^ BBUF[26]),
        (this.v5h ^= BBUF[11] ^ BBUF[27]),
        (this.v6l ^= BBUF[12] ^ BBUF[28]),
        (this.v6h ^= BBUF[13] ^ BBUF[29]),
        (this.v7l ^= BBUF[14] ^ BBUF[30]),
        (this.v7h ^= BBUF[15] ^ BBUF[31]),
        clean(BBUF);
    }
    destroy() {
      (this.destroyed = !0), clean(this.buffer32), this.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    }
  },
  blake2b = /* @__PURE__ */ createHasher((opts2) => new _BLAKE2b(opts2));
function _compress(s, offset, msg, rounds, v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15) {
  let j = 0;
  for (let i = 0; i < rounds; i++)
    ({ a: v0, b: v4, c: v8, d: v12 } = G1s(v0, v4, v8, v12, msg[offset + s[j++]])),
      ({ a: v0, b: v4, c: v8, d: v12 } = G2s(v0, v4, v8, v12, msg[offset + s[j++]])),
      ({ a: v1, b: v5, c: v9, d: v13 } = G1s(v1, v5, v9, v13, msg[offset + s[j++]])),
      ({ a: v1, b: v5, c: v9, d: v13 } = G2s(v1, v5, v9, v13, msg[offset + s[j++]])),
      ({ a: v2, b: v6, c: v10, d: v14 } = G1s(v2, v6, v10, v14, msg[offset + s[j++]])),
      ({ a: v2, b: v6, c: v10, d: v14 } = G2s(v2, v6, v10, v14, msg[offset + s[j++]])),
      ({ a: v3, b: v7, c: v11, d: v15 } = G1s(v3, v7, v11, v15, msg[offset + s[j++]])),
      ({ a: v3, b: v7, c: v11, d: v15 } = G2s(v3, v7, v11, v15, msg[offset + s[j++]])),
      ({ a: v0, b: v5, c: v10, d: v15 } = G1s(v0, v5, v10, v15, msg[offset + s[j++]])),
      ({ a: v0, b: v5, c: v10, d: v15 } = G2s(v0, v5, v10, v15, msg[offset + s[j++]])),
      ({ a: v1, b: v6, c: v11, d: v12 } = G1s(v1, v6, v11, v12, msg[offset + s[j++]])),
      ({ a: v1, b: v6, c: v11, d: v12 } = G2s(v1, v6, v11, v12, msg[offset + s[j++]])),
      ({ a: v2, b: v7, c: v8, d: v13 } = G1s(v2, v7, v8, v13, msg[offset + s[j++]])),
      ({ a: v2, b: v7, c: v8, d: v13 } = G2s(v2, v7, v8, v13, msg[offset + s[j++]])),
      ({ a: v3, b: v4, c: v9, d: v14 } = G1s(v3, v4, v9, v14, msg[offset + s[j++]])),
      ({ a: v3, b: v4, c: v9, d: v14 } = G2s(v3, v4, v9, v14, msg[offset + s[j++]]));
  return { v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15 };
}

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/hashes/argon2.js
var AT = { Argon2d: 0, Argon2i: 1, Argon2id: 2 },
  ARGON2_SYNC_POINTS = 4,
  abytesOrZero = (buf, errorTitle = '') => (buf === void 0 ? Uint8Array.of() : kdfInputToBytes(buf, errorTitle)),
  A2_BUF = new Uint32Array(256);
function G(a, b, c, d) {
  let Al = A2_BUF[2 * a],
    Ah = A2_BUF[2 * a + 1],
    Bl = A2_BUF[2 * b],
    Bh = A2_BUF[2 * b + 1],
    Cl = A2_BUF[2 * c],
    Ch = A2_BUF[2 * c + 1],
    Dl = A2_BUF[2 * d],
    Dh = A2_BUF[2 * d + 1],
    ml = 0,
    mh = 0,
    rl = 0,
    xh = 0,
    xl = 0;
  (ml = Math.imul(Al, Bl)),
    (mh = (((Al >>> 0) * (Bl >>> 0) - (ml >>> 0)) / 4294967296 + 0.5) | 0),
    (rl = (Al >>> 0) + (Bl >>> 0) + ((ml << 1) >>> 0)),
    (Ah = (Ah + Bh + ((mh << 1) | (ml >>> 31)) + ((rl / 4294967296) | 0)) | 0),
    (Al = rl | 0),
    (xh = Dh ^ Ah),
    (xl = Dl ^ Al),
    (Dh = xl),
    (Dl = xh),
    (ml = Math.imul(Cl, Dl)),
    (mh = (((Cl >>> 0) * (Dl >>> 0) - (ml >>> 0)) / 4294967296 + 0.5) | 0),
    (rl = (Cl >>> 0) + (Dl >>> 0) + ((ml << 1) >>> 0)),
    (Ch = (Ch + Dh + ((mh << 1) | (ml >>> 31)) + ((rl / 4294967296) | 0)) | 0),
    (Cl = rl | 0),
    (xh = Bh ^ Ch),
    (xl = Bl ^ Cl),
    (Bh = (xh >>> 24) | (xl << 8)),
    (Bl = (xh << 8) | (xl >>> 24)),
    (ml = Math.imul(Al, Bl)),
    (mh = (((Al >>> 0) * (Bl >>> 0) - (ml >>> 0)) / 4294967296 + 0.5) | 0),
    (rl = (Al >>> 0) + (Bl >>> 0) + ((ml << 1) >>> 0)),
    (Ah = (Ah + Bh + ((mh << 1) | (ml >>> 31)) + ((rl / 4294967296) | 0)) | 0),
    (Al = rl | 0),
    (xh = Dh ^ Ah),
    (xl = Dl ^ Al),
    (Dh = (xh >>> 16) | (xl << 16)),
    (Dl = (xh << 16) | (xl >>> 16)),
    (ml = Math.imul(Cl, Dl)),
    (mh = (((Cl >>> 0) * (Dl >>> 0) - (ml >>> 0)) / 4294967296 + 0.5) | 0),
    (rl = (Cl >>> 0) + (Dl >>> 0) + ((ml << 1) >>> 0)),
    (Ch = (Ch + Dh + ((mh << 1) | (ml >>> 31)) + ((rl / 4294967296) | 0)) | 0),
    (Cl = rl | 0),
    (xh = Bh ^ Ch),
    (xl = Bl ^ Cl),
    (Bh = (xh << 1) | (xl >>> 31)),
    (Bl = (xh >>> 31) | (xl << 1)),
    (A2_BUF[2 * a] = Al),
    (A2_BUF[2 * a + 1] = Ah),
    (A2_BUF[2 * b] = Bl),
    (A2_BUF[2 * b + 1] = Bh),
    (A2_BUF[2 * c] = Cl),
    (A2_BUF[2 * c + 1] = Ch),
    (A2_BUF[2 * d] = Dl),
    (A2_BUF[2 * d + 1] = Dh);
}
function P(v00, v01, v02, v03, v04, v05, v06, v07, v08, v09, v10, v11, v12, v13, v14, v15) {
  G(v00, v04, v08, v12),
    G(v01, v05, v09, v13),
    G(v02, v06, v10, v14),
    G(v03, v07, v11, v15),
    G(v00, v05, v10, v15),
    G(v01, v06, v11, v12),
    G(v02, v07, v08, v13),
    G(v03, v04, v09, v14);
}
function block(x, xPos, yPos, outPos, needXor) {
  if (needXor)
    for (let i = 0; i < 256; i++) {
      let r = x[xPos + i] ^ x[yPos + i];
      (A2_BUF[i] = r), (x[outPos + i] ^= r);
    }
  else
    for (let i = 0; i < 256; i++) {
      let r = x[xPos + i] ^ x[yPos + i];
      (A2_BUF[i] = r), (x[outPos + i] = r);
    }
  for (let i = 0; i < 128; i += 16)
    P(i, i + 1, i + 2, i + 3, i + 4, i + 5, i + 6, i + 7, i + 8, i + 9, i + 10, i + 11, i + 12, i + 13, i + 14, i + 15);
  for (let i = 0; i < 16; i += 2)
    P(
      i,
      i + 1,
      i + 16,
      i + 17,
      i + 32,
      i + 33,
      i + 48,
      i + 49,
      i + 64,
      i + 65,
      i + 80,
      i + 81,
      i + 96,
      i + 97,
      i + 112,
      i + 113,
    );
  for (let i = 0; i < 256; i++) x[outPos + i] ^= A2_BUF[i];
  clean(A2_BUF);
}
function Hp(A, dkLen) {
  let A8 = u8(A),
    T = new Uint32Array(1),
    T8 = u8(T);
  if (((T[0] = swap8IfBE(dkLen)), dkLen <= 64)) return blake2b.create({ dkLen }).update(T8).update(A8).digest();
  let out = new Uint8Array(dkLen),
    V = blake2b.create({}).update(T8).update(A8).digest(),
    pos = 0;
  for (out.set(V.subarray(0, 32)), pos += 32; dkLen - pos > 64; pos += 32) {
    let Vh = blake2b.create({}).update(V);
    Vh.digestInto(V), Vh.destroy(), out.set(V.subarray(0, 32), pos);
  }
  return out.set(blake2b(V, { dkLen: dkLen - pos }), pos), clean(V, T), out;
}
function indexAlpha(r, s, laneLen, segmentLen, index, randL, sameLane = !1) {
  let area;
  r === 0
    ? s === 0
      ? (area = index - 1)
      : sameLane
      ? (area = s * segmentLen + index - 1)
      : (area = s * segmentLen + (index == 0 ? -1 : 0))
    : sameLane
    ? (area = laneLen - segmentLen + index - 1)
    : (area = laneLen - segmentLen + (index == 0 ? -1 : 0));
  let startPos = r !== 0 && s !== ARGON2_SYNC_POINTS - 1 ? (s + 1) * segmentLen : 0,
    randLow = Math.imul(randL, randL),
    randHigh = (((randL >>> 0) * (randL >>> 0) - (randLow >>> 0)) / 4294967296 + 0.5) | 0,
    areaLow = Math.imul(area, randHigh),
    areaHigh = (((area >>> 0) * (randHigh >>> 0) - (areaLow >>> 0)) / 4294967296 + 0.5) | 0,
    rel = area - 1 - areaHigh;
  return (startPos + rel) % laneLen;
}
var maxUint32 = Math.pow(2, 32),
  ARGON2_DEFAULT_MEMORY = 1024 ** 2,
  ARGON2_DEFAULT_MAXMEM = ARGON2_DEFAULT_MEMORY * 1024;
function isU32(num) {
  return Number.isSafeInteger(num) && num >= 0 && num < maxUint32;
}
function argon2Opts(opts2 = {}) {
  opts2 = checkOpts({}, opts2);
  let merged = {
    t: 3,
    m: ARGON2_DEFAULT_MEMORY,
    p: 1,
    version: 19,
    dkLen: 32,
    maxmem: ARGON2_DEFAULT_MAXMEM,
    asyncTick: 10,
  };
  for (let [k, v] of Object.entries(opts2)) v !== void 0 && (merged[k] = v);
  let { dkLen, p, m, t, version, onProgress, asyncTick } = merged;
  if (!isU32(dkLen) || dkLen < 4) throw new Error('"dkLen" must be 4..');
  if (!isU32(p) || p < 1 || p >= Math.pow(2, 24)) throw new Error('"p" must be 1..2^24');
  if (!isU32(m)) throw new Error('"m" must be 0..2^32');
  if (!isU32(t) || t < 1) throw new Error('"t" (iterations) must be 1..2^32');
  if (onProgress !== void 0 && typeof onProgress != 'function') throw new Error('"onProgress" must be a function');
  if ((anumber(asyncTick, 'asyncTick'), !isU32(m) || m < 8 * p))
    throw new Error('"m" (memory) must be at least 8*p bytes');
  if (version !== 16 && version !== 19) throw new Error('"version" must be 0x10 or 0x13, got ' + version);
  return merged;
}
function argon2InitialHash(password, salt, type, opts2) {
  let ownedInputs = [],
    BUF = new Uint32Array(1),
    BUF8 = u8(BUF),
    h,
    H0,
    succeeded = !1,
    rememberOwned = (input, bytes) => (typeof input == 'string' && ownedInputs.push(bytes), bytes);
  try {
    let passwordBytes = rememberOwned(password, kdfInputToBytes(password, 'password')),
      saltBytes = rememberOwned(salt, kdfInputToBytes(salt, 'salt'));
    if (!isU32(passwordBytes.length)) throw new Error('"password" must be less of length 1..4Gb');
    if (!isU32(saltBytes.length) || saltBytes.length < 8) throw new Error('"salt" must be of length 8..4Gb');
    if (!Object.values(AT).includes(type)) throw new Error('"type" was invalid');
    let { p, dkLen, m, t, version, key, personalization, maxmem, onProgress, asyncTick } = argon2Opts(opts2),
      keyInput = key;
    key = rememberOwned(keyInput, abytesOrZero(keyInput, 'key'));
    let personalizationInput = personalization;
    (personalization = rememberOwned(personalizationInput, abytesOrZero(personalizationInput, 'personalization'))),
      (h = blake2b.create());
    for (let item of [p, dkLen, m, t, version, type]) (BUF[0] = swap8IfBE(item)), h.update(BUF8);
    for (let i of [passwordBytes, saltBytes, key, personalization])
      (BUF[0] = swap8IfBE(i.length)), h.update(BUF8).update(i);
    return (
      (H0 = new Uint32Array(18)),
      h.digestInto(u8(H0)),
      (succeeded = !0),
      { H0, p, dkLen, m, t, version, maxmem, onProgress, asyncTick }
    );
  } finally {
    h && h.destroy(), clean(BUF, ...ownedInputs), !succeeded && H0 && clean(H0);
  }
}
function argon2Init(password, salt, type, opts2) {
  let { H0, p, dkLen, m, t, version, maxmem, onProgress, asyncTick } = argon2InitialHash(password, salt, type, opts2);
  try {
    let lanes = p,
      mP = 4 * p * Math.floor(m / (ARGON2_SYNC_POINTS * p)),
      laneLen = Math.floor(mP / p),
      segmentLen = Math.floor(laneLen / ARGON2_SYNC_POINTS),
      memUsed = mP * 1024;
    if (!isU32(maxmem)) throw new Error('"maxmem" expected <2**32, got ' + maxmem);
    if (memUsed > maxmem) throw new Error('"maxmem" limit was hit: memUsed(mP*1024)=' + memUsed + ', maxmem=' + maxmem);
    let B2 = new Uint32Array(memUsed / 4);
    for (let l = 0; l < p; l++) {
      let i = 256 * laneLen * l;
      (H0[17] = swap8IfBE(l)),
        (H0[16] = swap8IfBE(0)),
        B2.set(swap32IfBE(u32(Hp(H0, 1024))), i),
        (H0[16] = swap8IfBE(1)),
        B2.set(swap32IfBE(u32(Hp(H0, 1024))), i + 256);
    }
    let perBlock = () => {};
    if (onProgress) {
      let totalBlock = t * ARGON2_SYNC_POINTS * p * segmentLen - 2 * p,
        callbackPer = Math.max(Math.floor(totalBlock / 1e4), 1),
        blockCnt = 0;
      perBlock = () => {
        blockCnt++,
          onProgress && (!(blockCnt % callbackPer) || blockCnt === totalBlock) && onProgress(blockCnt / totalBlock);
      };
    }
    return { type, mP, p, t, version, B: B2, laneLen, lanes, segmentLen, dkLen, perBlock, asyncTick };
  } finally {
    clean(H0);
  }
}
function argon2Output(B2, p, laneLen, dkLen) {
  let B_final = new Uint32Array(256);
  for (let l = 0; l < p; l++) for (let j = 0; j < 256; j++) B_final[j] ^= B2[256 * (laneLen * l + laneLen - 1) + j];
  let res = Hp(swap32IfBE(B_final), dkLen);
  return clean(B2, B_final), res;
}
function* argon2Blocks(ctx, address) {
  let { type, mP, p, t, version, B: B2, laneLen, lanes, segmentLen, perBlock } = ctx;
  (address[256 + 6] = mP), (address[256 + 8] = t), (address[256 + 10] = type);
  for (let r = 0; r < t; r++) {
    let needXor = r !== 0 && version === 19;
    address[256 + 0] = r;
    for (let s = 0; s < ARGON2_SYNC_POINTS; s++) {
      address[256 + 4] = s;
      let dataIndependent = type == AT.Argon2i || (type == AT.Argon2id && r === 0 && s < 2);
      for (let l = 0; l < p; l++) {
        (address[256 + 2] = l), (address[256 + 12] = 0);
        let startPos = 0;
        r === 0 &&
          s === 0 &&
          ((startPos = 2),
          dataIndependent &&
            (address[256 + 12]++, block(address, 256, 2 * 256, 0, !1), block(address, 0, 2 * 256, 0, !1)));
        let offset = l * laneLen + s * segmentLen + startPos;
        for (let index = startPos; index < segmentLen; index++, offset++) {
          perBlock();
          let prev = offset % laneLen ? offset - 1 : offset + laneLen - 1,
            randL,
            randH;
          if (dataIndependent) {
            let i128 = index % 128;
            i128 === 0 && (address[256 + 12]++, block(address, 256, 2 * 256, 0, !1), block(address, 0, 2 * 256, 0, !1)),
              (randL = address[2 * i128]),
              (randH = address[2 * i128 + 1]);
          } else {
            let T = 256 * prev;
            (randL = B2[T]), (randH = B2[T + 1]);
          }
          let refLane = r === 0 && s === 0 ? l : randH % lanes,
            refPos = indexAlpha(r, s, laneLen, segmentLen, index, randL, refLane == l),
            refBlock = laneLen * refLane + refPos;
          block(B2, 256 * prev, 256 * refBlock, offset * 256, needXor), yield;
        }
      }
    }
  }
  clean(address);
}
function argon2(type, password, salt, opts2) {
  let ctx = argon2Init(password, salt, type, opts2),
    blocks = argon2Blocks(ctx, new Uint32Array(3 * 256));
  for (; !blocks.next().done; );
  return argon2Output(ctx.B, ctx.p, ctx.laneLen, ctx.dkLen);
}
var argon2id = (password, salt, opts2 = {}) => argon2(AT.Argon2id, password, salt, opts2);
async function argon2Async(type, password, salt, opts2) {
  let ctx = argon2Init(password, salt, type, opts2),
    address = new Uint32Array(3 * 256),
    blocks = argon2Blocks(ctx, address),
    abort = () => clean(address, ctx.B),
    ts = Date.now();
  for (; !blocks.next().done; ) {
    let diff = Date.now() - ts;
    (diff >= 0 && diff < ctx.asyncTick) || (await nextTick(abort), (ts = Date.now()));
  }
  return argon2Output(ctx.B, ctx.p, ctx.laneLen, ctx.dkLen);
}
var argon2idAsync = (password, salt, opts2 = {}) => argon2Async(AT.Argon2id, password, salt, opts2);

// C:/Users/Gem/.gemini/antigravity/brain/7ff79179-6fc3-4391-8104-080423adce6d/scratch/noble/node_modules/@noble/hashes/blake3.js
var B3_Flags = {
    CHUNK_START: 1,
    CHUNK_END: 2,
    PARENT: 4,
    ROOT: 8,
    KEYED_HASH: 16,
    DERIVE_KEY_CONTEXT: 32,
    DERIVE_KEY_MATERIAL: 64,
  },
  B3_IV = /* @__PURE__ */ SHA256_IV.slice(),
  B3_SIGMA = /* @__PURE__ */ (() => {
    let Id = Array.from({ length: 16 }, (_, i) => i),
      permute = (arr) => [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8].map((i) => arr[i]),
      res = [];
    for (let i = 0, v = Id; i < 7; i++, v = permute(v)) res.push(...v);
    return Uint8Array.from(res);
  })(),
  _BLAKE3 = class extends _BLAKE2 {
    canXOF = !0;
    chunkPos = 0;
    // Position of current block in chunk
    // How many chunks we already have; exact while this stays within
    // JS's safe-integer range.
    chunksDone = 0;
    flags = 0;
    IV;
    state;
    stack = [];
    // Output
    posOut = 0;
    bufferOut32 = new Uint32Array(16);
    bufferOut;
    // Index of output chunk; exact while this stays within JS's
    // safe-integer range.
    chunkOut = 0;
    enableXOF = !0;
    constructor(opts2 = {}, flags = 0) {
      (opts2 = checkOpts({}, opts2)), super(64, opts2.dkLen === void 0 ? 32 : opts2.dkLen);
      let { key, context } = opts2,
        hasContext = context !== void 0;
      if (key !== void 0) {
        if (hasContext) throw new Error('cannot use both "key" and "context"');
        abytes(key, 32, 'key');
        let k = copyBytes(key);
        (this.IV = u32(k)), swap32IfBE(this.IV), (this.flags = flags | B3_Flags.KEYED_HASH);
      } else if (hasContext) {
        abytes(context, void 0, 'context');
        let ctx = context,
          contextKey = new _BLAKE3({ dkLen: 32 }, B3_Flags.DERIVE_KEY_CONTEXT).update(ctx).digest();
        (this.IV = u32(contextKey)), swap32IfBE(this.IV), (this.flags = flags | B3_Flags.DERIVE_KEY_MATERIAL);
      } else (this.IV = B3_IV), (this.flags = flags);
      (this.state = this.IV.slice()), (this.bufferOut = u8(this.bufferOut32));
    }
    // _BLAKE2's scalar-state hooks are unused here: BLAKE3 keeps its tree/XOF state in arrays and
    // copies it directly in _cloneInto().
    get() {
      return [];
    }
    set() {}
    // Truncated chunk/parent compression: seed v8..v15 as IV[0..3], t0, t1,
    // block length, and flags, then keep only the first 8 output words.
    b2Compress(counter, flags, buf, bufPos = 0) {
      let { state: s, pos } = this,
        t0 = fromNumL(counter),
        t1 = fromNumH(counter),
        { v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15 } = _compress(
          B3_SIGMA,
          bufPos,
          buf,
          7,
          s[0],
          s[1],
          s[2],
          s[3],
          s[4],
          s[5],
          s[6],
          s[7],
          B3_IV[0],
          B3_IV[1],
          B3_IV[2],
          B3_IV[3],
          t0,
          t1,
          pos,
          flags,
        );
      (s[0] = v0 ^ v8),
        (s[1] = v1 ^ v9),
        (s[2] = v2 ^ v10),
        (s[3] = v3 ^ v11),
        (s[4] = v4 ^ v12),
        (s[5] = v5 ^ v13),
        (s[6] = v6 ^ v14),
        (s[7] = v7 ^ v15);
    }
    compress(buf, bufPos = 0, isLast = !1) {
      let flags = this.flags;
      if (
        (this.chunkPos || (flags |= B3_Flags.CHUNK_START),
        (this.chunkPos === 15 || isLast) && (flags |= B3_Flags.CHUNK_END),
        isLast || (this.pos = this.blockLen),
        this.b2Compress(this.chunksDone, flags, buf, bufPos),
        (this.chunkPos += 1),
        this.chunkPos === 16 || isLast)
      ) {
        let chunk = this.state;
        this.state = this.IV.slice();
        for (
          let last, chunks = this.chunksDone + 1;
          (isLast || !(chunks & 1)) && (last = this.stack.pop());
          chunks = Math.floor(chunks / 2)
        )
          this.buffer32.set(last, 0),
            this.buffer32.set(chunk, 8),
            (this.pos = this.blockLen),
            this.b2Compress(0, this.flags | B3_Flags.PARENT, this.buffer32, 0),
            (chunk = this.state),
            (this.state = this.IV.slice());
        this.chunksDone++, (this.chunkPos = 0), this.stack.push(chunk);
      }
      this.pos = 0;
    }
    // Overriding hides _BLAKE2's flat implementation, which would otherwise be inherited
    // and silently miss the tree state (CV stack, chunk counters; get()/set() are stubs here).
    _cloneInto(to) {
      let staleOutput = !!to && to.finished && !to.destroyed;
      to = super._cloneInto(to);
      let { IV, flags, state, chunkPos, posOut, chunkOut, stack, chunksDone } = this;
      return (
        to.state.set(state),
        (to.stack = stack.map((i) => Uint32Array.from(i))),
        IV === B3_IV
          ? (to.IV !== B3_IV && clean(to.IV), (to.IV = B3_IV))
          : to.IV === B3_IV
          ? (to.IV = IV.slice())
          : to.IV.set(IV),
        (to.flags = flags),
        (to.chunkPos = chunkPos),
        (to.chunksDone = chunksDone),
        (to.posOut = posOut),
        (to.chunkOut = chunkOut),
        (to.enableXOF = this.enableXOF),
        this.finished ? to.bufferOut32.set(this.bufferOut32) : staleOutput && clean(to.bufferOut32),
        to
      );
    }
    destroy() {
      (this.destroyed = !0),
        clean(this.state, this.buffer32, this.bufferOut32),
        this.IV !== B3_IV && clean(this.IV),
        clean(...this.stack);
    }
    // Root/XOF compression: rerun the same ROOT inputs with incrementing output
    // counter `t` and materialize all 16 output words.
    // Same as b2Compress, but doesn't modify state and returns 16 u32 array (instead of 8)
    b2CompressOut() {
      let { state: s, pos, flags, buffer32, bufferOut32: out32 } = this,
        outCounter = this.chunkOut++,
        t0 = fromNumL(outCounter),
        t1 = fromNumH(outCounter);
      swap32IfBE(buffer32);
      let { v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15 } = _compress(
        B3_SIGMA,
        0,
        buffer32,
        7,
        s[0],
        s[1],
        s[2],
        s[3],
        s[4],
        s[5],
        s[6],
        s[7],
        B3_IV[0],
        B3_IV[1],
        B3_IV[2],
        B3_IV[3],
        t0,
        t1,
        pos,
        flags,
      );
      (out32[0] = v0 ^ v8),
        (out32[1] = v1 ^ v9),
        (out32[2] = v2 ^ v10),
        (out32[3] = v3 ^ v11),
        (out32[4] = v4 ^ v12),
        (out32[5] = v5 ^ v13),
        (out32[6] = v6 ^ v14),
        (out32[7] = v7 ^ v15),
        (out32[8] = s[0] ^ v8),
        (out32[9] = s[1] ^ v9),
        (out32[10] = s[2] ^ v10),
        (out32[11] = s[3] ^ v11),
        (out32[12] = s[4] ^ v12),
        (out32[13] = s[5] ^ v13),
        (out32[14] = s[6] ^ v14),
        (out32[15] = s[7] ^ v15),
        swap32IfBE(buffer32),
        swap32IfBE(out32),
        (this.posOut = 0);
    }
    finish() {
      if (this.finished) return;
      (this.finished = !0), this.buffer.fill(0, this.pos);
      let flags = this.flags | B3_Flags.ROOT;
      this.stack.length
        ? ((flags |= B3_Flags.PARENT),
          swap32IfBE(this.buffer32),
          this.compress(this.buffer32, 0, !0),
          swap32IfBE(this.buffer32),
          (this.chunksDone = 0),
          (this.pos = this.blockLen))
        : (flags |= (this.chunkPos ? 0 : B3_Flags.CHUNK_START) | B3_Flags.CHUNK_END),
        (this.flags = flags),
        this.b2CompressOut();
    }
    writeInto(out) {
      aexists(this, !1), abytes(out), this.finish();
      let { blockLen, bufferOut } = this;
      for (let pos = 0, len = out.length; pos < len; ) {
        this.posOut >= blockLen && this.b2CompressOut();
        let take = Math.min(blockLen - this.posOut, len - pos);
        out.set(bufferOut.subarray(this.posOut, this.posOut + take), pos), (this.posOut += take), (pos += take);
      }
      return out;
    }
    xofInto(out) {
      if (!this.enableXOF) throw new Error('no XOF after digest()');
      return this.writeInto(out);
    }
    xof(bytes) {
      return anumber(bytes), this.xofInto(new Uint8Array(bytes));
    }
    digestInto(out) {
      if ((aoutput(out, this), this.finished)) throw new Error('digest() was already called');
      (this.enableXOF = !1),
        this.writeInto(out.length === this.outputLen ? out : out.subarray(0, this.outputLen)),
        this.destroy();
    }
    digest() {
      let out = new Uint8Array(this.outputLen);
      return this.digestInto(out), out;
    }
  },
  blake3 = /* @__PURE__ */ createHasher((opts2 = {}) => new _BLAKE3(opts2));
// Annotate the CommonJS export names for ESM import in node:
0 &&
  (module.exports = {
    argon2id,
    argon2idAsync,
    blake3,
    ml_dsa65,
    ml_kem768,
    ml_kem768_x25519,
  });
/*! Bundled license information:

@noble/curves/utils.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/abstract/modular.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/post-quantum/utils.js:
  (*! noble-post-quantum - MIT License (c) 2024 Paul Miller (paulmillr.com) *)

@noble/post-quantum/_crystals.js:
  (*! noble-post-quantum - MIT License (c) 2024 Paul Miller (paulmillr.com) *)

@noble/post-quantum/ml-kem.js:
  (*! noble-post-quantum - MIT License (c) 2024 Paul Miller (paulmillr.com) *)

@noble/post-quantum/ml-dsa.js:
  (*! noble-post-quantum - MIT License (c) 2024 Paul Miller (paulmillr.com) *)

@noble/curves/abstract/curve.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/abstract/edwards.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/abstract/montgomery.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/ed25519.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/post-quantum/hybrid.js:
  (*! noble-post-quantum - MIT License (c) 2024 Paul Miller (paulmillr.com) *)
*/
