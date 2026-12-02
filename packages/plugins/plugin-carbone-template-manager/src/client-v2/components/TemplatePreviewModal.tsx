/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Modal, Spin, message } from 'antd';
import { useApp } from '@nocobase/client-v2';
import { filePreviewTypes } from '@nocobase/plugin-file-manager/client-v2';
import { useCarboneTranslation } from '../locale';
import { buildCarbonePreviewFile, triggerBlobDownload } from '../../shared/preview';

interface Props {
  open: boolean;
  onClose: () => void;
  /** API url (e.g. `/api/carboneTemplates:download/12`) or `blob:` URL. */
  url: string;
  filename: string;
}

const PREVIEWABLE_INLINE = new Set(['.pdf', '.html', '.svg', '.txt', '.csv']);
const PREVIEWABLE_IMAGE = new Set(['.png', '.jpg', '.jpeg']);

/**
 * Preview modal for Carbone templates and versions on client-v2. Delegates to NocoBase's `filePreviewTypes` registry
 * first so `plugin-file-preview-auth` renders Office (.docx/.xlsx/.xls/.pptx), PDF, image, and text files with Bearer
 * authentication; falls back to a local authenticated blob modal when no previewer is registered.
 */
export const TemplatePreviewModal: React.FC<Props> = ({ open, onClose, url, filename }) => {
  const { t } = useCarboneTranslation();
  const app = useApp();
  const api = app.apiClient;
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const file = useMemo(() => buildCarbonePreviewFile({ url, filename }), [url, filename]);
  const PreviewerComponent = open ? filePreviewTypes?.getTypeByFile?.(file)?.Previewer : undefined;
  const hasRegisteredPreviewer = Boolean(PreviewerComponent);

  useEffect(() => {
    if (!open || !url || hasRegisteredPreviewer) return;
    if (url.startsWith('blob:')) {
      setBlobUrl(url);
      setLoading(false);
      return;
    }
    let revoked: string | null = null;
    let cancelled = false;
    setLoading(true);
    const requestUrl = url.replace(/^\/api\//, '');
    api
      .request({ url: requestUrl, method: 'get', responseType: 'blob' })
      .then((res: { data?: Blob }) => {
        if (cancelled) return;
        const rawBlob =
          res.data instanceof Blob ? res.data : new Blob(res.data ? [res.data] : [], { type: file.mimetype });
        const typedBlob = buildCarbonePreviewFile({ url: '', filename, blob: rawBlob }).blob ?? rawBlob;
        const objUrl = URL.createObjectURL(typedBlob);
        revoked = objUrl;
        setBlobUrl(objUrl);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setBlobUrl(null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
      if (revoked) URL.revokeObjectURL(revoked);
      setBlobUrl(null);
    };
  }, [open, url, api, filename, file.mimetype, hasRegisteredPreviewer]);

  const downloadViaApi = useCallback(async () => {
    if (!url) return;
    if (url.startsWith('blob:')) {
      triggerBlobDownload(url, filename);
      return;
    }
    if (blobUrl) {
      triggerBlobDownload(blobUrl, filename);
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
  }, [api, blobUrl, file.mimetype, filename, t, url]);

  if (!open) return null;

  if (PreviewerComponent) {
    return (
      <PreviewerComponent
        open={open}
        file={file}
        index={0}
        list={[file]}
        onOpenChange={(nextOpen: boolean) => {
          if (!nextOpen) onClose();
        }}
        onClose={onClose}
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
    <Modal
      open={open}
      title={filename || t('Preview')}
      width="90%"
      footer={null}
      onCancel={onClose}
      destroyOnClose
      okButtonProps={{ style: { display: 'none' } }}
    >
      <Spin spinning={loading}>
        <div style={{ minHeight: '70vh' }}>
          {blobUrl && PREVIEWABLE_INLINE.has(file.extname) && (
            <iframe
              title="carbone-template-preview"
              src={blobUrl}
              style={{ width: '100%', height: '78vh', border: '1px solid #f0f0f0', borderRadius: 4 }}
            />
          )}
          {blobUrl && PREVIEWABLE_IMAGE.has(file.extname) && (
            <img
              alt="carbone-template-preview"
              src={blobUrl}
              style={{ maxWidth: '100%', maxHeight: '78vh', display: 'block', margin: '0 auto' }}
            />
          )}
          {blobUrl && !PREVIEWABLE_INLINE.has(file.extname) && !PREVIEWABLE_IMAGE.has(file.extname) && (
            <div
              style={{
                height: '70vh',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 16,
                background: '#fafafa',
                border: '1px dashed #d9d9d9',
                borderRadius: 8,
              }}
            >
              <div style={{ fontSize: 16, color: '#595959' }}>
                {t('This format cannot be previewed inline. Please use the Download button to view the file.')}
              </div>
              <Button type="link" onClick={downloadViaApi}>
                {t('Download')} — {filename}
              </Button>
            </div>
          )}
        </div>
      </Spin>
    </Modal>
  );
};

export default TemplatePreviewModal;
