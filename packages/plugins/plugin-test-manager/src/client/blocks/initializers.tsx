/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BarChartOutlined, CloudServerOutlined, DiffOutlined } from '@ant-design/icons';
import { SchemaInitializerItem, useSchemaInitializer, useSchemaInitializerItem } from '@nocobase/client';
import React from 'react';

export const TestPipelineMonitorInitializer: React.FC = () => {
  const { insert } = useSchemaInitializer();
  const itemConfig = useSchemaInitializerItem();
  return (
    <SchemaInitializerItem
      {...itemConfig}
      icon={<CloudServerOutlined />}
      onClick={() => {
        insert({
          type: 'void',
          'x-settings': 'blockSettings:testPipelineMonitor',
          'x-decorator': 'BlockItem',
          'x-decorator-props': { name: 'testPipelineMonitor' },
          'x-component': 'TestPipelineMonitorBlock',
          'x-component-props': { autoRefreshSec: 15 },
        });
      }}
    />
  );
};

export const TestReportOverviewInitializer: React.FC = () => {
  const { insert } = useSchemaInitializer();
  const itemConfig = useSchemaInitializerItem();
  return (
    <SchemaInitializerItem
      {...itemConfig}
      icon={<BarChartOutlined />}
      onClick={() => {
        insert({
          type: 'void',
          'x-settings': 'blockSettings:testReportOverview',
          'x-decorator': 'BlockItem',
          'x-decorator-props': { name: 'testReportOverview' },
          'x-component': 'TestReportOverviewBlock',
          'x-component-props': { autoRefreshSec: 30 },
        });
      }}
    />
  );
};

export const TestDiffInspectorInitializer: React.FC = () => {
  const { insert } = useSchemaInitializer();
  const itemConfig = useSchemaInitializerItem();
  return (
    <SchemaInitializerItem
      {...itemConfig}
      icon={<DiffOutlined />}
      onClick={() => {
        insert({
          type: 'void',
          'x-settings': 'blockSettings:testDiffInspector',
          'x-decorator': 'BlockItem',
          'x-decorator-props': { name: 'testDiffInspector' },
          'x-component': 'TestDiffInspectorBlock',
          'x-component-props': {},
        });
      }}
    />
  );
};
