/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NS = 'plugin-workflow-callback';
export const REGISTER = 'callbackRegister';
export const WAIT = 'callbackWait';
export const RESOURCE = 'workflowCallbacks';
export const DEFAULT_TIMEOUT = 900;
export const MAX_TIMEOUT = 30 * 24 * 60 * 60;
export const waitIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
