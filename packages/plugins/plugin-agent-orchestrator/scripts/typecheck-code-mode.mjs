import ts from 'typescript';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
const read = ts.readConfigFile(configPath, ts.sys.readFile);
const config = ts.parseJsonConfigFileContent(read.config, ts.sys, root, {
  noEmit: true,
  declaration: false,
  types: ['vitest/globals', 'node'],
});
config.options.paths['plugin-ai-sandbox/server'] = ['packages/plugins/plugin-ai-sandbox/src/server/index.ts'];
config.options.paths['@nocobase/plugin-ai/server'] = ['packages/plugins/@nocobase/plugin-ai/src/server/index.ts'];
const files = [
  'plugin-agent-orchestrator/src/server/services/CodeModeHeartbeat.ts',
  'plugin-agent-orchestrator/src/server/__tests__/code-mode-heartbeat.test.ts',
  'plugin-agent-orchestrator/src/server/services/CodeModeErrors.ts',
  'plugin-agent-orchestrator/src/server/__tests__/code-mode-readers.test.ts',
  'plugin-agent-orchestrator/src/server/services/CodeModeReaders.ts',
  'plugin-agent-orchestrator/src/server/services/CodeModeService.ts',
  'plugin-agent-orchestrator/src/server/services/HierarchicalAgentRuntime.ts',
  'plugin-agent-orchestrator/src/server/services/RoutingBindingValidation.ts',
  'plugin-agent-orchestrator/src/server/resources/agent-code-mode.ts',
  'plugin-agent-orchestrator/src/client-v2/code-mode/CodeModeConsent.tsx',
  'plugin-agent-orchestrator/src/client-v2/code-mode/__tests__/consent.test.tsx',
  'plugin-agent-orchestrator/src/client-v2/auto-approval/AutoApprovalProvider.tsx',
  'plugin-agent-orchestrator/src/client-v2/components/AgentBindingsTab.tsx',
  'plugin-agent-orchestrator/src/server/__tests__/hierarchical-routing.integration.test.ts',
  'plugin-ai-sandbox/src/server/code-runner.ts',
  'plugin-ai-sandbox/src/server/plugin.ts',
  'plugin-ai-sandbox/src/server/__tests__/code-runner.test.ts',
].map((file) => root + 'packages/plugins/' + file);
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
} else console.log(`Code Mode TypeScript check passed: ${files.length} files.`);
