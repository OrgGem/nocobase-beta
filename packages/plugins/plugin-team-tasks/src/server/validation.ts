/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { isStage, STAGES } from '../shared/lifecycle';
import type { Project, Route } from '../shared/lifecycle';

export class TaskError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
export function requiredText(value: unknown, max: number, message: string) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new TaskError(message);
  return value.trim();
}
export function userId(value: unknown) {
  if (!['number', 'string'].includes(typeof value) || !/^[1-9]\d{0,18}$/.test(String(value))) {
    throw new TaskError('Choose a valid user');
  }
  return String(value);
}
export function uuid(value: unknown) {
  if (typeof value !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) {
    throw new TaskError('Invalid request identifier');
  }
  return value;
}
export function projectInput(value: unknown): Project {
  const input = object(value);
  const code = requiredText(input.code, 32, 'Invalid project code').toUpperCase();
  if (!/^[A-Z][A-Z0-9_-]{0,31}$/.test(code)) throw new TaskError('Invalid project code');
  const intakeRole = requiredText(input.intakeRole, 128, 'Choose an intake role');
  if (!Array.isArray(input.routes) || input.routes.length !== STAGES.length)
    throw new TaskError('Configure all six stages');
  const routes: Route[] = input.routes.map((item) => {
    const { stage, ownerId, reviewerIds, rejectTo, hours } = object(item);
    if (!isStage(stage) || !isStage(rejectTo) || STAGES.indexOf(rejectTo) > STAGES.indexOf(stage)) {
      throw new TaskError('Select this stage or an earlier stage for rework');
    }
    const owner = userId(ownerId);
    const reviewers = Array.isArray(reviewerIds) ? [...new Set(reviewerIds.map(userId))] : [];
    if (!reviewers.length || reviewers.length > 50 || reviewers.includes(owner)) {
      throw new TaskError('Choose one to fifty reviewers other than the stage owner');
    }
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 8760) {
      throw new TaskError('Review time must be between 1 and 8760 hours');
    }
    return { stage, ownerId: owner, reviewerIds: reviewers, rejectTo, hours };
  });
  if (new Set(routes.map((route) => route.stage)).size !== STAGES.length)
    throw new TaskError('Configure all six stages');
  return { code, intakeRole, routes };
}
