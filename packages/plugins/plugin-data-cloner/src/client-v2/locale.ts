// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from 'react-i18next';

export const NAMESPACE = 'plugin-data-cloner';

export function useDataClonerTranslation() {
  const { t } = useTranslation([NAMESPACE, 'client']);
  return t;
}

export function extractApiErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const maybeResponse = (
      error as {
        response?: { data?: { errors?: Array<{ message?: string }>; message?: string } };
        message?: string;
      }
    ).response;
    const apiErr = maybeResponse?.data?.errors?.[0]?.message || maybeResponse?.data?.message;
    if (typeof apiErr === 'string' && apiErr.trim().length > 0) {
      return apiErr;
    }
    const directMessage = (error as { message?: unknown }).message;
    if (typeof directMessage === 'string' && directMessage.trim().length > 0) {
      return directMessage;
    }
  }
  return fallback;
}
