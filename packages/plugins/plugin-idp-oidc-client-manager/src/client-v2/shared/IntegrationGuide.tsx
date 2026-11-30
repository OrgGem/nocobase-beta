// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Alert, Descriptions, Divider, Modal, Space, Tabs, Tag, Typography } from 'antd';
import type { ClientRecord } from './OidcClientsPage';

export type GuideProviderInfo = {
  defaultProvider?: 'builtin' | 'custom';
  providers?: Partial<Record<'builtin' | 'custom', GuideProviderInfo>>;
  issuer?: string;
  discoveryUrl?: string;
  supportedScopes?: string[];
};

type Props = {
  client: ClientRecord | null;
  provider: GuideProviderInfo;
  t: (key: string) => string;
  onClose: () => void;
};

export type IntegrationValues = {
  issuer: string;
  discoveryUrl: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  resource: string;
  redirectUri: string;
  scope: string;
  authorizationUrl: string;
};

function withTrailingSlash(value: string) {
  return value.endsWith('/') ? value : `${value}/`;
}

function dynamicLoopbackExample(uri: string) {
  try {
    const url = new URL(uri);
    if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) url.port = '49152';
    return url.toString();
  } catch {
    return uri;
  }
}

function callbackPath(uri: string) {
  try {
    return new URL(uri).pathname;
  } catch {
    return '/signin-oidc';
  }
}

export function buildIntegrationValues(client: ClientRecord, provider: GuideProviderInfo): IntegrationValues {
  const issuer = (provider.issuer || '<issuer>').replace(/\/$/, '');
  const discoveryUrl = provider.discoveryUrl || `${issuer}/.well-known/openid-configuration`;
  const authorizationEndpoint = `${issuer}/idpOAuth/authorize`;
  const tokenEndpoint = `${issuer}/idpOAuth/token`;
  const resource = withTrailingSlash(issuer);
  const configuredRedirect = client.redirectUris[0] || '<callback-url>';
  const redirectUri = client.allowDynamicLoopbackPort ? dynamicLoopbackExample(configuredRedirect) : configuredRedirect;
  const scope = client.scopes.join(' ');
  const params = new URLSearchParams({
    client_id: client.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope,
    code_challenge: '<pkce-code-challenge>',
    code_challenge_method: 'S256',
    state: '<random-state>',
    nonce: '<random-nonce>',
  });
  if (client.scopes.includes('offline_access')) params.set('prompt', 'consent');
  params.set('resource', resource);
  return {
    issuer,
    discoveryUrl,
    authorizationEndpoint,
    tokenEndpoint,
    resource,
    redirectUri,
    scope,
    authorizationUrl: `${authorizationEndpoint}?${params.toString()}`,
  };
}

function CodeBlock({ value }: { value: string }) {
  return (
    <Typography.Paragraph copyable={{ text: value }}>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: 12, background: '#f5f5f5' }}>
        {value}
      </pre>
    </Typography.Paragraph>
  );
}

