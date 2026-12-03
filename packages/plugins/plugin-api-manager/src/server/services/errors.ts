/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';

export class ApimError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly route?: Model;

  constructor(code: string, message: string, httpStatus = 500, route?: Model) {
    super(message);
    this.name = 'ApimError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.route = route;
  }
}
