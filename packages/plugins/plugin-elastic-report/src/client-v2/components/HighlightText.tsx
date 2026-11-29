/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { HIGHLIGHT_POST_TAG, HIGHLIGHT_PRE_TAG } from '../../shared/constants';
import React from 'react';

export interface HighlightTextProps {
  text: string;
}

/**
 * Safely render Elasticsearch highlight snippets with semantic `<mark>` tags
 * without ever invoking `dangerouslySetInnerHTML`.
 */
export const HighlightText: React.FC<HighlightTextProps> = ({ text }) => {
  if (!text || !text.includes(HIGHLIGHT_PRE_TAG)) {
    return <>{text}</>;
  }

  const segments: React.ReactNode[] = [];
  let cursor = 0;
  let keyIdx = 0;

  while (cursor < text.length) {
    const startIdx = text.indexOf(HIGHLIGHT_PRE_TAG, cursor);
    if (startIdx === -1) {
      segments.push(text.slice(cursor));
      break;
    }
    if (startIdx > cursor) {
      segments.push(text.slice(cursor, startIdx));
    }
    const contentStart = startIdx + HIGHLIGHT_PRE_TAG.length;
    const endIdx = text.indexOf(HIGHLIGHT_POST_TAG, contentStart);
    if (endIdx === -1) {
      segments.push(text.slice(contentStart));
      break;
    }
    segments.push(<mark key={`hl-${keyIdx++}`}>{text.slice(contentStart, endIdx)}</mark>);
    cursor = endIdx + HIGHLIGHT_POST_TAG.length;
  }

  return <>{segments}</>;
};
