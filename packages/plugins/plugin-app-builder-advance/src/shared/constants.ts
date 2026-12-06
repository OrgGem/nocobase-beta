/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NS = 'plugin-app-builder-advance';
export const RESOURCE = 'appBuilderAdvance';
export const TAB_CONTEXT = 'app-builder-tab';
export const RECORD_NODE = 'appBuilderRecordAction';
export const OPERATIONS = [
  'ui.field',
  'ui.design',
  'records.one',
  'records.many',
  'workflow.save',
  'workflow.enable',
] as const;
export type Operation = (typeof OPERATIONS)[number];
export const DECISIONS = ['auto', 'ask', 'block'] as const;
export type Decision = (typeof DECISIONS)[number];
export const TOOLS = [
  'app_builder_inspect_surface',
  'app_builder_plan_ui',
  'app_builder_plan_records',
  'app_builder_plan_workflow',
  'app_builder_submit',
  'app_builder_get_result',
] as const;
export const SKILLS = ['app-builder-ui', 'app-builder-records', 'app-builder-workflows'];
export type Dict = Record<string, unknown>;
export function object(value: unknown): Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Dict) : {};
}
export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
export function list(value: unknown): Dict[] {
  return array(value).map(object);
}
