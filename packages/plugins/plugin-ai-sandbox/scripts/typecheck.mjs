import ts from 'typescript';
import { fileURLToPath } from 'node:url';

// Check this plugin against the actual workspace source contracts, without auditing unrelated upstream implementations.
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const plugin = fileURLToPath(new URL('../', import.meta.url));
const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
const read = ts.readConfigFile(configPath, ts.sys.readFile);
const config = ts.parseJsonConfigFileContent(read.config, ts.sys, root, { noEmit: true, declaration: false });
const files = ts.sys.readDirectory(plugin + 'src', ['.ts', '.tsx'], undefined, ['**/*']);
const program = ts.createProgram(files, config.options);
const diagnostics = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
for (const file of files) {
  const source = program.getSourceFile(file);
  diagnostics.push(...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source));
}
if (diagnostics.length) {
  console.error(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (name) => name,
      getNewLine: () => '\n',
    }),
  );
  process.exitCode = 1;
} else
  console.log(`Scoped TypeScript check passed: ${files.length} plugin source/test files against workspace contracts.`);
