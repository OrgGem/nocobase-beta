/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { registerWorkflow } from './workflow';
import { Plugin } from '@nocobase/client';
import models from './models';

export class PluginFileSearchClient extends Plugin {
  async load() {
    registerWorkflow(this.app);
    this.flowEngine.registerModels(models);
  }
}

export default PluginFileSearchClient;
