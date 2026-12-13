/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState } from 'react';
import { Segmented, Space } from 'antd';
import { TaskManager } from './TaskManager';
import { WorkflowExecutions } from './WorkflowExecutions';
import { useT } from './utils';

type JobsSectionKey = 'tasks' | 'executions';

export function JobsAndTasksView({ initialSection = 'tasks' }: { initialSection?: JobsSectionKey }) {
  const t = useT();
  const [section, setSection] = useState<JobsSectionKey>(initialSection);

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Segmented<JobsSectionKey>
        aria-label={t('Jobs & Tasks')}
        value={section}
        onChange={(value) => setSection(value)}
        options={[
          { label: t('Async Tasks'), value: 'tasks' },
          { label: t('Workflow Executions'), value: 'executions' },
        ]}
      />

      {section === 'tasks' ? <TaskManager /> : <WorkflowExecutions />}
    </Space>
  );
}
