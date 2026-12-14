// SPDX-License-Identifier: Apache-2.0

import { InstallOptions, Plugin } from '@nocobase/server';
import { resolve } from 'path';
import { scopeBrowserReads } from './read-scope';
import {
  getConfig,
  setConfig,
  getDriverStatus,
  prepareSession,
  markLiveViewOpened,
  getScreenshot,
  stopSession,
  buildWorkflowCache,
} from './actions';
import { PlaywrightDriver, IBrowserDriver } from './drivers';
import { BrowserSessionService, BrowserProfileService, BrowserPolicyService } from './services';
import {
  browserOpenUrlTool,
  browserClickElementTool,
  browserInputTextTool,
  browserScrollTool,
  browserReadPageTool,
  browserGetSessionTool,
  browserStopSessionTool,
  browserListSessionsTool,
  browserGetArtifactsTool,
  browserRunCachedWorkflowTool,
} from './tools';

export class PluginAIBrowserServer extends Plugin {
  static instance: PluginAIBrowserServer;
  declare app: any;
  driver: IBrowserDriver | null = null;
  sessionService: BrowserSessionService | null = null;
  profileService: BrowserProfileService | null = null;
  policyService: BrowserPolicyService | null = null;

  async load() {
    if (this.sessionService) this.handleUnload();
    PluginAIBrowserServer.instance = this;
    await this.importCollections(resolve(__dirname, 'collections'));

    // Initialize driver
    this.driver = new PlaywrightDriver();

    // Initialize services
    this.sessionService = new BrowserSessionService(this.app, this.driver);
    this.profileService = new BrowserProfileService(this.app);
    this.policyService = new BrowserPolicyService(this.app);
    this.app.on('afterStart', this.handleStart);
    this.app.on('beforeStop', this.handleStop);
    this.app.on('beforeReload', this.handleUnload);

    // Register resource and actions
    (this as any).app.resourceManager.define({
      name: 'aiBrowser',
      actions: {
        getConfig,
        setConfig,
        getDriverStatus,
        prepareSession,
        markLiveViewOpened,
        getScreenshot,
        stopSession,
        buildWorkflowCache,
      },
    });

    // Generic reads always apply owner scope after authentication/ACL.
    for (const action of ['list', 'get']) {
      this.app.resourceManager.registerPreActionHandler(action, scopeBrowserReads, { after: 'acl' });
    }
    (this as any).app.acl.allow('aiBrowserSessions', ['list', 'get'], 'loggedIn');
    (this as any).app.acl.allow('aiBrowserTasks', ['list', 'get'], 'loggedIn');
    (this as any).app.acl.allow('aiBrowserProfiles', ['list', 'get'], 'loggedIn');
    (this as any).app.acl.allow('aiBrowserActionEvents', ['list', 'get'], 'loggedIn');
    (this as any).app.acl.allow('aiBrowserWorkflowCaches', ['list', 'get'], 'loggedIn');
    (this as any).app.acl.allow('aiBrowser', 'getConfig', 'loggedIn');
    (this as any).app.acl.allow('aiBrowser', 'getDriverStatus', 'loggedIn');
    (this as any).app.acl.allow('aiBrowser', 'prepareSession', 'loggedIn');
    (this as any).app.acl.allow('aiBrowser', 'markLiveViewOpened', 'loggedIn');
    (this as any).app.acl.allow('aiBrowser', 'getScreenshot', 'loggedIn');
    (this as any).app.acl.allow('aiBrowser', 'stopSession', 'loggedIn');

    (this as any).app.acl.registerSnippet({
      name: 'pm.ai-browser',
      actions: [
        'aiBrowserSessions:*',
        'aiBrowserTasks:*',
        'aiBrowserProfiles:*',
        'aiBrowserActionEvents:*',
        'aiBrowserWorkflowCaches:*',
        'aiBrowserCachedSteps:*',
        'aiBrowserElementFingerprints:*',
        'aiBrowserConfig:*',
        'aiBrowser:setConfig',
        'aiBrowser:buildWorkflowCache',
        'aiBrowser:stopSession',
      ],
    });

    // Register AI tools
    this.registerAITools();
  }

  private registerAITools() {
    const app = (this as any).app;
    const toolsManager = app.aiManager?.toolsManager;
    if (!toolsManager) {
      app.logger.warn('[plugin-ai-browser] aiManager.toolsManager not available; skipping tool registration');
      return;
    }

    const allTools = [
      browserOpenUrlTool,
      browserClickElementTool,
      browserInputTextTool,
      browserScrollTool,
      browserReadPageTool,
      browserGetSessionTool,
      browserStopSessionTool,
      browserListSessionsTool,
      browserGetArtifactsTool,
      browserRunCachedWorkflowTool,
    ];

    toolsManager.registerTools(
      allTools.map((item: any) => {
        const name = `${item.groupName}_${item.tool.name}`;
        return {
          scope: 'GENERAL',
          defaultPermission: name === 'browser_open_url' ? 'ASK' : 'ALLOW',
          silence: false,
          execution: item.tool.execution,
          introduction: {
            title: item.tool.title,
            about: item.tool.description,
          },
          definition: {
            name,
            description: item.tool.description,
            schema: item.tool.schema,
          },
          invoke: item.tool.invoke,
        };
      }),
    );

    app.logger.info(`[plugin-ai-browser] Registered ${allTools.length} AI tools`);
  }

  async install(options?: InstallOptions) {}

  async upgrade() {}

  private readonly handleStart = () => this.sessionService?.startZombieSweeper();
  private readonly handleStop = () => this.sessionService?.stopZombieSweeper();
  private readonly handleUnload = () => {
    this.handleStop();
    this.app.off('afterStart', this.handleStart);
    this.app.off('beforeStop', this.handleStop);
    this.app.off('beforeReload', this.handleUnload);
  };

  async afterDisable() {
    this.handleUnload();
  }

  async beforeDestroy() {
    this.handleUnload();
    if (this.driver) {
      await this.driver.dispose().catch(() => {});
    }
  }
}

export default PluginAIBrowserServer;
