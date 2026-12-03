/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { AIManager } from '@nocobase/plugin-ai/client-v2';
import { Button, Form, Select } from 'antd';
import React, { useState } from 'react';
import { REPORT_DESTINATION_CONTEXT } from '../shared/constants';
import type { ID } from '../shared/types';
import { ReportSelect } from './components/ReportSelect';
import { useT } from './locale';

type WorkContext = Parameters<AIManager['registerWorkContext']>[1];
type PickerProps = Parameters<NonNullable<NonNullable<WorkContext['menu']>['onClick']>>[0];
type Route = {
  type?: string;
  title?: string;
  schemaUid?: string;
  children?: Route[];
  enableTabs?: boolean;
  hidden?: boolean;
};

function destinationTabs(routes: Route[], path: string[] = []): { label: string; value: string; pageUid: string }[] {
  return routes.flatMap((route) => {
    const names = [...path, route.title || route.schemaUid || ''];
    if (route.type === 'group') return destinationTabs(route.children || [], names);
    const pageUid = route.schemaUid;
    if (route.type !== 'flowPage' || !pageUid) return [];
    const tabs = (route.children || []).filter(
      (tab): tab is Route & { schemaUid: string } => tab.type === 'tabs' && !!tab.schemaUid,
    );
    // With tabs disabled, PageModel renders the first tab even when its navigation entry is hidden.
    return (route.enableTabs ? tabs.filter((tab) => !tab.hidden) : tabs.slice(0, 1)).map((tab) => ({
      pageUid,
      value: tab.schemaUid,
      label: (route.enableTabs ? [...names, tab.title || tab.schemaUid] : names).join(' / '),
    }));
  });
}

function DestinationPicker({
  tabs,
  contextItems,
  onAdd,
  onRemove,
  close,
}: Omit<PickerProps, 'ctx'> & {
  tabs: ReturnType<typeof destinationTabs>;
  close: () => void;
}) {
  const t = useT();
  const [tabUid, setTabUid] = useState<string>();
  const [report, setReport] = useState<{ id: ID; label: string }>();
  const tab = tabs.find((item) => item.value === tabUid);
  return (
    <Form
      layout="vertical"
      onFinish={() => {
        if (!tab || !report) return;
        for (const item of contextItems || []) if (item.type === REPORT_DESTINATION_CONTEXT) onRemove(item.uid);
        onAdd({
          uid: tab.value,
          title: [tab.label, report.label].join(' / '),
          content: { pageUid: tab.pageUid, tabUid: tab.value, reportId: report.id },
        });
        close();
      }}
    >
      <Form.Item label={t('Page and tab')}>
        <Select
          aria-label={t('Page and tab')}
          showSearch
          optionFilterProp="label"
          options={tabs}
          value={tabUid}
          onChange={setTabUid}
        />
      </Form.Item>
      <Form.Item label={t('Report')}>
        <ReportSelect
          aria-label={t('Report')}
          value={report?.id}
          onChange={(id, option) => {
            setReport(id == null ? undefined : { id, label: String((!Array.isArray(option) && option?.label) || id) });
          }}
        />
      </Form.Item>
      <Button type="primary" htmlType="submit" disabled={!tab || !report}>
        {t('Attach destination')}
      </Button>
    </Form>
  );
}

export const reportDestinationContext: WorkContext = {
  name: REPORT_DESTINATION_CONTEXT,
  menu: {
    Component: function DestinationLabel() {
      const t = useT();
      return <span>{t('Report block destination')}</span>;
    },
    onClick: ({ ctx, ...props }) => {
      const tabs = destinationTabs(ctx.routeRepository.listAccessible());
      ctx.viewer.dialog({
        title: ctx.t('Report block destination', { ns: 'plugin-elastic-report' }),
        content: (view) => <DestinationPicker {...props} tabs={tabs} close={() => view.close()} />,
      });
    },
  },
  tag: { Component: ({ item }) => <span>{item.title}</span> },
};
