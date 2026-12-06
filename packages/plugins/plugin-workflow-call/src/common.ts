/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export const NAMESPACE = 'plugin-workflow-call';
export const CALL_WORKFLOW = 'custom-workflow-call';

export function isParameterName(name: string) {
  return (
    Boolean(name) &&
    name.trim() === name &&
    !name.includes('{{') &&
    !['__proto__', 'prototype', 'constructor'].includes(name)
  );
}
