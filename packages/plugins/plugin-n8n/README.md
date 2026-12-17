# plugin-n8n

## Overview
Monitor and manage n8n workflows, executions, variables, credentials and performance metrics.

## Features
- **Workflow Sync**: View all active n8n workflows inside NocoBase.
- **Execution Tracking**: Monitor success, failure, and execution times.
- **Centralized Management**: Manage n8n credentials and global variables without leaving the NocoBase admin panel.

## Usage
1. Enable the plugin.
2. Go to n8n Settings and connect your n8n instance via its API URL and Token.
3. Create a new NocoBase page and add the "n8n Workflows" or "n8n Executions" block.
4. You can now monitor your automation pipelines directly from your dashboard.

## Test Manager smoke workflow

Use **Provision Test Runner** to create or refresh the sample. Its only probe is an API case for `GET /api/app:getInfo` with HTTP 200 and a non-empty `data.version`. Use a separate runner for other endpoints, methods or UI checks. The sample reports unsupported cases as failed and sends one v2 report per manifest with `sequence: 1`.

After upgrading the plugin, review any custom changes before provisioning again. Provisioning updates the workflow with the same name on the selected n8n instance. Existing workflows keep their old behavior until updated.
