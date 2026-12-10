// Check this plugin against the checkout's real public source exports, without hiding diagnostics in this plugin.
const path = require('node:path');
const ts = require('typescript');
const plugin = path.resolve(__dirname, '..');
const root = path.resolve(plugin, '../../..');
const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const files = ts.sys
  .readDirectory(path.join(plugin, 'src'), ['.ts', '.tsx'])
  .concat(path.join(__dirname, 'browser-fixture.tsx'));
const program = ts.createProgram(files, { ...parsed.options, noEmit: true, declaration: false });
const normalize = (file) => path.resolve(file).toLowerCase();
const local = new Set(files.map(normalize));
const diagnostics = program.getOptionsDiagnostics().concat(
  ...program
    .getSourceFiles()
    .filter((file) => local.has(normalize(file.fileName)))
    .map((file) => [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]),
);
console.log(
  ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => root,
    getCanonicalFileName: (file) => file,
    getNewLine: () => '\n',
  }),
);
console.log(
  `Checked ${files.length} plugin source files; ${diagnostics.length} diagnostics (upstream files excluded).`,
);
process.exitCode = diagnostics.length ? 1 : 0;
