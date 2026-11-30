// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import zlib from 'node:zlib';

export interface TarEntrySource {
  archivePath: string;
  fullPath: string;
}

function writeOctal(buf: Buffer, value: number, offset: number, length: number): void {
  const oct = Math.max(0, Math.floor(value))
    .toString(8)
    .padStart(length - 1, '0');
  buf.write(oct.slice(-(length - 1)), offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function splitTarPath(rawPath: string): { name: string; prefix: string } {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (Buffer.byteLength(normalized, 'utf8') <= 100) {
    return { name: normalized, prefix: '' };
  }
  const idx = normalized.lastIndexOf('/');
  if (idx > 0) {
    const prefix = normalized.slice(0, idx);
    const name = normalized.slice(idx + 1);
    if (Buffer.byteLength(name, 'utf8') <= 100 && Buffer.byteLength(prefix, 'utf8') <= 155) {
      return { name, prefix };
    }
  }
  return { name: normalized.slice(-100), prefix: '' };
}

export function buildTarHeader(archivePath: string, size: number, mtime: Date): Buffer {
  const header = Buffer.alloc(512, 0);
  const { name, prefix } = splitTarPath(archivePath);

  header.write(name, 0, Math.min(100, Buffer.byteLength(name, 'utf8')), 'utf8');
  writeOctal(header, 0o644, 100, 8);
  writeOctal(header, 0, 108, 8);
  writeOctal(header, 0, 116, 8);
  writeOctal(header, size, 124, 12);
  writeOctal(header, Math.floor(mtime.getTime() / 1000), 136, 12);

  // Fill checksum field (148..155) with spaces before calculating sum
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) {
    header.write(prefix, 345, Math.min(155, Buffer.byteLength(prefix, 'utf8')), 'utf8');
  }

  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += header[i];
  }
  const checksumOctal = sum.toString(8).padStart(6, '0');
  header.write(checksumOctal, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;

  return header;
}

async function pumpEntriesToTar(
  entries: TarEntrySource[],
  tarStream: PassThrough,
  signal: { aborted: boolean },
): Promise<void> {
  for (const entry of entries) {
    if (signal.aborted) return;
    let stat: fs.Stats;
    try {
      stat = await fsp.stat(entry.fullPath);
      if (!stat.isFile()) continue;
    } catch {
      continue;
    }

    const expectedSize = stat.size;
    const header = buildTarHeader(entry.archivePath, expectedSize, stat.mtime);
    if (!tarStream.write(header)) {
      await new Promise<void>((resolve) => tarStream.once('drain', resolve));
    }

    let bytesWritten = 0;
    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(entry.fullPath, { end: expectedSize > 0 ? expectedSize - 1 : 0 });
      if (expectedSize === 0) {
        rs.destroy();
        resolve();
        return;
      }

      rs.on('data', (chunk: Buffer | string) => {
        if (signal.aborted) {
          rs.destroy();
          resolve();
          return;
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = expectedSize - bytesWritten;
        if (remaining <= 0) return;
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        bytesWritten += slice.length;
        if (!tarStream.write(slice)) {
          rs.pause();
          tarStream.once('drain', () => rs.resume());
        }
      });

      rs.on('end', () => resolve());
      rs.on('error', (err) => reject(err));
    });

    // If a live log file shrank concurrently while reading, zero-pad to match header size so tar stays valid
    if (bytesWritten < expectedSize) {
      tarStream.write(Buffer.alloc(expectedSize - bytesWritten, 0));
    }

    const remainder = expectedSize % 512;
    if (remainder > 0) {
      tarStream.write(Buffer.alloc(512 - remainder, 0));
    }
  }

  // Two 512-byte zero blocks mark end-of-archive in USTAR
  tarStream.write(Buffer.alloc(1024, 0));
  tarStream.end();
}

export function createTarGzStream(entries: TarEntrySource[]): Readable {
  const tarInput = new PassThrough();
  const gzip = zlib.createGzip();
  const output = new PassThrough();
  const state = { aborted: false };

  tarInput.on('error', (err) => gzip.destroy(err));
  gzip.on('error', (err) => output.destroy(err));
  output.on('close', () => {
    state.aborted = true;
    if (!tarInput.destroyed) tarInput.destroy();
    if (!gzip.destroyed) gzip.destroy();
  });

  tarInput.pipe(gzip).pipe(output);

  pumpEntriesToTar(entries, tarInput, state).catch((err: unknown) => {
    const error = err instanceof Error ? err : new Error(String(err));
    output.destroy(error);
  });

  return output;
}
