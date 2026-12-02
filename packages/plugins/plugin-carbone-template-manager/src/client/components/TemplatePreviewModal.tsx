/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useMemo } from 'react';
import { Button, Modal, message } from 'antd';
import { attachmentFileTypes } from '@nocobase/client';
import { useApp } from '@nocobase/client-v2';
import { filePreviewTypes } from '@nocobase/plugin-file-manager/client-v2';
import { useCarboneTranslation } from '../locale';
import { buildCarbonePreviewFile, triggerBlobDownload } from '../../shared/preview';

interface Props {
  open: boolean;
  onClose: () => void;
  url: string;
  filename: string;
}

export const TemplatePreviewModal: React.FC<Props> = ({ open, onClose, url, filename }) => {
  const { t } = useCarboneTranslation();
  const api = useApp().apiClient;
  const file = useMemo(() => buildCarbonePreviewFile({ url, filename }), [url, filename]);

  const downloadViaApi = useCallback(async () => {
    if (!url) return;
    if (url.startsWith('blob:')) {
      triggerBlobDownload(url, filename);
      return;
    }
    try {
      const requestUrl = url.replace(/^\/api\//, '');
      const res: { data?: Blob } = await api.request({ url: requestUrl, method: 'get', responseType: 'blob' });
      const rawBlob =
        res.data instanceof Blob ? res.data : new Blob(res.data ? [res.data] : [], { type: file.mimetype });
      const objectUrl = URL.createObjectURL(rawBlob);
      triggerBlobDownload(objectUrl, filename);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      message.error(t('Download'));
    }
  }, [api, file.mimetype, filename, t, url]);

  if (!open) return null;

  const attachmentPreviewer = attachmentFileTypes?.getTypeByFile?.(file)?.Previewer as
    | React.ComponentType<{
        index: number;
        list: unknown[];
        onSwitchIndex: (nextIndex: number | null) => void;
      }>
    | undefined;
  if (attachmentPreviewer) {
    const PreviewerComponent = attachmentPreviewer;
    return (
      <PreviewerComponent
        index={0}
        list={[file]}
        onSwitchIndex={(nextIndex: number | null) => {
          if (nextIndex == null || nextIndex !== 0) onClose();
        }}
      />
    );
  }

  const PreviewerComponent = filePreviewTypes?.getTypeByFile?.(file)?.Previewer;
  if (PreviewerComponent) {
    return (
      <PreviewerComponent
        open={open}
        onOpenChange={(nextOpen: boolean) => {
          if (!nextOpen) onClose();
        }}
        onClose={onClose}
        file={file}
        index={0}
        list={[file]}
        onSwitchIndex={(nextIndex: number | null) => {
          if (nextIndex == null || nextIndex !== 0) onClose();
        }}
        onDownload={() => {
          downloadViaApi();
        }}
      />
    );
  }

  return (
    <Modal open={open} title={filename || t('Preview')} width="90%" footer={null} onCancel={onClose} destroyOnClose>
      <div
        style={{
          width: '100%',
          height: '80vh',
          padding: 40,
          textAlign: 'center',
          backgroundColor: '#fafafa',
          border: '1px dashed #d9d9d9',
          borderRadius: 8,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
        }}
      >
        <div style={{ fontSize: 16, color: '#595959' }}>
          {t('This format cannot be previewed inline. Please use the Download button to view the file.')}
        </div>
        <Button type="link" onClick={downloadViaApi}>
          {t('Download')} — {filename}
        </Button>
      </div>
    </Modal>
  );
};

export default TemplatePreviewModal;
