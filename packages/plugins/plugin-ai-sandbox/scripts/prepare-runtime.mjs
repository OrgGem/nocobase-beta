// Fetch only the pinned upstream WASM distribution; verify the entire npm archive before extracting known files.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const version = '1.29.0-6';
const url = `https://registry.npmjs.org/@micropython/micropython-webassembly-pyscript/-/micropython-webassembly-pyscript-${version}.tgz`;
const integrity = 'kLwGPJFsLY/2aUPmzZxpvauFSmKc0SlJWVvvEttULR0poVQ6W9HV//1fUJyxrGWAxCVDw9aYqJ0LAog0ZLjYVA==';
const response = await fetch(url);
if (!response.ok) throw new Error(`Runtime download failed: ${response.status}`);
const archive = Buffer.from(await response.arrayBuffer());
if (createHash('sha512').update(archive).digest('base64') !== integrity) throw new Error('Runtime checksum mismatch');
const tar = gunzipSync(archive);
const directory = new URL('../runtime/', import.meta.url);
await mkdir(directory, { recursive: true });
const hashes = {};
for (let offset = 0; offset + 512 <= tar.length; ) {
  const name = tar
    .subarray(offset, offset + 100)
    .toString()
    .replace(/\0.*$/s, '');
  const size = parseInt(
    tar
      .subarray(offset + 124, offset + 136)
      .toString()
      .replace(/\0.*$/s, '')
      .trim() || '0',
    8,
  );
  if (!Number.isFinite(size) || size < 0 || offset + 512 + size > tar.length)
    throw new Error('Invalid runtime archive');
  const file = name.replace(/^package\//, '');
  if (['micropython.mjs', 'micropython.wasm', 'LICENSE'].includes(file)) {
    const content = tar.subarray(offset + 512, offset + 512 + size);
    await writeFile(new URL(file, directory), content);
    hashes[file] = createHash('sha256').update(content).digest('hex');
  }
  offset += 512 + Math.ceil(size / 512) * 512;
}
if (!hashes['micropython.mjs'] || !hashes['micropython.wasm']) throw new Error('Runtime files missing');
await writeFile(
  new URL('manifest.json', directory),
  JSON.stringify({ version, url, integrity, hashes }, null, 2) + '\n',
);
console.log(`Verified MicroPython ${version}: ${fileURLToPath(directory)}`);
