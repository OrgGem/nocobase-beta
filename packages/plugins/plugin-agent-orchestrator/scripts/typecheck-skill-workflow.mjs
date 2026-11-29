import ts from 'typescript';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const plugin = fileURLToPath(new URL('../', import.meta.url));
const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
const read = ts.readConfigFile(configPath, ts.sys.readFile);
const config = ts.parseJsonConfigFileContent(read.config, ts.sys, root, {
  noEmit: true,
  declaration: false,
  types: ['vitest/globals', 'node'],
});
config.options.paths['plugin-ai-sandbox'] = ['packages/plugins/plugin-ai-sandbox/src/server/index.ts'];
const files = [
  'src/server/skill-hub/plugin.ts',
  'src/server/skill-hub/tasks/SkillExecutionTask.ts',
  ...ts.sys.readDirectory(plugin + 'src/server/skill-hub/services', ['.ts']).map((file) => file.slice(plugin.length)),
  'src/client-v2/skill-hub/InstallApproval.tsx',
  'src/client/skill-hub/InstallApproval.tsx',
  'src/client-v2/LoopApproval.tsx',
  'src/client/LoopApproval.tsx',
  'src/client-v2/components/ApprovalsTab.tsx',
  'src/client-v2/plugin.tsx',
  'src/client/plugin.tsx',
  'src/server/collections/agent-loop-human-gates.ts',
  'src/server/services/LoopWorkflowService.ts',
  'src/server/resources/loop-gate-tasks.ts',
  'src/server/resources/agent-loop.ts',
  'src/server/resources/agent-loop-events-stream.ts',
  'src/server/services/LoopRunRepository.ts',
  'src/server/services/LoopRunStateMachine.ts',
  'src/server/services/LoopPatternSchema.ts',
  'src/server/utils/workflow-task-stats.ts',
  'src/server/utils/ensure-indexes.ts',
  'src/server/plugin.ts',
  'src/server/__tests__/skill-workflow.integration.test.ts',
  'src/server/__tests__/loop-workflow.integration.test.ts',
  'src/server/__tests__/workflow-sandbox-files.test.ts',
  'src/client/__tests__/skill-install-approval.test.tsx',
  'src/client/__tests__/loop-approval-task.test.tsx',
  'src/server/services/FileManager.ts',
]
  .map((file) => plugin + file)
  .filter(ts.sys.fileExists);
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
} else console.log(`Skill workflow TypeScript check passed: ${files.length} files.`);
