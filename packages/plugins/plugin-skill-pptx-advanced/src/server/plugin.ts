/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import { existsSync } from 'fs';
import { resolve } from 'path';
import { PPTX_ADVANCED_SKILL } from './skill-definition';

type SkillHubLike = {
  registerSkillTemplate?: (pluginName: string, template: unknown) => void;
};

export class PluginSkillPptxAdvancedServer extends Plugin {
  readonly hotReloadMeta = {
    supported: true as const,
  };

  private readonly handleRegisterSkill = () => {
    this.registerSkill();
  };

  async afterAdd() {}
  async beforeLoad() {}

  async load() {
    this.registerSkill();
    this.app.on('afterLoad', this.handleRegisterSkill);
    this.app.on('afterStart', this.handleRegisterSkill);
  }

  async beforeHotReload() {
    this.app.off('afterLoad', this.handleRegisterSkill);
    this.app.off('afterStart', this.handleRegisterSkill);
  }

  async install() {}

  // Dynamic discovery pull method for plugin-skill-hub
  getSkillTemplates() {
    return [
      {
        ...PPTX_ADVANCED_SKILL,
        skillPackage: {
          rootDir: this.getSkillPackageRoot(),
          mountMode: 'reference',
        },
        storageUrl: `plugin://${this.name}/${PPTX_ADVANCED_SKILL.name}`,
      },
    ];
  }

  // Fallback direct push method
  private registerSkill() {
    try {
      const skillHub = this.app.pm.get('plugin-skill-hub') as unknown as SkillHubLike | undefined;
      if (!skillHub) return;
      if (skillHub.registerSkillTemplate) {
        skillHub.registerSkillTemplate(this.name, this.getSkillTemplates()[0]);
      }
    } catch (err) {
      this.app.logger?.warn?.('[plugin-skill-pptx-advanced] Failed to register PPTX skill template', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private getSkillPackageRoot() {
    const candidates = [
      resolve(__dirname, 'skills/pptx-advanced-export'),
      resolve(__dirname, '../../src/server/skills/pptx-advanced-export'),
      resolve(__dirname, '../src/server/skills/pptx-advanced-export'),
    ];

    const found = candidates.find((candidate) => existsSync(resolve(candidate, 'SKILL.md')));
    return found || candidates[0];
  }

  async afterEnable() {
    this.registerSkill();
  }

  async remove() {
    // Clean up when plugin is uninstalled
    // Note: Since skill is now a template, we just let it be.
  }
}

export default PluginSkillPptxAdvancedServer;
