// Verify the embedded MicroPython WebAssembly and Cap'n Web runtime files bundled directly inside runtime/.
// Zero network, CDN, or external registry downloads are performed.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const EMBEDDED_RUNTIMES = {
  'micropython.mjs': {
    package: '@micropython/micropython-webassembly-pyscript',
    version: '1.29.0-6',
    sha256: '26cc7a99064a16518ab9a695e848efb248bfce504aee56ae73b2af35f3dcbf8b',
  },
  'micropython.wasm': {
    package: '@micropython/micropython-webassembly-pyscript',
    version: '1.29.0-6',
    sha256: 'd5913c9327072e71d3e7a2e9384ea326f7d784bcc2f50a01b602c52bd2bdcafd',
    wasmMagic: true,
  },
  'capnweb.mjs': {
    package: 'capnweb',
    version: '0.13.1',
    sha256: 'bcde163637a5eb059c4d6cbdc43d26fa875ef3ad6dae7156d9afa33e09b715f4',
  },
};

const directory = new URL('../runtime/', import.meta.url);
const hashes = {};

for (const [filename, meta] of Object.entries(EMBEDDED_RUNTIMES)) {
  const content = await readFile(new URL(filename, directory));
  if (meta.wasmMagic) {
    if (
      content.length < 8 ||
      content[0] !== 0x00 ||
      content[1] !== 0x61 ||
      content[2] !== 0x73 ||
      content[3] !== 0x6d
    ) {
      throw new Error(`Invalid WebAssembly binary header in ${filename}`);
    }
  }
  const actual = createHash('sha256').update(content).digest('hex');
  if (meta.sha256 && actual !== meta.sha256) {
    throw new Error(`Embedded runtime checksum mismatch for ${filename}: expected ${meta.sha256}, got ${actual}`);
  }
  hashes[filename] = actual;
}

await writeFile(
  new URL('manifest.json', directory),
  JSON.stringify(
    {
      bundled: true,
      cdn: false,
      runtimes: {
        micropython: { version: '1.29.0-6', files: ['micropython.mjs', 'micropython.wasm'] },
        capnweb: { version: '0.13.1', files: ['capnweb.mjs'] },
      },
      hashes,
    },
    null,
    2,
  ) + '\n',
);

console.log(`Verified embedded offline runtimes in ${fileURLToPath(directory)}:`, Object.keys(hashes).join(', '));
