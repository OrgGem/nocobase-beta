/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NAMESPACE = 'plugin-team-tasks';
export const SOURCE = 'teamTasks';
export const SCHEMA = 'team_tasks';
export const ADMIN = 'pm.plugin-team-tasks';
export const MANUAL_FORM = 'teamTaskReview';
export const STAGES = ['intake', 'analysis', 'development', 'test', 'uat', 'golive'] as const;
export type Stage = (typeof STAGES)[number];
export type TaskStage = Stage | 'release' | 'done';
export type Id = string | number;
export type Route = { stage: Stage; ownerId: string; reviewerIds: string[]; rejectTo: Stage; hours: number };
export type Project = { code: string; intakeRole: string; routes: Route[] };
export type UserOption = { value: string; label: string };
export const GATES: Record<
  Stage,
  { owner: string; reviewer: string; evidence: string; rejectTo: Stage; hours: number }
> = {
  intake: {
    owner: 'Intake coordinator',
    reviewer: 'Product owner',
    evidence: 'Request, impact and priority',
    rejectTo: 'intake',
    hours: 8,
  },
  analysis: {
    owner: 'Business analyst',
    reviewer: 'Product owner and tech lead',
    evidence: 'Scope, acceptance criteria and estimate',
    rejectTo: 'analysis',
    hours: 24,
  },
  development: {
    owner: 'Development lead',
    reviewer: 'Independent code reviewer',
    evidence: 'Merge request and CI result',
    rejectTo: 'development',
    hours: 16,
  },
  test: {
    owner: 'QA engineer',
    reviewer: 'QA lead',
    evidence: 'Test report and outstanding defects',
    rejectTo: 'development',
    hours: 16,
  },
  uat: {
    owner: 'UAT coordinator',
    reviewer: 'Business sponsor',
    evidence: 'Acceptance results and business sign-off',
    rejectTo: 'development',
    hours: 48,
  },
  golive: {
    owner: 'Release operator',
    reviewer: 'Release manager and service owner',
    evidence: 'Release window, rollout and rollback plan',
    rejectTo: 'golive',
    hours: 24,
  },
};
export const requiresAll = (stage: Stage) => ['analysis', 'golive'].includes(stage);
export const workflowKey = (stage: Stage) => `team-tasks-${stage}`;
export const nextStage = (stage: Stage): TaskStage => STAGES[STAGES.indexOf(stage) + 1] ?? 'release';
export const tExpr = (key: string) => `{{t(${JSON.stringify(key)}, { ns: "${NAMESPACE}" })}}`;
export const isStage = (value: unknown): value is Stage => STAGES.some((stage) => stage === value);
