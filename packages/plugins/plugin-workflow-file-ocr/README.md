# File OCR Workflows

Requires NocoBase 2.2.40+ (2.x), Workflow, File Manager and Authenticated File Previewer 1.5.0+. Both client runtimes register the File OCR node. After startup, the plugin provisions one native asynchronous collection-triggered workflow. Open Workflow management to inspect its executions. Disabling the workflow disables new OCR requests; existing workflow graphs are never overwritten.

## Deployment and cutover

Build the OCR-capable Debian image using `docker build -f Dockerfile.ocr -t nocobase-ocr:2.2.49 .`. Use this image on every node serving `workflow:process`. It includes Tesseract, English/Vietnamese trained data and Poppler. Plugin tarballs cannot install these OS dependencies. Configure a shared distributed lock adapter for multiple worker nodes.

Stop all old OCR workers and wait for their child processes to exit BEFORE enabling this integration. Upgrade preview to 1.5.0 on every node, install this plugin, and run NocoBase upgrade for the new request collection. Do not run old and new preview versions concurrently during cutover. Legacy successful results are preserved. A root operator can POST `workflowFileOcr:recoverLegacy` after cutover to admit up to 100 pending legacy results per call. Already admitted requests are deduplicated. Failed legacy results are retried through the normal OCR button.

## Execution contract

The authorized preview endpoint creates a request while locking the attachment. Each request pins a workflow revision and attachment metadata; only one execution may claim it. Duplicate triggers cannot launch another OCR process. The node persists a pending native job before starting background OCR, then persists completion before resuming the workflow. Shutdown first cancels and drains active tasks and their completion writes. Durable request ownership is saved before spawning subprocesses. Job results contain request IDs, not extracted document contents. Existing attachment ACL protects result reads through the preview API; the request collection has no ordinary-user grants.

One OCR process per application is admitted through the shared lock manager. A 15-minute deadline covers capacity waiting, storage resolution, streaming and OCR. Input is capped at 200 MiB. FILE_PREVIEW_OCR_CMD_TIMEOUT_MS and FILE_PREVIEW_OCR_MAX_PAGES retain their existing meanings (defaults: 120 seconds per command, 50 pages). The renderer reads one extra page to detect oversized PDFs and fails them rather than returning partial success. Blank pages are valid.

The reconciler recovers missed create events, resumes persisted terminal jobs without repeating OCR, and maps terminal executions to failed requests. It never automatically repeats a claimed OCR run. A crashed worker's running execution must reach its native workflow timeout before retry; missing/deleted executions require operator investigation. Source metadata changes invalidate completion; changes made directly in object storage without changing attachment metadata cannot be detected.

States exposed to existing preview clients remain pending-ocr, waiting-verify and failed. Retries create new requests; older executions cannot overwrite the new result. Native execution logs and workflow administration should remain restricted to trusted administrators.

## Validation boundary

Unit/integration tests mock external OCR commands. Real OCR, multi-node restart and the browser flow must be verified in the deployment image. Do not treat a successful build as an end-to-end OCR test.
