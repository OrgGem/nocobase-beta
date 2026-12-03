/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'orchestratorConfig',
  repository: 'RoutingBindingRepository',
  title: 'Orchestrator Config',
  fields: [
    {
      name: 'id',
      type: 'bigInt',
      autoIncrement: true,
      primaryKey: true,
    },
    {
      name: 'leaderUsername',
      type: 'string',
      allowNull: false,
      comment: 'AI Employee username that acts as the Leader/Orchestrator',
    },
    {
      name: 'subAgentUsername',
      type: 'string',
      allowNull: false,
      comment: 'AI Employee username that acts as the Sub-Agent',
    },
    {
      name: 'enabled',
      type: 'boolean',
      defaultValue: true,
    },
    {
      name: 'maxDepth',
      type: 'integer',
      defaultValue: 1,
      comment: 'Maximum delegation depth (1 = leader can call sub, sub cannot call further)',
    },
    {
      name: 'timeout',
      type: 'integer',
      defaultValue: 120000,
      comment: 'Timeout in ms for sub-agent execution',
    },
    {
      name: 'recursionLimit',
      type: 'integer',
      defaultValue: 50,
      comment:
        'Max LangGraph reasoning steps (tool-call + LLM-step iterations) per delegation. Lower = safer; higher = more complex multi-step tasks. Default 50.',
    },
    {
      name: 'budgetMaxTokens',
      type: 'integer',
      defaultValue: 0,
      allowNull: true,
      comment: 'Maximum tokens allowed per sub-agent invocation (0 = unlimited)',
    },
    {
      name: 'budgetMaxCost',
      type: 'float',
      defaultValue: 0,
      allowNull: true,
      comment: 'Maximum cost in USD allowed per sub-agent invocation (0 = unlimited)',
    },
    {
      name: 'harnessTag',
      type: 'string',
      length: 100,
      defaultValue: 'default',
      comment: 'Harness profile tag used by the orchestrator controller and approval flow.',
    },
    {
      name: 'llmService',
      type: 'string',
      comment: 'Optional overridden LLM provider for the sub-agent',
    },
    {
      name: 'model',
      type: 'string',
      comment: 'Optional overridden model for the sub-agent',
    },
    {
      name: 'routingEnabled',
      type: 'boolean',
      defaultValue: false,
      comment: 'Enables this binding for the hierarchical routing tool.',
    },
    {
      name: 'routingRole',
      type: 'string',
      comment: 'Role of the target employee in hierarchical routing: specialist or worker.',
    },
    {
      name: 'toolExecutionMode',
      type: 'string',
      defaultValue: 'direct',
    },
    {
      name: 'routingPrompt',
      type: 'text',
      comment: 'Description of when the target employee should be selected.',
    },
  ],
  indexes: [
    {
      unique: true,
      fields: ['leaderUsername', 'subAgentUsername'],
    },
  ],
});
