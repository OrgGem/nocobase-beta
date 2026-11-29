// Strict check for the new workflow adapter and new domain code; legacy/upstream diagnostics are outside this scope.
const path = require('path');
const fs = require('fs');
const candidates = [
  process.argv[2],
  ...(process.env.PATH || '').split(path.delimiter).map((entry) => path.resolve(entry, '..', 'typescript')),
].filter(Boolean);
const compiler = candidates.find((entry) => {
  try {
    return require(path.join(entry, 'package.json')).version === '5.6.3';
  } catch {
    return false;
  }
});
if (!compiler) throw new Error('Run through npm exec --package=typescript@5.6.3 or pass its module directory.');
const ts = require(compiler);
const root = path.resolve(__dirname, '../../../..');
const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
const raw = ts.readConfigFile(configPath, ts.sys.readFile);
const config = ts.parseJsonConfigFileContent(raw.config, ts.sys, root);
const scopes = ['plugin-workflow-knowledge-base'].map(
  (n) => path.resolve(root, 'packages/plugins', n).replaceAll('\\', '/') + '/',
);
const domain = path.resolve(root, 'packages/plugins/plugin-knowledge-base/src/server').replaceAll('\\', '/');
const changed = [
  '/services/vectorization-lock.ts',
  '/services/vectorization-workflow.ts',
  '/pipeline/vectorization.ts',
  '/queue/document-vectorization.ts',
  '/collections/ai-knowledge-base-vectorization-runs.ts',
  '/collections/ai-knowledge-base-vectorization-requests.ts',
].map((p) => domain + p);
const files = [
  ...scopes.flatMap((p) => ts.sys.readDirectory(p, ['.ts', '.tsx'], ['**/dist/**', '**/__tests__/**'], ['src/**/*'])),
  ...changed,
  path.resolve(root, 'packages/plugins/plugin-knowledge-base/src/client/components/VectorizationProgress.tsx'),
];
const options = { ...config.options, strict: true, noEmit: true, allowJs: false, target: ts.ScriptTarget.ES2022 };
for (const [name, targets] of Object.entries(options.paths)) {
  if (name.endsWith('/client') && targets[0].endsWith('/src/client')) {
    const server = targets[0].replace(/\/client$/, '/server');
    if (fs.existsSync(path.join(root, server))) options.paths[name.replace(/\/client$/, '/server')] = [server];
  }
}
options.paths['plugin-knowledge-base'] = ['packages/plugins/plugin-knowledge-base/src/server'];
console.log('TypeScript', ts.version, 'root files', files.length);
changed.push(
  path
    .resolve(root, 'packages/plugins/plugin-knowledge-base/src/client/components/VectorizationProgress.tsx')
    .replaceAll('\\', '/'),
);
const program = ts.createProgram(files, options);
const diags = [...config.errors, ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
for (const file of program.getSourceFiles()) {
  if (
    (scopes.some((s) => file.fileName.replaceAll('\\', '/').startsWith(s)) ||
      changed.includes(file.fileName.replaceAll('\\', '/'))) &&
    !file.isDeclarationFile &&
    !file.fileName.includes('/__tests__/')
  ) {
    diags.push(...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file));
  }
}
const host = { getCanonicalFileName: (f) => f, getCurrentDirectory: () => root, getNewLine: () => '\n' };
console.log(ts.formatDiagnostics(diags, host));
console.log('DIAGNOSTIC COUNT', diags.length);
process.exitCode = diags.length ? 1 : 0;
