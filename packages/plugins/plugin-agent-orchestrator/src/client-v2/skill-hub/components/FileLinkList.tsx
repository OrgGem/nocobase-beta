/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Button, message, Space, Typography } from 'antd';
import { PaperClipOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { useT } from '../locale';

export interface FileLinkItem {
  name: string;
}

export const FileLinkList: React.FC<{ execId: string | number; files: FileLinkItem[] }> = ({ execId, files }) => {
  const api = useApp().apiClient;
  const t = useT();
  async function download(filename: string) {
    try {
      const { data } = await api.request<Blob>({
        url: 'skillHub:download',
        params: { execId, filename },
        responseType: 'blob',
        skipNotify: true,
      });
      const url = URL.createObjectURL(data);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      try {
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      message.error(t('Could not download {{filename}}', { filename }));
    }
  }
  if (!Array.isArray(files) || files.length === 0) {
    return <Typography.Text type="secondary">-</Typography.Text>;
  }
  return (
    <Space direction="vertical" size={2} style={{ width: '100%' }}>
      {files.map(({ name }) => (
        <Button
          key={name}
          type="link"
          size="small"
          icon={<PaperClipOutlined aria-hidden />}
          onClick={() => download(name)}
        >
          {name}
        </Button>
      ))}
    </Space>
  );
};
