// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { CorrelationTracePanel } from '../CorrelationTracePanel';
import { useCurrentInstance } from '../context/InstanceContext';

export const QueueItemTracePanel: React.FC<{ itemId: number; onCloseDrawer?: () => void }> = ({
  itemId,
  onCloseDrawer,
}) => {
  const { instanceId, folderId, folderKey, folderPath, folderReady } = useCurrentInstance();
  return (
    <CorrelationTracePanel
      target={{ kind: 'queueItem', id: itemId }}
      instanceId={instanceId}
      folderId={folderId}
      folderKey={folderKey}
      folderPath={folderPath}
      folderReady={folderReady}
      onCloseDrawer={onCloseDrawer}
    />
  );
};
