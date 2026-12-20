/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Button, Skeleton } from 'antd';
import type { ButtonProps } from 'antd/es/button';
import { ActionModel, Icon, TableActionsColumnModel } from '@nocobase/client-v2';
import type {
  Collection,
  FlowModel,
  ForkFlowModel,
  MultiRecordResource,
  PropertyMetaFactory,
} from '@nocobase/flow-engine';
import {
  createRecordMetaFactory,
  createRecordResolveOnServerWithLocal,
  FlowModelRenderer,
} from '@nocobase/flow-engine';
import { Row, rowKey } from './data';

const KNOWN_STATIC_ACTION_FLOWS = new Set(['buttonSettings', 'buttonAclSettings']);
const DYNAMIC_TEMPLATE_PATTERN = /\{\{(?!\s*t\s*\()/;
const recordIdentityByFork = new WeakMap<ForkFlowModel, string>();
const inFlightActionClicks = new Set<string>();

const rowActionButtonTypeOptions = [
  { value: 'link', label: '{{t("Link")}}' },
  { value: 'text', label: '{{t("Text")}}' },
];

type StaticActionDescriptor = {
  kind: 'fast';
  action: ActionModel;
  aclActionName: string | null;
  className: string;
  color?: string;
  danger: boolean;
  icon?: string;
  iconOnly: boolean;
  title?: React.ReactNode;
  tooltip?: string;
  type: ButtonProps['type'];
};

type DynamicActionDescriptor = {
  kind: 'dynamic';
  action: ActionModel;
};

type ActionDescriptor = StaticActionDescriptor | DynamicActionDescriptor;

function hasDynamicExpression(value: unknown): boolean {
  return typeof value === 'string' && DYNAMIC_TEMPLATE_PATTERN.test(value);
}

function getRecordPkValue(value: unknown): string | number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'object') {
    const first = Object.values(value as Record<string, unknown>)[0];
    return typeof first === 'string' || typeof first === 'number' ? first : undefined;
  }
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

export function canFastRenderRowAction(action: ActionModel): boolean {
  const proto = Object.getPrototypeOf(action) as Partial<ActionModel> | null;
  if (
    !proto ||
    proto.render !== ActionModel.prototype.render ||
    proto.renderButton !== ActionModel.prototype.renderButton
  ) {
    return false;
  }
  if (action.flowRegistry && action.flowRegistry.getFlows().size > 0) {
    return false;
  }
  const beforeRenderFlows = typeof action.getEventFlows === 'function' ? action.getEventFlows('beforeRender') : [];
  for (const flow of beforeRenderFlows) {
    if (!KNOWN_STATIC_ACTION_FLOWS.has(flow.key)) {
      return false;
    }
  }
  const linkageParams = action.getStepParams('buttonSettings', 'linkageRules') as { value?: unknown[] } | undefined;
  if (Array.isArray(linkageParams?.value) && linkageParams.value.length > 0) {
    return false;
  }
  const general = (action.getStepParams('buttonSettings', 'general') || {}) as Record<string, unknown>;
  if (hasDynamicExpression(general.title) || hasDynamicExpression(general.tooltip)) {
    return false;
  }
  if (hasDynamicExpression(action.props?.title) || hasDynamicExpression(action.props?.tooltip)) {
    return false;
  }
  return true;
}

function resolveTranslatedLabel(action: ActionModel, raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (!raw) return '';
  if (typeof action.context?.t === 'function') {
    return action.context.t(raw, { ns: 'lm-flow-engine' });
  }
  return raw;
}

function buildStaticDescriptor(action: ActionModel): StaticActionDescriptor {
  const defaults = (action.defaultProps || {}) as Record<string, unknown>;
  const saved = (action.getStepParams('buttonSettings', 'general') || {}) as Record<string, unknown>;
  const live = (action.props || {}) as Record<string, unknown>;
  const merged = { ...defaults, ...saved, ...live };

  const rawTitle = merged.title;
  const title =
    typeof rawTitle === 'string' ? resolveTranslatedLabel(action, rawTitle) : (rawTitle as React.ReactNode | undefined);
  const tooltip = typeof merged.tooltip === 'string' ? resolveTranslatedLabel(action, merged.tooltip) : undefined;
  const icon = typeof merged.icon === 'string' && merged.icon ? merged.icon : undefined;
  const iconOnly = Boolean(merged.iconOnly && icon);
  const type = (merged.type as ButtonProps['type']) || 'link';
  const danger = Boolean(merged.danger);
  const color = typeof merged.color === 'string' && merged.color ? merged.color : undefined;
  const baseClassName = typeof merged.className === 'string' ? merged.className : '';
  const className = baseClassName ? `${baseClassName} nb-table-row-action-button` : 'nb-table-row-action-button';
  const aclActionName = typeof action.getAclActionName === 'function' ? action.getAclActionName() : null;

  return {
    kind: 'fast',
    action,
    aclActionName,
    className,
    color,
    danger,
    icon,
    iconOnly,
    title,
    tooltip,
    type,
  };
}

function canExecuteRowAction(
  action: ActionModel,
  aclActionName: string | null,
  record: Row,
  collection?: Collection,
  resource?: MultiRecordResource,
): boolean {
  if (!aclActionName || action.context?.skipAclCheck) return true;
  if (!collection || !action.context?.acl) return true;
  const filterByTk = collection.getFilterByTK?.(record);
  const recordPkValue = getRecordPkValue(filterByTk);
  const allowedActions = resource?.getMeta?.('allowedActions') as Record<string, Array<string | number>> | undefined;
  return action.context.acl.can({
    dataSourceKey: collection.dataSourceKey,
    resourceName: resource?.getResourceName?.() || collection.name,
    actionName: aclActionName,
    recordPkValue,
    allowedActions,
  });
}

function attachActionFork(
  action: ActionModel,
  record: Row,
  index: number,
  recordIdentity: string,
): ForkFlowModel<ActionModel> {
  const slotKey = `${String((record.__index as string | number | undefined) ?? index)}`;
  const cachedFork = action.getFork(slotKey);
  if (cachedFork && recordIdentityByFork.get(cachedFork) !== recordIdentity) {
    cachedFork.dispose();
  }
  const baseClassName = typeof action.props?.className === 'string' ? action.props.className : '';
  const fork = action.createFork(
    {
      className: baseClassName ? `${baseClassName} nb-table-row-action-button` : 'nb-table-row-action-button',
    },
    slotKey,
  );
  Reflect.set(fork, 'buttonTypeOptions', rowActionButtonTypeOptions);
  recordIdentityByFork.set(fork, recordIdentity);

  const recordMeta: PropertyMetaFactory = createRecordMetaFactory(
    () => (fork.context as { collection?: Collection }).collection,
    fork.context.t('Current record'),
    (ctx) => {
      const coll = (ctx as { collection?: Collection }).collection;
      const rec = (ctx as { record?: Row }).record;
      const name = coll?.name;
      const dataSourceKey = coll?.dataSourceKey;
      const filterByTk = coll?.getFilterByTK?.(rec);
      if (!name || typeof filterByTk === 'undefined' || filterByTk === null) return undefined;
      return { collection: name, dataSourceKey, filterByTk };
    },
  );
  fork.context.defineProperty('record', {
    get: () => record,
    cache: false,
    resolveOnServer: createRecordResolveOnServerWithLocal(
      () => (fork.context as { collection?: Collection }).collection,
      () => record,
    ),
    meta: recordMeta,
  });
  fork.context.defineProperty('recordIndex', {
    get: () => index,
  });
  return fork;
}

type ActionForkWithClick = ForkFlowModel<ActionModel> & {
  onClick?: (event: React.MouseEvent) => void;
};

function preserveCurrentTarget(event: React.MouseEvent, currentTarget: EventTarget | null): React.MouseEvent {
  if (!event || !currentTarget) return event;
  return new Proxy(event, {
    get(target, prop) {
      if (prop === 'currentTarget') return target.currentTarget ?? currentTarget;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function triggerFastActionClick(
  action: ActionModel,
  record: Row,
  index: number,
  recordIdentity: string,
  event: React.MouseEvent,
) {
  const flightKey = `${action.uid}:${recordIdentity}`;
  if (inFlightActionClicks.has(flightKey)) return;
  inFlightActionClicks.add(flightKey);
  const preservedEvent = preserveCurrentTarget(event, event?.currentTarget ?? null);
  try {
    const fork = attachActionFork(action, record, index, recordIdentity) as ActionForkWithClick;
    fork.invalidateFlowCache('beforeRender');
    await fork.dispatchEvent('beforeRender', record);
    if (fork.hidden || fork.props?.disabled) return;
    fork.onClick?.(preservedEvent);
  } catch (error) {
    action.context?.logger?.error?.({ err: error }, '[plugin-table-render-optimizer] Failed to run row action');
  } finally {
    inFlightActionClicks.delete(flightKey);
  }
}

export function isTableActionsColumn(column: FlowModel): column is TableActionsColumnModel {
  return column instanceof TableActionsColumnModel;
}

export function createFastActionsColumnRenderer(
  column: TableActionsColumnModel,
  collection?: Collection,
  resource?: MultiRecordResource,
): (value: unknown, record: Row, index: number) => React.ReactNode {
  const descriptors: ActionDescriptor[] = [];
  column.mapSubModels('actions', (actionModel) => {
    const action = actionModel as ActionModel;
    if (action.hidden) return null;
    descriptors.push(canFastRenderRowAction(action) ? buildStaticDescriptor(action) : { kind: 'dynamic', action });
    return null;
  });

  const gap = (column.context as { themeToken?: { marginSM?: number } })?.themeToken?.marginSM ?? 16;
  const keyField = collection?.filterTargetKey || 'id';

  return function renderOptimizedRowActions(_value: unknown, record: Row, index: number): React.ReactNode {
    if (descriptors.length === 0) return null;
    const recordIdentity = String(rowKey(record, keyField));

    return (
      <div className="nb-table-row-actions nb-table-optimizer-actions" style={{ gap }}>
        {descriptors.map((descriptor) => {
          if (descriptor.kind === 'dynamic') {
            const fork = attachActionFork(descriptor.action, record, index, recordIdentity);
            fork.invalidateFlowCache('beforeRender');
            return (
              <FlowModelRenderer
                key={`${fork.uid}:${fork.forkId}`}
                showFlowSettings={false}
                model={fork}
                inputArgs={record}
                fallback={<Skeleton.Button size="small" />}
              />
            );
          }

          if (!canExecuteRowAction(descriptor.action, descriptor.aclActionName, record, collection, resource)) {
            return null;
          }

          const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
            event.stopPropagation();
            triggerFastActionClick(descriptor.action, record, index, recordIdentity, event);
          };

          const iconNode = descriptor.icon ? <Icon type={descriptor.icon} /> : undefined;
          const labelNode = descriptor.iconOnly ? null : descriptor.title;
          const ariaLabel = descriptor.iconOnly && typeof descriptor.title === 'string' ? descriptor.title : undefined;

          if (descriptor.type === 'link' || descriptor.type === 'text') {
            const buttonClass = [
              'nb-table-optimizer-action-btn',
              descriptor.type === 'link' ? 'nb-table-optimizer-action-link' : 'nb-table-optimizer-action-text',
              descriptor.danger ? 'nb-table-optimizer-action-danger' : '',
              descriptor.className,
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <button
                key={descriptor.action.uid}
                type="button"
                className={buttonClass}
                title={descriptor.tooltip}
                aria-label={ariaLabel}
                style={descriptor.color ? { color: descriptor.color } : undefined}
                onClick={handleClick}
              >
                {iconNode}
                {labelNode !== null && labelNode !== undefined && <span>{labelNode}</span>}
              </button>
            );
          }

          return (
            <Button
              key={descriptor.action.uid}
              size="small"
              type={descriptor.type}
              danger={descriptor.danger}
              className={descriptor.className}
              title={descriptor.tooltip}
              aria-label={ariaLabel}
              icon={iconNode}
              onClick={handleClick}
            >
              {labelNode}
            </Button>
          );
        })}
      </div>
    );
  };
}