export function IntegrationGuide({ client, provider, t, onClose }: Props) {
  if (client?.provider === 'custom') return <CustomGuide client={client} provider={provider} t={t} onClose={onClose} />;
  if (!client) return null;
  const values = buildIntegrationValues(client, provider);
  const tokenBody = [
    'grant_type=authorization_code',
    `client_id=${encodeURIComponent(client.clientId)}`,
    'code=<authorization-code>',
    `redirect_uri=${encodeURIComponent(values.redirectUri)}`,
    'code_verifier=<original-pkce-code-verifier>',
    `resource=${encodeURIComponent(values.resource)}`,
  ].join('&\n');
  const rawTokenRequest = `POST ${values.tokenEndpoint}\nContent-Type: application/x-www-form-urlencoded\n\n${tokenBody}`;
  const authorizationCodeNodeConfig = `const oidc = {
  issuer: '${values.issuer}',
  discoveryUrl: '${values.discoveryUrl}',
  clientId: '${client.clientId}',
  redirectUri: '${values.redirectUri}',
  scope: '${values.scope}',
  resource: '${values.resource}',
};

// For every login, generate new state, nonce, code_verifier and S256 code_challenge.
// Exchange the callback code with the SAME redirectUri and original code_verifier.`;
  const authorizationCodeDotnetConfig = `.AddOpenIdConnect("NocoBase", options =>
{
    options.Authority = "${values.issuer}";
    options.ClientId = "${client.clientId}";
    options.ResponseType = "code";
    options.UsePkce = true;
    options.SaveTokens = true;
    options.GetClaimsFromUserInfoEndpoint = false;
    options.CallbackPath = "${callbackPath(values.redirectUri)}";
    options.Scope.Clear();${client.scopes.map((scope) => `\n    options.Scope.Add("${scope}");`).join('')}
    options.Events.OnRedirectToIdentityProvider = context =>
    {
        context.ProtocolMessage.SetParameter("resource", "${values.resource}");${
          client.scopes.includes('offline_access') ? '\n        context.ProtocolMessage.Prompt = "consent";' : ''
        }
        return Task.CompletedTask;
    };
    options.Events.OnAuthorizationCodeReceived = context =>
    {
        context.TokenEndpointRequest!.SetParameter("resource", "${values.resource}");
        return Task.CompletedTask;
    };
});`;

  return (
    <Modal title={`${t('Integration guide')}: ${client.name}`} open width={960} footer={null} onCancel={onClose}>
      <Tabs
        items={[
          {
            key: 'overview',
            label: t('Overview'),
            children: (
              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                <Alert
                  type={client.enabled ? 'info' : 'warning'}
                  showIcon
                  message={
                    client.enabled ? t('Use these values in the external application.') : t('This client is disabled.')
                  }
                />
                <Descriptions bordered size="small" column={1}>
                  <Descriptions.Item label={t('Client type')}>{t('Public')}</Descriptions.Item>
                  <Descriptions.Item label={t('Client ID')}>
                    <Typography.Text copyable>{client.clientId}</Typography.Text>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('Grant types')}>
                    <Tag>authorization_code</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('Issuer')}>
                    <Typography.Text copyable>{values.issuer}</Typography.Text>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('Discovery URL')}>
                    <Typography.Text copyable>{values.discoveryUrl}</Typography.Text>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('API resource')}>
                    <Typography.Text copyable>{values.resource}</Typography.Text>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('Callback URL')}>
                    <Typography.Text copyable>{values.redirectUri}</Typography.Text>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('Scopes')}>
                    {client.scopes.map((scope) => (
                      <Tag key={scope}>{scope}</Tag>
                    ))}
                  </Descriptions.Item>
                </Descriptions>
                <Alert
                  type="warning"
                  showIcon
                  message={t('Important requirements')}
                  description={
                    <ul>
                      <li>{t('Use Authorization Code flow with PKCE S256.')}</li>
                      <li>{t('Generate new state, nonce and PKCE values for every login.')}</li>
                      <li>{t('Do not send a client secret for this public client.')}</li>
                      {client.scopes.includes('offline_access') ? (
                        <li>{t('Send prompt=consent or offline_access will be removed.')}</li>
                      ) : null}
                      <li>{t('Send the API resource in authorization, code exchange and refresh requests.')}</li>
                      <li>{t('Use the validated ID token for identity. API access tokens cannot call UserInfo.')}</li>
                      <li>{t('The api scope is required only when calling NocoBase APIs.')}</li>
                      <li>{t('Do not use NocoBase email_verified claims to automatically link existing accounts.')}</li>
                      <li>{t('Use access_token, not id_token, to call collection and model APIs.')}</li>
                    </ul>
                  }
                />
                <Divider>{t('Authorization URL template')}</Divider>
                <CodeBlock value={values.authorizationUrl} />
              </Space>
            ),
          },
          {
            key: 'node',
            label: 'Node.js',
            children: (
              <>
                <Alert type="info" showIcon message={t('Use a standards-compliant OIDC library and discovery.')} />
                <CodeBlock value={authorizationCodeNodeConfig} />
              </>
            ),
          },
          { key: 'dotnet', label: 'ASP.NET Core', children: <CodeBlock value={authorizationCodeDotnetConfig} /> },
          {
            key: 'http',
            label: t('Raw HTTP'),
            children: (
              <>
                <CodeBlock value={values.authorizationUrl} />
                <CodeBlock value={rawTokenRequest} />
              </>
            ),
          },
          {
            key: 'troubleshooting',
            label: t('Troubleshooting'),
            children: (
              <ul>
                {client.scopes.includes('offline_access') ? (
                  <li>
                    {t('No refresh token: include offline_access and prompt=consent in the authorization request.')}
                  </li>
                ) : null}
                {client.scopes.includes('api') ? (
                  <li>
                    {t('Opaque access token or API 401: include scope api and the exact API resource parameter.')}
                  </li>
                ) : null}
                <li>
                  {t(
                    'invalid_redirect_uri: scheme, host, path and query must match; only an enabled native loopback port may vary.',
                  )}
                </li>
                <li>{t('invalid_client: public clients must not send a secret.')}</li>
                <li>{t('PKCE failure: reuse the original code_verifier and do not regenerate it in the callback.')}</li>
              </ul>
            ),
          },
        ]}
      />
    </Modal>
  );
}

