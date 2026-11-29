// SPDX-License-Identifier: Apache-2.0

import { Plugin, Application, ExtendCollectionsProvider } from '@nocobase/client-v2';
import { InteractionSchemasProvider, registerSkillCard } from './skill-hub/tools/InteractionSchemasProvider';
import { AutoApprovalProvider, registerAutoApprovalWorkContext } from './auto-approval/AutoApprovalProvider';
import type { AIManager } from '@nocobase/plugin-ai/client-v2';
import type WorkflowClient from '@nocobase/plugin-workflow/client-v2';
import {
  installApprovalCollection,
  installApprovalTask,
  SkillSandboxNode,
  SkillPrepareNode,
  SkillPublishNode,
  SkillManualNode,
} from './skill-hub/InstallApproval';
import {
  loopGateTaskCollection,
  loopApprovalTask,
  LoopGatePrepareNode,
  LoopGateApplyNode,
  LoopEnqueueNode,
} from './LoopApproval';

export class PluginAgentOrchestratorClient extends Plugin<Record<string, never>, Application> {
  async load() {
    this.app.addProvider(ExtendCollectionsProvider, {
      collections: [installApprovalCollection, loopGateTaskCollection],
    });
    const workflow = this.app.pm.get<WorkflowClient>('workflow');
    if (workflow && !workflow.getInstruction('manual')) workflow.registerInstruction('manual', SkillManualNode);
    workflow?.registerTaskType('skill-hub-install-approval', installApprovalTask);
    workflow?.registerTaskType('agent-loop-approval', loopApprovalTask);
    workflow?.registerInstruction('skill-hub-sandbox', SkillSandboxNode);
    workflow?.registerInstruction('skill-hub-install-prepare', SkillPrepareNode);
    workflow?.registerInstruction('skill-hub-install-publish', SkillPublishNode);
    workflow?.registerInstruction('agent-loop-gate-prepare', LoopGatePrepareNode);
    workflow?.registerInstruction('agent-loop-gate-apply', LoopGateApplyNode);
    workflow?.registerInstruction('agent-loop-enqueue', LoopEnqueueNode);
    this.app.use(InteractionSchemasProvider);
    this.app.use(AutoApprovalProvider);
    const aiPlugin = (this.app.pm?.get?.('ai') || this.app.pm?.get?.('@nocobase/plugin-ai')) as
      | { aiManager?: AIManager }
      | undefined;
    registerAutoApprovalWorkContext(aiPlugin?.aiManager);
    registerSkillCard(this.ai.toolsManager, 'skill_hub_execute');
    this.pluginSettingsManager.addMenuItem({
      key: 'ai-orchestrator',
      title: this.t('Agent Orchestrator'),
      icon: 'ApartmentOutlined',
      aclSnippet: 'pm.plugin-agent-orchestrator',
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'index',
      title: this.t('Native Monitor'),
      componentLoader: () => import('./pages/RulesPage'),
      sort: -1,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'tracing',
      title: this.t('Execution Tracing'),
      componentLoader: () => import('./pages/TracingPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'usage-governance',
      title: this.t('Usage and cost'),
      componentLoader: () => import('./pages/UsageGovernancePage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'employee-governance',
      title: this.t('Employee governance'),
      componentLoader: () => import('./pages/EmployeeGovernancePage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'harness-profiles',
      title: this.t('Policy Profiles'),
      componentLoader: () => import('./pages/HarnessProfilesPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'approvals',
      title: this.t('Approvals'),
      componentLoader: () => import('./pages/ApprovalsPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'agent-bindings',
      title: this.t('Agent Bindings'),
      componentLoader: () => import('./pages/AgentBindingsPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'knowledge-access',
      title: this.t('Knowledge Access'),
      componentLoader: () => import('./pages/KnowledgeAccessPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'retrieval-trace',
      title: this.t('Retrieval Trace'),
      componentLoader: () => import('./pages/RetrievalTracePage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'memory-inspector',
      title: this.t('Memory Inspector'),
      componentLoader: () => import('./pages/MemoryInspectorPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'skill-definitions',
      title: this.t('Skill Hub Definitions'),
      componentLoader: () => import('./pages/SkillDefinitionsPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'skill-executions',
      title: this.t('Execution History'),
      componentLoader: () => import('./pages/ExecutionHistoryPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'skill-loop-settings',
      title: this.t('Skill Review Settings'),
      componentLoader: () => import('./pages/LoopSettingsPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ai-orchestrator',
      aclSnippet: 'pm.plugin-agent-orchestrator',
      key: 'skill-metrics',
      title: this.t('Metrics'),
      componentLoader: () => import('./pages/SkillMetricsPage'),
    });
  }
}

export default PluginAgentOrchestratorClient;
