/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState, useSyncExternalStore } from 'react';
import { Alert, Button, Card, Collapse, Form, Input, Modal, Radio, Space, Tag, Typography } from 'antd';
import type { ToolsUIProperties } from '@nocobase/client-v2';
import { useTranslation } from 'react-i18next';
import {
  BROWSER_ACT_TOOL,
  BROWSER_OPEN_TOOL,
  BROWSER_SEARCH_TOOL,
  type BrowserPageSnapshot,
  type ClientSearchConfig,
} from '../shared/browser-protocol';
import { NS, record } from '../shared/protocol';
import {
  cancelActiveBrowserOperation,
  getBrowserSessionState,
  grantPreApprovedSearch,
  loadClientSearchConfig,
  resetBrowserSandbox,
  resolvePendingSearchConsent,
  saveClientSearchConfig,
  setLiveDrawerOpen,
  setSearchConsentMode,
  subscribeBrowserSession,
} from './browser-session';

function parseSnapshotFromToolCall(toolCall: ToolsUIProperties['toolCall']): BrowserPageSnapshot | null {
  const raw =
    typeof toolCall.content === 'string'
      ? toolCall.content
      : typeof toolCall.result === 'string'
        ? toolCall.result
        : '';
  if (!raw) return null;
  try {
    const parsed = record(JSON.parse(raw));
    if (typeof parsed.ok === 'boolean' && (parsed.view === 'serp' || parsed.view === 'page')) {
      return parsed as unknown as BrowserPageSnapshot;
    }
  } catch {
    // Non-JSON error messages fall through to null.
  }
  return null;
}