export default IntegrationGuide;

function CustomGuide({ client, provider, t, onClose }: Props) {
  const issuer = provider.issuer || '';
  return (
    <Modal open={Boolean(client)} title={t('Integration guide')} onCancel={onClose} footer={null} width={760}>
      <Space direction="vertical" style={{ width: '100%' }}>
        <Descriptions
          column={1}
          bordered
          items={[
            { key: 'issuer', label: t('Issuer'), children: <Typography.Text copyable>{issuer}</Typography.Text> },
            {
              key: 'discovery',
              label: t('Discovery URL'),
              children: <Typography.Text copyable>{`${issuer}/.well-known/openid-configuration`}</Typography.Text>,
            },
            {
              key: 'id',
              label: t('Client ID'),
              children: <Typography.Text copyable>{client.clientId}</Typography.Text>,
            },
            { key: 'method', label: t('Token endpoint authentication'), children: client.tokenEndpointAuthMethod },
            { key: 'callback', label: t('Callback URLs'), children: client.redirectUris.join('\n') },
            { key: 'scopes', label: t('Scopes'), children: client.scopes.join(' ') },
            { key: 'userinfo', label: t('UserInfo'), children: `${issuer}/userinfo` },
            { key: 'logout', label: t('Logout endpoint'), children: `${issuer}/logout` },
          ]}
        />
        <Alert
          type="info"
          showIcon
          message={t('Use Authorization Code flow with PKCE S256.')}
          description={t('Use discovery and UserInfo. Do not send an API resource parameter.')}
        />
        <Typography.Paragraph>
          {t(
            client.clientType === 'public'
              ? 'Do not send a client secret for this public client.'
              : 'Keep the client secret only on the backend.',
          )}
        </Typography.Paragraph>
        <Typography.Paragraph>{t('Generate new state, nonce and PKCE values for every login.')}</Typography.Paragraph>
        <Typography.Paragraph>
          {t('Request offline_access with prompt=consent. Replace the stored refresh token after every refresh.')}
        </Typography.Paragraph>
        <Typography.Paragraph>
          {t('For logout, send id_token_hint, a registered post_logout_redirect_uri and state to the logout endpoint.')}
        </Typography.Paragraph>
        <Typography.Paragraph>
          {t('Identify users by issuer and subject. Email addresses are not verified by this provider.')}
        </Typography.Paragraph>
      </Space>
    </Modal>
  );
}
