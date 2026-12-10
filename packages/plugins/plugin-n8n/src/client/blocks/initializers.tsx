// SPDX-License-Identifier: Apache-2.0

import { DashboardOutlined, PartitionOutlined } from '@ant-design/icons';
import { SchemaInitializerItem, useSchemaInitializer, useSchemaInitializerItem } from '@nocobase/client';
import React from 'react';

export const N8nOperationsOverviewInitializer: React.FC = () => {
  const { insert } = useSchemaInitializer();
  const itemConfig = useSchemaInitializerItem();
  return (
    <SchemaInitializerItem
      {...itemConfig}
      icon={<DashboardOutlined />}
      onClick={() => {
        insert({
          type: 'void',
          'x-settings': 'blockSettings:n8nOperationsOverview',
          'x-decorator': 'BlockItem',
          'x-decorator-props': { name: 'n8nOperationsOverview' },
          'x-component': 'N8nOperationsOverviewBlock',
          'x-component-props': { defaultTab: 'dashboard', showStatusBar: true },
        });
      }}
    />
  );
};

export const N8nWorkflowViewerInitializer: React.FC = () => {
  const { insert } = useSchemaInitializer();
  const itemConfig = useSchemaInitializerItem();
  return (
    <SchemaInitializerItem
      {...itemConfig}
      icon={<PartitionOutlined />}
      onClick={() => {
        insert({
          type: 'void',
          'x-settings': 'blockSettings:n8nWorkflowViewer',
          'x-decorator': 'BlockItem',
          'x-decorator-props': { name: 'n8nWorkflowViewer' },
          'x-component': 'N8nWorkflowViewerBlock',
          'x-component-props': { defaultMode: 'embed', height: 500 },
        });
      }}
    />
  );
};