export function BrowserSandboxCard({ toolCall, decisions }: ToolsUIProperties) {
  const { t } = useTranslation(NS);
  const session = useSyncExternalStore(subscribeBrowserSession, getBrowserSessionState, getBrowserSessionState);
  const [busy, setBusy] = useState(false);
  const [decisionError, setDecisionError] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [configError, setConfigError] = useState('');
  const [form] = Form.useForm<ClientSearchConfig & { consentMode: 'ask' | 'session' }>();

  const args = record(toolCall.args);
  const needsToolApproval = ['init', 'interrupted', 'waiting'].includes(toolCall.invokeStatus) && !toolCall.auto;
  const isSearchCall = toolCall.name === BROWSER_SEARCH_TOOL;
  const isOpenCall = toolCall.name === BROWSER_OPEN_TOOL;
  const isActCall = toolCall.name === BROWSER_ACT_TOOL;

  const showSearchConsentPrompt =
    isSearchCall && session.pendingConsent !== null && !['done', 'confirmed'].includes(toolCall.invokeStatus);

  const parsedResult = parseSnapshotFromToolCall(toolCall);
  const snapshot = parsedResult ?? (session.running ? session.lastSnapshot : null);

  const cardTitle = isSearchCall
    ? t('Search web in browser sandbox')
    : isOpenCall
      ? t('Open page in browser sandbox')
      : t('Interact with browser sandbox');

  const statusText = showSearchConsentPrompt
    ? t('Awaiting consent')
    : needsToolApproval
      ? t('Pending')
      : toolCall.status === 'error'
        ? t('Failed')
        : ['done', 'confirmed'].includes(toolCall.invokeStatus)
          ? t('Completed')
          : t('Running');

  const statusColor =
    showSearchConsentPrompt || needsToolApproval
      ? 'gold'
      : toolCall.status === 'error'
        ? 'error'
        : ['done', 'confirmed'].includes(toolCall.invokeStatus)
          ? 'success'
          : 'processing';

  const summarySubtitle = isSearchCall
    ? `${t('Query')}: ${String(args.query ?? '')}${args.engine ? ` (${String(args.engine)})` : ''}`
    : isOpenCall
      ? `${t('Target')}: ${String(args.ref ?? args.url ?? '')}`
      : isActCall
        ? `${t('Action')}: ${String(args.action ?? '')}${args.ref ? ` [${String(args.ref)}]` : ''}${
            args.value ? ` "${String(args.value)}"` : ''
          }`
        : '';

  const handleDecision = async (approve: boolean) => {
    setBusy(true);
    setDecisionError(false);
    try {
      if (approve) {
        if (isSearchCall) grantPreApprovedSearch();
        await decisions.approve();
      } else {
        await decisions.reject(t('User declined browser sandbox action'));
      }
    } catch {
      setDecisionError(true);
    } finally {
      setBusy(false);
    }
  };

  const openSettingsModal = () => {
    const current = loadClientSearchConfig();
    setConfigError('');
    form.setFieldsValue({
      googleApiKey: current.googleApiKey ?? '',
      googleCx: current.googleCx ?? '',
      customSearchUrl: current.customSearchUrl ?? '',
      consentMode: session.consentMode,
    });
    setSettingsOpen(true);
  };

  const handleSaveSettings = async () => {
    try {
      const values = await form.validateFields();
      saveClientSearchConfig({
        googleApiKey: values.googleApiKey,
        googleCx: values.googleCx,
        customSearchUrl: values.customSearchUrl,
      });
      setSearchConsentMode(values.consentMode);
      setConfigError('');
      setSettingsOpen(false);
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : t('Invalid browser sandbox URL'));
    }
  };

  return (
    <>
      <Card
        size="small"
        title={
          <Space wrap>
            <span>{cardTitle}</span>
            <Tag color={statusColor}>{statusText}</Tag>
          </Space>
        }
        extra={
          <Space size={4}>
            <Button size="small" onClick={() => setLiveDrawerOpen(true)}>
              {t('Live View')}
            </Button>
            <Button size="small" onClick={openSettingsModal}>
              {t('Search settings')}
            </Button>
          </Space>
        }
      >
        {summarySubtitle && (
          <Typography.Paragraph ellipsis={{ rows: 2 }} style={{ marginBottom: 8 }}>
            {summarySubtitle}
          </Typography.Paragraph>
        )}

        {showSearchConsentPrompt && session.pendingConsent && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 8 }}
            message={t('Allow AI Employee to search directly from your browser?')}
            description={
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                <Typography.Text type="secondary">
                  {t('Search requests are sent directly from your browser sandbox (no backend search).')} —{' '}
                  <strong>{session.pendingConsent.query}</strong> ({session.pendingConsent.engine})
                </Typography.Text>
                <Space wrap>
                  <Button size="small" type="primary" onClick={() => resolvePendingSearchConsent('session')}>
                    {t('Allow in this session')}
                  </Button>
                  <Button size="small" onClick={() => resolvePendingSearchConsent('once')}>
                    {t('Allow once')}
                  </Button>
                  <Button size="small" danger onClick={() => resolvePendingSearchConsent('reject')}>
                    {t('Decline')}
                  </Button>
                </Space>
              </Space>
            }
          />
        )}

        {needsToolApproval && (
          <Space wrap style={{ marginBottom: 8 }}>
            <Button size="small" type="primary" loading={busy} onClick={() => handleDecision(true)}>
              {t('Approve')}
            </Button>
            <Button size="small" disabled={busy} onClick={() => handleDecision(false)}>
              {t('Reject')}
            </Button>
          </Space>
        )}

        {decisionError && (
          <Alert type="error" showIcon style={{ marginBottom: 8 }} message={t('Failed to submit tool decision')} />
        )}

        {snapshot && (
          <Collapse
            size="small"
            items={[
              {
                key: 'details',
                label:
                  snapshot.view === 'serp'
                    ? `${t('Search results')} (${snapshot.results.length})`
                    : `${snapshot.title || snapshot.url}`,
                children: (
                  <Space direction="vertical" size={6} style={{ width: '100%' }}>
                    {snapshot.corsNotice && <Alert type="info" showIcon message={snapshot.corsNotice} />}
                    {snapshot.error && <Alert type="error" showIcon message={snapshot.error} />}
                    {snapshot.view === 'serp' && snapshot.results.length > 0 && (
                      <div style={{ maxHeight: 220, overflow: 'auto' }}>
                        {snapshot.results.slice(0, 6).map((item) => (
                          <div key={item.ref} style={{ marginBottom: 6 }}>
                            <Tag color="blue">{item.ref}</Tag>
                            <Typography.Link href={item.url} target="_blank" rel="noopener noreferrer">
                              {item.title}
                            </Typography.Link>{' '}
                            <Typography.Text type="secondary">({item.source})</Typography.Text>
                          </div>
                        ))}
                      </div>
                    )}
                    {snapshot.view === 'page' && snapshot.summary && (
                      <pre
                        style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto', margin: 0, fontSize: 12 }}
                      >
                        {snapshot.summary.slice(0, 800)}
                      </pre>
                    )}
                    {snapshot.extracted !== undefined && (
                      <pre
                        style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto', margin: 0, fontSize: 12 }}
                      >
                        {JSON.stringify(snapshot.extracted, null, 2)}
                      </pre>
                    )}
                  </Space>
                ),
              },
            ]}
          />
        )}

        {(session.running || session.active) && (
          <Space wrap style={{ marginTop: 8 }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {session.frameState.step}
              {session.pinnedSnippets.length > 0 ? ` · ${t('Pinned')}: ${session.pinnedSnippets.length}` : ''}
            </Typography.Text>
            {session.running && (
              <Button size="small" onClick={cancelActiveBrowserOperation}>
                {t('Cancel')}
              </Button>
            )}
            {session.active && !session.running && (
              <Button size="small" onClick={resetBrowserSandbox}>
                {t('Reset browser sandbox')}
              </Button>
            )}
          </Space>
        )}
      </Card>

      <Modal
        title={t('Browser sandbox search settings')}
        open={settingsOpen}
        onOk={handleSaveSettings}
        onCancel={() => setSettingsOpen(false)}
        okText={t('Save')}
        cancelText={t('Cancel')}
      >
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 12 }}
          message={t(
            'Works out of the box with NO API key required (DuckDuckGo Instant, Wikipedia VI/EN, Wikidata Official Sites, GitHub, npm, StackOverflow, HackerNews, OpenAlex).',
          )}
        />
        {configError && <Alert type="error" showIcon style={{ marginBottom: 12 }} message={configError} />}
        <Form form={form} layout="vertical">
          <Form.Item name="consentMode" label={t('Search consent policy')}>
            <Radio.Group>
              <Radio value="ask">{t('Ask before first search')}</Radio>
              <Radio value="session">{t('Allow automatically in this session')}</Radio>
            </Radio.Group>
          </Form.Item>
          <Collapse
            size="small"
            items={[
              {
                key: 'advanced',
                label: t('Advanced custom endpoints (optional — no API key needed by default)'),
                children: (
                  <>
                    <Form.Item
                      name="customSearchUrl"
                      label={t('Custom CORS HTTPS Search URL (optional)')}
                      extra={t('Example: https://searx.example.com/search?format=json&q={query}')}
                    >
                      <Input aria-label={t('Custom CORS HTTPS Search URL (optional)')} placeholder="https://..." />
                    </Form.Item>
                    <Form.Item
                      name="googleApiKey"
                      label={t('Google Programmable Search API Key (optional)')}
                      extra={t('Used for direct client calls to customsearch.googleapis.com')}
                    >
                      <Input.Password
                        autoComplete="off"
                        aria-label={t('Google Programmable Search API Key (optional)')}
                        placeholder="AIza..."
                      />
                    </Form.Item>
                    <Form.Item name="googleCx" label={t('Google Search Engine ID / cx (optional)')}>
                      <Input
                        aria-label={t('Google Search Engine ID / cx (optional)')}
                        placeholder="e.g. a1b2c3d4e5..."
                      />
                    </Form.Item>
                  </>
                ),
              },
            ]}
          />
        </Form>
      </Modal>
    </>
  );
}
