// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from 'react';

type Page<T> = { rows: T[]; total: number; active: boolean };
const interval = 3000;

export function usePagedPolling<T>(
  load: (page: number, pageSize: number) => Promise<Page<T>>,
  onError: (error: unknown) => void,
  enabled = true,
) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ page: number; rows: T[]; total: number }>({ page: 1, rows: [], total: 0 });
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  const pageSize = 20;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { rows, total, active } = await load(page, pageSize);
        if (cancelled) return;
        const lastPage = Math.max(1, Math.ceil(total / pageSize));
        if (page > lastPage) {
          setPage(lastPage);
          return;
        }
        setResult({ page, rows, total });
        retries = 0;
        if (active) timer = setTimeout(poll, interval);
      } catch (error) {
        if (cancelled) return;
        if (!retries) onError(error);
        timer = setTimeout(poll, Math.min(interval * 2 ** retries++, 30000));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    setLoading(true);
    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [load, enabled, page, revision, onError]);

  return {
    rows: result.page === page ? result.rows : [],
    pagination: { current: page, pageSize, total: result.total, onChange: setPage, showSizeChanger: false },
    loading,
    refresh,
  };
}
