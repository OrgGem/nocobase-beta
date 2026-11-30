// SPDX-License-Identifier: Apache-2.0
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Space, Spin, Typography } from 'antd';
import { useApp } from '@nocobase/client-v2';
import { useFlowEngine } from '@nocobase/flow-engine';
import { useNavigate, useParams } from 'react-router-dom';

export default function InteractionPage() {
  const app = useApp();
  const engine = useFlowEngine();
  const t = useCallback((key: string) => engine.context.t(key, { ns: 'plugin-idp-oidc-provider' }), [engine]);
  return <InteractionView api={app.apiClient} appName={app.name} t={t} />;
}

export type InteractionApi = {
  auth: { getToken(): string; getAuthenticator(): string; setToken(token: string): void };
  request(options: Record<string, unknown>): Promise<{ data: unknown }>;
};

export function InteractionView({
  api,
  appName,
  t,
}: {
  api: InteractionApi;
  appName: string;
  t: (key: string) => string;
}) {
  const { uid } = useParams<{ uid: string }>();
  const navigate = useNavigate();
  const [data, setData] = useState<{ prompt?: string; clientName?: string; scopes?: string }>({});
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const started = useRef<string>();
  const run = useCallback(
    async (action?: string) => {
      setBusy(true);
      setFailed(false);
      try {
        if (!uid) throw new Error('Missing interaction');
        const token = api.auth.getToken();
        const response = await api.request({
          url: `${
            appName === 'main' ? '' : `__app/${encodeURIComponent(appName)}/`
          }oidc/interaction/${encodeURIComponent(uid)}`,
          method: action ? 'post' : 'get',
          withCredentials: true,
          skipNotify: true,
          headers: {
            'X-OIDC-Interaction': '1',
            ...(token
              ? { Authorization: `Bearer ${token}`, 'X-Authenticator': api.auth.getAuthenticator() || 'basic' }
              : {}),
          },
          data: action ? { action } : undefined,
        });
        const result = response.data as {
          prompt?: string;
          clientName?: string;
          scopes?: string;
          redirectTo?: string;
          reauthenticate?: boolean;
        };
        if (result.redirectTo) {
          window.location.replace(result.redirectTo);
          return;
        }
        if (result.prompt === 'login' && (!token || result.reauthenticate)) {
          if (result.reauthenticate) api.auth.setToken('');
          navigate(`/signin?redirect=${encodeURIComponent(`/oidc-provider/interaction/${uid}`)}`, { replace: true });
          return;
        }
        if (result.prompt === 'login' && !action) {
          await run('login');
          return;
        }
        setData(result);
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    },
    [api, appName, uid, navigate],
  );
  useEffect(() => {
    if (started.current === uid) return;
    started.current = uid;
    run();
  }, [run, uid]);
  return (
    <main style={{ maxWidth: 560, margin: '48px auto', padding: 24 }}>
      <Card title={t('Authorize application')}>
        {busy ? (
          <Spin aria-label={t('Loading')} />
        ) : failed ? (
          <Alert
            type="error"
            showIcon
            message={t('Authorization failed. Start sign-in again from your application.')}
          />
        ) : (
          <Space direction="vertical">
            <Typography.Text>{data.clientName}</Typography.Text>
            <Typography.Paragraph>
              {t('Requested permissions')}: {data.scopes}
            </Typography.Paragraph>
            <Space>
              <Button type="primary" onClick={() => run(data.prompt === 'consent' ? 'consent' : 'login')}>
                {t('Continue')}
              </Button>
              <Button onClick={() => run('cancel')}>{t('Cancel')}</Button>
            </Space>
          </Space>
        )}
      </Card>
    </main>
  );
}
