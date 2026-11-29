# nocobase-portal deployment validation — 2026-11-28

Installed `plugin-file-preview-auth@1.5.0` and `plugin-workflow-file-ocr@1.0.1` in the shared plugin storage of `nocobase-portal`. Both application containers use `nocobase-ocr:2.2.49`, built from `Dockerfile.ocr`. Both contain Tesseract with `eng`/`vie` and Poppler `pdftoppm` 22.12.0.

The stack is configured in `C:/Users/Gem/nocobase-portal/compose.ha.yml`. Backups of the original compose and nginx configurations and previous preview package are in `C:/Users/Gem/nocobase-portal/backup-ocr-20261128/`. No volumes were deleted. Nodes were restarted individually; app2 required a restart after plugin enable because it had not loaded the newly enabled resources.

## Live HTTP and workflow checks

Tests used the existing OIDC browser session and synthetic fixtures. Temporary same-origin test pages routed requests explicitly to each node; nginx upstream addresses verified the target (app1 `172.18.0.4:13000`, app2 `172.18.0.6:13000`). The test pages did not export or persist credentials. Authentication settings were not changed.

| API node | Fixture | Attachment | Execution | Worker node | Result |
| --- | --- | --- | --- | --- | --- |
| app1 | PNG | 2 | 400259412918272 | app1 | completed / execution 1 / job 1 |
| app2 | PNG | 3 | 400259457089536 | app1 | completed / execution 1 / job 1 |
| app1 | PDF | 4 | 400259639410688 | app2 | completed / execution 1 / job 1 |
| app2 | PDF | 5 | 400259666739200 | app1 | completed / execution 1 / job 1 |

Each test submitted two concurrent `filePreviewAuth:runOcr` calls. Both returned HTTP 200 and the same pending result. The database contains exactly one request per attachment. All four results reached `waiting-verify`; PDF output includes `Invoice TEST 20261128 Total 12345`. Worker distribution confirms actual OCR executed on both nodes, independently of the API node.

The native workflow Execution history drawer also displayed all four execution IDs with status `Resolved` after restoring normal load balancing.

Both nodes returned HTTP 400 for a missing attachment ID, HTTP 404 for a nonexistent attachment, and HTTP 401 for unauthenticated OCR/status/recovery requests. No legacy OCR results existed before deployment, so there was no pending legacy backlog to recover. Positive requests used the admin session; non-admin attachment ownership combinations remain covered by automated tests rather than this deployment test.

## Browser checks

The native v2 workflow list and canvas render the File OCR instruction. A disabled copy named `OCR deployment UI validation 20261128` (workflow `400259811377152`) was created to test configuration without editing the executed production workflow. Its native node form was saved through app1 and app2; nginx recorded HTTP 200 from each node for `flow_nodes:update`, and reload preserved the configuration.

Live testing found the v2 instruction lacked `FieldsetLoader`, causing a misleading not-migrated placeholder. Version 1.0.1 adds the native informational form and en-US/zh-CN messages. A version bump was necessary to invalidate the cached 1.0.0 client bundle.

The preview test uses the installed plugin's public `openDocumentPreview` API within the real portal client, with a synthetic PDF record. It checks the actual authenticated preview modal, not a replacement viewer. On both nodes the modal reached `Finished loading PDF` and displayed `Invoice TEST 20261128 Total 12345`; nginx recorded HTTP 200 for `filePreviewAuth:streamDocument` from each node. Both client and client-v2 bundle URLs for both plugins return HTTP 200 on both nodes.

The deployment retains four clearly named synthetic attachments and the disabled UI validation workflow as evidence. The active workflow is `400258488139776` (`file-ocr`); the validation copy has a different key and remains disabled.

The three temporary validation HTML pages were removed from the served storage directory. The original nginx configuration was restored byte-for-byte (matching SHA-256), removing the temporary node-selection header and restoring load balancing. Final direct readiness checks returned HTTP 200 on both nodes and both Docker health states were healthy.

## Verification scope

The implementation passed 33 preview server tests and six native workflow integration tests before deployment. After the v2 fieldset fix, ESLint, build/pack, artifact inspection, and the six workflow integration tests passed again. The archive includes source declaration targets; artifact-inspector warnings about absent generated dist declarations are expected with `--no-dts`.

No OCR runtime failures occurred in these successful fixture runs. Logs also contain unrelated AgentOrchestrator sweep/poll and Build Guide reconciliation errors; those are outside this change. Browser inspection observed an unrelated missing favicon and existing duplicate-registration warnings. A stale Portainer chunk error on the previously open page cleared when navigating to the workflow page; that plugin was not modified.

These tests do not prove arbitrary OCR accuracy, sustained-load capacity, forced process-crash recovery, or full legacy-v1 UI parity. Cancellation, stream limits, missed-resume reconciliation, and lifecycle draining are covered by integration tests.
