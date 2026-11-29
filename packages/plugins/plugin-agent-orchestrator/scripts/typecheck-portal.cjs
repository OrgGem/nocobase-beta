// Strict source check for the four portal plugins; upstream implementation diagnostics are outside this scope.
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
const scopes = [
  'plugin-skill-registry',
  'plugin-build-guide-block',
  'plugin-workflow-build-guide',
  'plugin-agent-orchestrator',
].map((n) => path.resolve(root, 'packages/plugins', n).replaceAll('\\', '/') + '/');
const files = scopes.flatMap((p) =>
  ts.sys.readDirectory(p, ['.ts', '.tsx'], ['**/node_modules/**', '**/dist/**', '**/__tests__/**'], ['src/**/*']),
);
const options = { ...config.options, strict: true, noEmit: true, allowJs: false, target: ts.ScriptTarget.ES2022 };
for (const [name, targets] of Object.entries(options.paths)) {
  if (name.endsWith('/client') && targets[0].endsWith('/src/client')) {
    const server = targets[0].replace(/\/client$/, '/server');
    if (fs.existsSync(path.join(root, server))) options.paths[name.replace(/\/client$/, '/server')] = [server];
  }
}
console.log('TypeScript', ts.version, 'root files', files.length);
const program = ts.createProgram(files, options);
const diags = [...config.errors, ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
for (const file of program.getSourceFiles()) {
  if (
    scopes.some((s) => file.fileName.replaceAll('\\', '/').startsWith(s)) &&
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
