# plugin-file-search

Version 2.3.0 searches the existing PageIndex tree with the configured retrieve model (falling back to the index model or PageIndex default). The model ranks headings and summaries of accessible files and chooses branches to explore. Results contain source snippets and relevance scores (1-100). The existing index is sufficient. Each request considers the latest 200 indexed files in scope before ACL filtering and allows up to 96 ranking calls. A model failure or exhausted budget fails the search.

Version 2.2.0 routes indexing through the **File Search** workflow (`file-search-index`) and its **Index file** instruction. `fileSearchIndexRuns` stores request snapshots and recovery state; `fileSearchJobs.workflowRunId` and `executionId` link existing job APIs to native history.

The PageIndex Python command must name an executable (for example `python3`, `python`, or an absolute path to `python.exe`), with no shell syntax or flags. Cancellation terminates that executable directly. The configured parser, model service and PageIndex workspace must be available to every workflow worker.

## Native workflow execution

Requires `@nocobase/plugin-workflow` 2.2.52 or later in the 2.x fork. At least one application worker must serve `workflow:process`. The plugin provisions one asynchronous collection workflow on startup; it does not re-enable a workflow disabled by an administrator or overwrite an existing version's nodes.

Requests and their input snapshots are committed in the same database transaction. NocoBase owns the trigger, execution history, jobs, timeout and continuation. The plugin's 30-second reconciliation checks recover lost admission/resume messages and abandoned pending instructions; it does not subscribe to a separate business queue. SQL leases prevent two workers from committing the same job, and a new run identity fences late results after retry/cancellation. Each worker executes at most two plugin instructions concurrently.

By default, executions time out after 30 minutes. Cancellation from the workflow execution screen is mirrored to the plugin record by reconciliation; active work observes it on the next heartbeat (up to 20 seconds). Retry through the plugin creates a new run and execution while retaining the previous history. Use the plugin's retry action for a new attempt; rerunning a terminal execution directly from the workflow screen does not create a new plugin request.

Keep the managed business nodes in their original order and keep the collection trigger and workflow key. Administrative nodes may be inserted before or after the indexing node. Removing/skipping a required node or changing the trigger prevents the plugin pipeline from completing correctly. These nodes require the request context created by the plugin and are not general-purpose nodes for unrelated workflows.

### Upgrade

Drain or stop the old plugin workers before upgrading every app/worker instance; do not run the former private queue processor alongside this version. Run the normal NocoBase upgrade to synchronize the new run collection and fields, then restart workers with the workflow plugin enabled. Previously queued/running records without a native run are adopted on startup. Completed legacy records are left intact. Keep existing PageIndex workspaces and visualization records.

A worker crash after an external call but before its result is committed can repeat that call during recovery. Database result writes are fenced, but PageIndex/LLM calls are at-least-once and may incur repeated provider usage. Rollback requires stopping new workers and resolving active native runs before reintroducing the old queue consumer.
