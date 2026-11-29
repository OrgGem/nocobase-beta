// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import type { Model } from '@nocobase/database';
import { BUILD_UI_TEMPLATE_RUNS_COLLECTION, BUILD_UI_TEMPLATE_SPACES_COLLECTION } from '../shared/constants';
import { assertTargetCollectionAccess, isRecord, PLUGIN_NAMESPACE } from './flow-model-builder';

const PROTECTED_SPACE_WRITE_FIELDS = new Set([
  'status',
  'buildPhase',
  'buildRunId',
  'workflowId',
  'executionId',
  'buildQueuedAt',
  'buildStartedAt',
  'buildHeartbeatAt',
  'buildWorkerId',
  'templateUid',
  'buildLog',
]);

interface FlowModelRepositoryLike {
  remove(uid: string): Promise<unknown>;
}

export async function cleanupUnusedGeneratedTemplate(
  ctx: Pick<Context, 'db' | 'app'>,
  templateUid: string | null | undefined,
): Promise<void> {
  const normalizedUid = typeof templateUid === 'string' ? templateUid.trim() : '';
  if (!normalizedUid) {
    return;
  }

  try {
    const usageRepo = ctx.db.getRepository('flowModelTemplateUsages');
    if (usageRepo) {
      const usageCount = await usageRepo.count({
        filter: { templateUid: normalizedUid },
      });
      if (usageCount > 0) {
        return;
      }
    }

    const templateRepo = ctx.db.getRepository('flowModelTemplates');
    if (!templateRepo) {
      return;
    }
    const existing = await templateRepo.findOne({
      filter: { uid: normalizedUid },
    });
    if (!existing) {
      return;
    }

    const targetUid = existing.get('targetUid');
    await templateRepo.destroy({
      filter: { uid: normalizedUid },
    });

    if (typeof targetUid === 'string' && targetUid.trim()) {
      const flowRepo = ctx.db.getRepository('flowModels') as unknown as FlowModelRepositoryLike | undefined;
      if (flowRepo && typeof flowRepo.remove === 'function') {
        await flowRepo.remove(targetUid.trim());
      }
    }
  } catch (error) {
    ctx.app?.logger?.warn?.('[plugin-build-ui-template] Failed to clean up unused template', error);
  }
}

export async function guardBuildUiTemplateSpaces(ctx: Context, next: Next): Promise<void> {
  const resourceName = String(ctx.action?.resourceName || '')
    .split(':')
    .at(-1);
  if (resourceName !== 'aiBuildUiTemplateSpaces') {
    await next();
    return;
  }

  const action = String(ctx.action?.actionName || '');
  const params = ctx.action?.params as Record<string, unknown> | undefined;
  const values = params?.values;

  if (['create', 'update', 'firstOrCreate', 'updateOrCreate'].includes(action) && isRecord(values)) {
    for (const field of PROTECTED_SPACE_WRITE_FIELDS) {
      if (field in values) {
        ctx.throw(403, ctx.t('Internal build state fields cannot be modified directly', { ns: PLUGIN_NAMESPACE }));
      }
    }

    if ('type' in values && values.type !== undefined && values.type !== 'block' && values.type !== 'popup') {
      ctx.throw(400, ctx.t('Template type must be "block" or "popup"', { ns: PLUGIN_NAMESPACE }));
    }

    if ('targetCollection' in values && values.targetCollection) {
      assertTargetCollectionAccess(ctx, values.targetCollection);
    }
  }

  if (action === 'destroy') {
    const spaceRepo = ctx.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
    const targetSpaces: Model[] = await spaceRepo.find({
      ...(params?.filterByTk !== undefined ? { filterByTk: params.filterByTk as string } : {}),
      ...(isRecord(params?.filter) ? { filter: params.filter } : {}),
      fields: ['id', 'status', 'templateUid'],
    });

    if (targetSpaces.some((space) => space.get('status') === 'building')) {
      ctx.throw(409, ctx.t('Cannot delete a generation space while a build is in progress', { ns: PLUGIN_NAMESPACE }));
    }

    const deletedSpaceIds = targetSpaces
      .map((space) => space.get('id'))
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()));
    const templateUids = targetSpaces
      .map((space) => space.get('templateUid'))
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()));

    await next();

    if (deletedSpaceIds.length > 0) {
      const runsRepo = ctx.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION);
      if (runsRepo) {
        await runsRepo.destroy({
          filter: { spaceId: { $in: deletedSpaceIds } },
        });
      }
    }

    for (const tplUid of templateUids) {
      await cleanupUnusedGeneratedTemplate(ctx, tplUid);
    }
    return;
  }

  await next();
}
