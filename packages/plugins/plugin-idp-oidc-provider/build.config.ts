import { defineConfig } from '@nocobase/build';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

// oidc-provider is ESM and must remain a real package at runtime, including its exact transitive dependencies.
async function copyPackage(name: string, from: string, destination: string, ancestors = new Set<string>()) {
  const requireFrom = createRequire(path.join(from, 'package.json'));
  const manifest = requireFrom.resolve(`${name}/package.json`);
  const source = path.dirname(manifest);
  if (ancestors.has(source)) return;
  const target = path.join(destination, 'node_modules', name);
  await fs.cp(source, target, {
    recursive: true,
    filter: (file) =>
      !file
        .slice(source.length + 1)
        .split(path.sep)
        .includes('node_modules'),
  });
  const pkg = JSON.parse(await fs.readFile(manifest, 'utf8')) as { dependencies?: Record<string, string> };
  for (const dependency of Object.keys(pkg.dependencies || {})) {
    await copyPackage(dependency, source, target, new Set([...ancestors, source]));
  }
}

export default defineConfig({
  afterBuild: async () => {
    for (const name of ['oidc-provider', 'jose']) await copyPackage(name, __dirname, path.join(__dirname, 'dist'));
  },
});
