import ts from 'typescript';
import { fileURLToPath } from 'node:url';

// Validate this plugin against workspace source contracts. Upstream implementations are outside this check's scope.
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const plugin = fileURLToPath(new URL('../', import.meta.url));
const read = ts.readConfigFile(plugin + 'tsconfig.json', ts.sys.readFile);
if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
const config = ts.parseJsonConfigFileContent(read.config, ts.sys, plugin, { noEmit: true, declaration: false });
const files = ts.sys.readDirectory(plugin + 'src', ['.ts', '.tsx'], undefined, ['**/*']);
const program = ts.createProgram(files, config.options);
const diagnostics = [...config.errors, ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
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
} else {
  console.log(`Scoped TypeScript check passed: ${files.length} plugin source/test files against workspace contracts.`);
}
