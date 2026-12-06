/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import { GATES, STAGES, nextStage, requiresAll } from '../../shared/lifecycle';
import { projectInput } from '../validation';

function project() {
  return {
    code: 'ops',
    intakeRole: 'member',
    routes: STAGES.map((stage) => ({
      stage,
      ownerId: 1,
      reviewerIds: [2, 3],
      rejectTo: GATES[stage].rejectTo,
      hours: GATES[stage].hours,
    })),
  };
}
describe('project routing', () => {
  it('covers the six stages, release authorization and rework', () => {
    expect(STAGES.map(nextStage)).toEqual(['analysis', 'development', 'test', 'uat', 'golive', 'release']);
    expect(STAGES.filter(requiresAll)).toEqual(['analysis', 'golive']);
    const saved = projectInput(project());
    expect(saved.code).toBe('OPS');
    expect(saved.routes[4]).toMatchObject({ rejectTo: 'development', reviewerIds: ['2', '3'] });
  });
  it('rejects self approval, missing coverage, invalid SLA and forward rejection', () => {
    const data = project();
    expect(() => projectInput({ ...data, routes: data.routes.slice(1) })).toThrow();
    for (const patch of [
      { reviewerIds: [] },
      { reviewerIds: [1] },
      { rejectTo: 'golive' },
      { stage: 'test' },
      { hours: 0 },
    ]) {
      expect(() =>
        projectInput({ ...data, routes: [{ ...data.routes[0], ...patch }, ...data.routes.slice(1)] }),
      ).toThrow();
    }
  });
});
