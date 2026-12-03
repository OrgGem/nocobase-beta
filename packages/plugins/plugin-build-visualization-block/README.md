# plugin-build-visualization-block

Version 0.2.0 routes build/retry and AI-tool requests through the **Build Visualization Block** workflow (`build-visualization`): **Analyze requirement -> Validate specification -> Generate block**. Each stage persists its result in a native workflow job. `aiVisualizationBuildRuns` links the request snapshot to the existing `aiVisualizationBuilds.buildRunId` and the execution history. The existing polling/result API and AI fallback behavior remain available.

The former visualization Redis/eventQueue consumer is removed. The workflow workers need access to the selected data sources and configured AI service. Both v1 and v2 clients register the three instructions in the workflow editor.

## Native workflow execution

Requires `@nocobase/plugin-workflow` 2.2.52 or later in the 2.x fork. At least one application worker must serve `workflow:process`. The plugin provisions one asynchronous collection workflow on startup; it does not re-enable a workflow disabled by an administrator or overwrite an existing version's nodes.

Requests and their input snapshots are committed in the same database transaction. NocoBase owns the trigger, execution history, jobs, timeout and continuation. The plugin's 30-second reconciliation checks recover lost admission/resume messages and abandoned pending instructions; it does not subscribe to a separate business queue. SQL leases prevent two workers from committing the same job, and a new run identity fences late results after retry/cancellation. Each worker executes at most two plugin instructions concurrently.

By default, executions time out after 30 minutes. Cancellation from the workflow execution screen is mirrored to the plugin record by reconciliation; active work observes it on the next heartbeat (up to 20 seconds). Retry through the plugin creates a new run and execution while retaining the previous history. Use the plugin's retry action for a new attempt; rerunning a terminal execution directly from the workflow screen does not create a new plugin request.

Keep the managed business nodes in their original order and keep the collection trigger and workflow key. Administrative nodes may be inserted between them; Visualization resolves its input from the preceding business node. Removing/skipping a required node or changing the trigger prevents the plugin pipeline from completing correctly. These nodes require the request context created by the plugin and are not general-purpose nodes for unrelated workflows.

### Upgrade

Drain or stop the old plugin workers before upgrading every app/worker instance; do not run the former private queue processor alongside this version. Run the normal NocoBase upgrade to synchronize the new run collection and fields, then restart workers with the workflow plugin enabled. Previously queued/running records without a native run are adopted on startup. Completed legacy records are left intact. Keep existing PageIndex workspaces and visualization records.

A worker crash after an external call but before its result is committed can repeat that call during recovery. Database result writes are fenced, but PageIndex/LLM calls are at-least-once and may incur repeated provider usage. Rollback requires stopping new workers and resolving active native runs before reintroducing the old queue consumer.
