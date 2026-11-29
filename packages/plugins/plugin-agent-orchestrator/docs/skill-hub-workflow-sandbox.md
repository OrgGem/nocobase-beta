# Skill Hub workflow sandbox (1.3.0)

Skill Hub execution now requires `plugin-ai-sandbox >= 0.2.0`, Workflow, and Workflow Manual. Existing definitions, tool names, input schemas, access checks, execution approvals, execution history, MCP calls, progress events and download URLs remain in place. The agent loop itself is unchanged.

```mermaid
flowchart LR
  A[Existing skill tool / MCP / Test UI] --> B[skillExecutions request]
  B --> C[Native collection workflow]
  C --> D[Skill Hub sandbox node]
  D --> E[AI Sandbox HTTP runner]
  E --> F[Disposable Python / Node.js container]
  F --> G[Existing result and artifact API]
  F --> H[Generated installation manifest]
  H --> I[Separate installation workflow]
  I --> J[Validate package and optional smoke test]
  J --> K[Native Manual task in Task Center]
  K --> L[Publish exact approved package]
```

## Execution compatibility

The managed workflow key is `skill-hub-execution`; its collection trigger watches creation of `skillExecutions` with that `workflowKey`. The instruction is `skill-hub-sandbox`. Native workflow executions/jobs own scheduling and cancellation. `workflowId`, `workflowExecutionId` and `workflowJobId` link legacy execution history to the native records.

Inline, local, plugin-provided, registry and existing attachment-backed packages use the same execution entry point. Template expressions `{{key}}`, `{{key_b64}}`, `{{inputFile}}`, `{{skillDir}}` and `{{outputDir}}` are retained. Paths are guest paths under `/tmp/job`; package code, scripts, resources and JSON input are copied into the container. Host directories and application credentials are not mounted or passed through. New templates should read `SKILL_INPUT_FILE` as JSON instead of inserting user strings into source.

The runner image contains all previous default Python and Node package whitelist entries, plus ExcelJS/pdfmake. Dependencies are pinned at image build time. Runtime package installation, outbound network access and arbitrary host paths are intentionally unavailable. A custom image must include additional administrator-approved dependencies used by existing skills. The `initEnv` API now explains the runner configuration requirement instead of installing packages on the NocoBase host.

The compatibility protocol allows up to 2,000 files / 50 MiB for packages and outputs, up to 600 seconds, and 16 KB per output stream. Nested artifacts are supported. Symlinks, traversal, duplicate/case-colliding names, Windows device names and alternate data stream paths are rejected. Existing limits from the harness still cap skill limits.

The reconciler repairs missed collection dispatch and resumes persisted job completions. It does not rerun code when a worker died with an unknown execution outcome. Such requests fail with an instruction to start a new execution. Workflows created by administrators under the managed keys are not overwritten on restart.

## Separate installation approval

Existing generators may continue writing `skill-hub-install.json` with `autoInstall: true`. This flag now means **request installation**, never immediate publication. `autoInstall: false` remains inert.

The managed workflow `skill-hub-install-approval` runs these nodes:

1. `skill-hub-install-prepare`: verify manifest/package hashes, optionally run `testInput` in the external sandbox, resolve current root/admin assignees.
2. Native `manual` node (`skill_install_approval`): administrators review the exact manifest, file hashes and downloadable package in Task Center. Approve/reject uses native manual task records and the displayed fingerprint.
3. `skill-hub-install-publish`: verify the assigned administrator's resolved approval, package/manifest fingerprint and the original definition digest; install under an immutable package key in a transaction.

Publishing preserves the existing `toolName`. A rejected request, modified package or concurrently edited definition never overwrites the skill. A manual-node bypass does not satisfy publication authorization. Installation requests are internal records; they cannot be changed through the collection API. Existing per-execution tool approval is independent from this installation approval.

## Deployment

Build the custom plugin dependency as an external plugin using the build tool's supported prefix setting (PowerShell, repository root):

```powershell
yarn nocobase build plugin-ai-sandbox --no-dts
$env:PLUGIN_PACKAGE_PREFIX = '@nocobase/plugin-,@nocobase/preset-,plugin-ai-sandbox'
yarn nocobase build plugin-agent-orchestrator --no-dts
```

Use the same prefix setting in the build environment/CI. This keeps AI Sandbox as a separately installed peer instead of bundling its NocoBase server dependencies into Orchestrator. Workspace package links must exist, as with other plugin peers.

1. Build the bundled runner image `nocobase-ai-sandbox-runtime:0.2.0` and run the authenticated runner on a separate host or service with Docker access. See the AI Sandbox README and compose example. Only the runner has access to its container engine.
2. Install AI Sandbox 0.2.0 and Orchestrator 1.3.0, enable Workflow/Workflow Manual, and configure `AI_SANDBOX_RUNNER_URL` and `AI_SANDBOX_RUNNER_TOKEN` on the NocoBase application/worker processes. Run the normal upgrade to sync the added fields and `skillInstallRequests` collection.
3. Retain persistent Skill Hub storage. Multiple NocoBase workers require a shared Skill Hub storage volume for local/approved package snapshots and downloadable output, as these files are not stored in workflow JSON. The isolated runner itself needs no NocoBase volume.
4. Verify the two enabled collection workflows, execute an existing skill, generate a proposal, then approve/reject it from Task Center on each deployed client runtime.

Drain old Skill Hub workers before upgrading. Old pending/running rows created before workflow linkage are retained for history and are not silently replayed; retry those calls after deployment. The old `SKILL_HUB_SANDBOX` host-worker switch no longer selects a Skill Hub execution backend.

Local verification includes native workflow/API tests, snapshot/overwrite/cancellation tests, v1/v2 client contracts, existing tool/access/policy tests, and real disposable Docker execution of both language runtimes. Live NocoBase installation is a separate deployment step.
