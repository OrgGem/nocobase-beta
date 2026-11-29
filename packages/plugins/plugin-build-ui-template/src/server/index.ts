/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export { default, PluginBuildUITemplateServer } from './plugin';
export {
  BUILD_UI_TEMPLATE_INSTRUCTION_KEY,
  BUILD_UI_TEMPLATE_RUNS_COLLECTION,
  BUILD_UI_TEMPLATE_SPACES_COLLECTION,
  BUILD_UI_TEMPLATE_WORKFLOW_KEY,
  PLUGIN_NAMESPACE,
} from '../shared/constants';
export { BuildUiTemplateWorkflowService } from './services/BuildUiTemplateWorkflowService';
export const namespace = 'plugin-build-ui-template';
