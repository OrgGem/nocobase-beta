/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Collapse,
  Input,
  InputNumber,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';
import {
  buildFilterVrlCondition,
  createS3SinkPreset,
  PIPELINE_LOG_LEVELS,
  PipelineFilterSpec,
  PipelineLogLevel,
  PipelineSinkSpec,
  PipelineSinkType,
  PipelineSourceSpec,
  PipelineSourceType,
  PipelineSpec,
} from './pipeline';

function splitLines(raw: string): string[] {
  return raw
    .split(/[\r\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function joinLines(items?: string[]): string {
  return Array.isArray(items) ? items.join('\n') : '';
}

function formatKeyValueLines(record?: Record<string, string>): string {
  if (!record) return '';
  return Object.entries(record)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseKeyValueLines(raw: string): Record<string, string> | undefined {
  const entries: Array<[string, string]> = [];
  for (const line of splitLines(raw)) {
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (key) entries.push([key, val]);
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

// Preserves raw draft text (newlines, spaces, trailing delimiters) while focused so typing Enter or commas never jumps.
function LinesTextArea({
  value,
  onChange,
  rows = 2,
  disabled,
  placeholder,
  ariaLabel,
}: {
  value?: string[];
  onChange: (items: string[]) => void;
  rows?: number;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(() => joinLines(value));
  const focusedRef = useRef(false);
  const serialized = joinLines(value);

  useEffect(() => {
    if (!focusedRef.current) {
      setText(serialized);
    }
  }, [serialized]);

  return (
    <Input.TextArea
      rows={rows}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      value={text}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onBlur={() => {
        focusedRef.current = false;
        const parsed = splitLines(text);
        setText(joinLines(parsed));
        onChange(parsed);
      }}
      onChange={(e) => {
        const nextText = e.target.value;
        setText(nextText);
        onChange(splitLines(nextText));
      }}
    />
  );
}

function KeyValueTextArea({
  value,
  onChange,
  disabled,
  placeholder,
  ariaLabel,
}: {
  value?: Record<string, string>;
  onChange: (next: Record<string, string> | undefined) => void;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(() => formatKeyValueLines(value));
  const focusedRef = useRef(false);
  const serialized = formatKeyValueLines(value);

  useEffect(() => {
    if (!focusedRef.current) {
      setText(serialized);
    }
  }, [serialized]);

  return (
    <Input.TextArea
      rows={2}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      value={text}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onBlur={() => {
        focusedRef.current = false;
        const parsed = parseKeyValueLines(text);
        setText(formatKeyValueLines(parsed));
        onChange(parsed);
      }}
      onChange={(e) => {
        const nextText = e.target.value;
        setText(nextText);
        onChange(parseKeyValueLines(nextText));
      }}
    />
  );
}

function nextComponentId(prefix: string, existing: string[]): string {
  const taken = new Set(existing);
  if (!taken.has(prefix)) return prefix;
  let idx = 2;
  while (taken.has(`${prefix}_${idx}`)) idx += 1;
  return `${prefix}_${idx}`;
}

export interface PipelineBuilderProps {
  spec: PipelineSpec;
  environment?: string;
  disabled?: boolean;
  onChange: (next: PipelineSpec) => void;
}

export function PipelineBuilder({
  spec,
  environment = 'production',
  disabled = false,
  onChange,
}: PipelineBuilderProps) {
  const { t } = useTranslation('plugin-vector-manager');

  const extraSourceIds = Object.keys(spec.extraSources || {});
  const extraTransformIds = Object.keys(spec.extraTransforms || {});
  const extraSinkIds = Object.keys(spec.extraSinks || {});
  const preservedAdvancedBlocks = [
    ...Object.keys(spec.extraTopLevel || {}),
    ...Object.keys(spec.extraSecrets || {}).map((id) => `secret.${id}`),
    ...extraSourceIds.map((id) => `sources.${id}`),
    ...extraTransformIds.map((id) => `transforms.${id}`),
    ...extraSinkIds.map((id) => `sinks.${id}`),
  ];

  const allIds = [
    ...spec.sources.map((s) => s.id),
    ...(spec.filters || []).map((f) => f.id),
    ...spec.sinks.map((s) => s.id),
    ...extraSourceIds,
    ...extraTransformIds,
    ...extraSinkIds,
  ];

  const enabledSourceOptions = [
    ...spec.sources.filter((s) => s.enabled).map((s) => ({ value: s.id, label: `${s.id} (${s.type})` })),
    ...extraSourceIds.map((id) => ({ value: id, label: `${id} (custom)` })),
  ];

  const sinkInputOptions = [
    { value: 'log_envelope', label: t('All normalized logs (log_envelope)') },
    ...(spec.filters || [])
      .filter((f) => f.enabled)
      .map((f) => ({
        value: f.id,
        label: f.name ? `${f.name} (${f.id})` : f.id,
      })),
    ...extraTransformIds.map((id) => ({ value: id, label: `${id} (custom transform)` })),
  ];

  function updateSource(index: number, patch: Partial<PipelineSourceSpec>) {
    const oldSource = spec.sources[index];
    const nextSources = spec.sources.map((item, idx) => {
      if (idx !== index) return item;
      const updated = { ...item, ...patch };
      if (patch.multilineStartPattern?.trim() && updated.extraConfig && 'multiline' in updated.extraConfig) {
        const rest = Object.fromEntries(Object.entries(updated.extraConfig).filter(([k]) => k !== 'multiline'));
        updated.extraConfig = Object.keys(rest).length > 0 ? rest : undefined;
      }
      return updated;
    });
    let nextFilters = spec.filters || [];
    const nextId = patch.id;
    if (oldSource && nextId !== undefined && nextId !== oldSource.id) {
      nextFilters = nextFilters.map((flt) => ({
        ...flt,
        sourceIds: (flt.sourceIds || []).map((sid) => (sid === oldSource.id ? nextId : sid)),
      }));
    }
    if (oldSource && patch.enabled === false) {
      nextFilters = nextFilters.map((flt) => ({
        ...flt,
        sourceIds: (flt.sourceIds || []).filter((sid) => sid !== oldSource.id),
      }));
    }
    onChange({ ...spec, sources: nextSources, filters: nextFilters });
  }

  function addSource(type: PipelineSourceType) {
    const baseName = type === 'file' ? 'file_logs' : type === 'docker_logs' ? 'docker_logs' : 'journald_logs';
    const id = nextComponentId(baseName, allIds);
    const created: PipelineSourceSpec =
      type === 'file'
        ? {
            id,
            enabled: true,
            type: 'file',
            include: ['/var/log/app/*.log'],
            exclude: [],
            readFrom: 'end',
          }
        : type === 'docker_logs'
          ? {
              id,
              enabled: true,
              type: 'docker_logs',
              dockerHost: 'unix:///var/run/docker.sock',
              includeLabels: [],
              includeContainers: [],
              excludeContainers: [],
            }
          : {
              id,
              enabled: true,
              type: 'journald',
              includeUnits: ['docker.service'],
              excludeUnits: [],
              currentBootOnly: true,
            };
    onChange({ ...spec, sources: [...spec.sources, created] });
  }

  function removeSource(index: number) {
    if (spec.sources.length <= 1) return;
    const removedId = spec.sources[index]?.id;
    const nextSources = spec.sources.filter((_, idx) => idx !== index);
    const nextFilters = (spec.filters || []).map((flt) => ({
      ...flt,
      sourceIds: (flt.sourceIds || []).filter((sid) => sid !== removedId),
    }));
    onChange({ ...spec, sources: nextSources, filters: nextFilters });
  }

  function updateFilter(index: number, patch: Partial<PipelineFilterSpec>) {
    const oldFilter = (spec.filters || [])[index];
    const nextFilters = (spec.filters || []).map((item, idx) => (idx === index ? { ...item, ...patch } : item));
    let nextSinks = spec.sinks;
    const nextFilterId = patch.id;
    if (oldFilter && nextFilterId !== undefined && nextFilterId !== oldFilter.id) {
      nextSinks = nextSinks.map((snk) => ({
        ...snk,
        inputs: (snk.inputs || []).map((inp) => (inp === oldFilter.id ? nextFilterId : inp)),
      }));
    }
    if (oldFilter && patch.enabled === false) {
      nextSinks = nextSinks.map((snk) => {
        const remaining = (snk.inputs || []).filter((inp) => inp !== oldFilter.id);
        return {
          ...snk,
          inputs: remaining.length > 0 ? remaining : ['log_envelope'],
        };
      });
    }
    onChange({ ...spec, filters: nextFilters, sinks: nextSinks });
  }

  function addFilter() {
    const id = nextComponentId('app_filter', allIds);
    const created: PipelineFilterSpec = {
      id,
      name: t('Custom filter'),
      enabled: true,
      sourceIds: [],
      appsInclude: [],
      appsExclude: [],
      levels: ['warn', 'error', 'fatal'],
      textContains: '',
      textNotContains: '',
      regexMatch: '',
      regexExclude: '',
    };
    onChange({ ...spec, filters: [...(spec.filters || []), created] });
  }

  function removeFilter(index: number) {
    const removedId = spec.filters[index]?.id;
    const nextFilters = (spec.filters || []).filter((_, idx) => idx !== index);
    const nextSinks = spec.sinks.map((snk) => {
      const filteredInputs = (snk.inputs || []).filter((inp) => inp !== removedId);
      return {
        ...snk,
        inputs: filteredInputs.length > 0 ? filteredInputs : ['log_envelope'],
      };
    });
    onChange({ ...spec, filters: nextFilters, sinks: nextSinks });
  }

  function updateSink(index: number, patch: Partial<PipelineSinkSpec>) {
    const nextSinks = spec.sinks.map((item, idx) => (idx === index ? { ...item, ...patch } : item));
    onChange({ ...spec, sinks: nextSinks });
  }

  function addSink(type: PipelineSinkType) {
    if (type === 'aws_s3') {
      const preset = createS3SinkPreset(environment);
      preset.id = nextComponentId('s3_archive', allIds);
      onChange({ ...spec, sinks: [...spec.sinks, preset] });
      return;
    }
    if (type === 'nocobase_http') {
      const id = nextComponentId('nocobase_http', allIds);
      onChange({
        ...spec,
        sinks: [
          ...spec.sinks,
          {
            id,
            enabled: true,
            type: 'nocobase_http',
            inputs: ['log_envelope'],
            uri: 'http://haproxy/api/vectorManager:ingestLogs',
            tokenSecretRef: 'SECRET[local.vector_ingest]',
            compression: 'none',
            batchMaxEvents: 100,
            batchMaxBytes: 262144,
            batchTimeoutSecs: 2,
            bufferType: 'disk',
            bufferMaxBytes: 536870912,
          },
        ],
      });
      return;
    }
    if (type === 'loki') {
      const id = nextComponentId('loki_logs', allIds);
      onChange({
        ...spec,
        sinks: [
          ...spec.sinks,
          {
            id,
            enabled: true,
            type: 'loki',
            inputs: ['log_envelope'],
            lokiEndpoint: 'http://loki:3100',
            compression: 'gzip',
            batchTimeoutSecs: 5,
            batchMaxBytes: 1048576,
            bufferType: 'disk',
            bufferMaxBytes: 268435456,
          },
        ],
      });
      return;
    }
    if (type === 'elasticsearch') {
      const id = nextComponentId('es_logs', allIds);
      onChange({
        ...spec,
        sinks: [
          ...spec.sinks,
          {
            id,
            enabled: true,
            type: 'elasticsearch',
            inputs: ['log_envelope'],
            esEndpoints: ['http://elasticsearch:9200'],
            esIndex: 'vector-logs-%Y.%m.%d',
            batchTimeoutSecs: 5,
            batchMaxBytes: 5242880,
            bufferType: 'disk',
            bufferMaxBytes: 268435456,
          },
        ],
      });
      return;
    }
    const id = nextComponentId('webhook_sink', allIds);
    onChange({
      ...spec,
      sinks: [
        ...spec.sinks,
        {
          id,
          enabled: true,
          type: 'http_webhook',
          inputs: ['log_envelope'],
          uri: 'https://hooks.example.com/logs',
          compression: 'gzip',
          batchMaxEvents: 100,
          batchTimeoutSecs: 10,
          bufferType: 'memory',
          bufferMaxEvents: 5000,
        },
      ],
    });
  }

  function removeSink(index: number) {
    if (spec.sinks.length <= 1) return;
    onChange({ ...spec, sinks: spec.sinks.filter((_, idx) => idx !== index) });
  }

  const schedulePresets = [
    { value: 1, label: t('Real-time (1s)') },
    { value: 5, label: t('Every 5 seconds') },
    { value: 60, label: t('Every 1 minute') },
    { value: 300, label: t('Every 5 minutes') },
    { value: 900, label: t('Every 15 minutes') },
    { value: 3600, label: t('Every 1 hour') },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {preservedAdvancedBlocks.length > 0 && (
        <Alert
          type="info"
          showIcon
          message={t('Preserved advanced YAML sections')}
          description={`${t('Custom Vector blocks kept from Raw YAML')}: ${preservedAdvancedBlocks.join(', ')}`}
        />
      )}

      {/* 1. SOURCES */}
      <Card
        size="small"
        title={t('1. Log sources (Vector sources)')}
        extra={
          <Space wrap>
            <Button size="small" disabled={disabled} onClick={() => addSource('file')}>
              {t('+ File source')}
            </Button>
            <Button size="small" disabled={disabled} onClick={() => addSource('docker_logs')}>
              {t('+ Docker source')}
            </Button>
            <Button size="small" disabled={disabled} onClick={() => addSource('journald')}>
              {t('+ Journald source')}
            </Button>
          </Space>
        }
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          {spec.sources.map((src, idx) => (
            <Card
              key={`${idx}-${src.type}`}
              size="small"
              type="inner"
              title={
                <Space>
                  <Switch
                    size="small"
                    checked={src.enabled}
                    disabled={disabled}
                    aria-label={`${t('Enable source')} ${src.id}`}
                    onChange={(checked) => updateSource(idx, { enabled: checked })}
                  />
                  <Tag color="blue">{src.type}</Tag>
                  <Input
                    size="small"
                    style={{ width: 180 }}
                    disabled={disabled}
                    aria-label={t('Source ID')}
                    value={src.id}
                    onChange={(e) => updateSource(idx, { id: e.target.value })}
                  />
                </Space>
              }
              extra={
                spec.sources.length > 1 && (
                  <Button size="small" danger disabled={disabled} onClick={() => removeSource(idx)}>
                    {t('Remove')}
                  </Button>
                )
              }
            >
              <Row gutter={[12, 12]}>
                <Col xs={24} md={8}>
                  <Typography.Text strong>{t('Default app / service label')}</Typography.Text>
                  <Input
                    disabled={disabled}
                    placeholder="app-x"
                    value={src.defaultService || ''}
                    onChange={(e) => updateSource(idx, { defaultService: e.target.value })}
                  />
                </Col>
                {src.type === 'file' && (
                  <>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Read position')}</Typography.Text>
                      <Select
                        style={{ width: '100%' }}
                        disabled={disabled}
                        value={src.readFrom || 'end'}
                        onChange={(val) => updateSource(idx, { readFrom: val })}
                        options={[
                          { value: 'end', label: t('New lines only (end)') },
                          { value: 'beginning', label: t('From beginning') },
                        ]}
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Multiline start regex (optional)')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="^\\d{4}-\\d{2}-\\d{2}"
                        value={src.multilineStartPattern || ''}
                        onChange={(e) => updateSource(idx, { multilineStartPattern: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={12}>
                      <Typography.Text strong>{t('Include file paths (one per line)')}</Typography.Text>
                      <LinesTextArea
                        rows={2}
                        disabled={disabled}
                        ariaLabel={t('Include file paths (one per line)')}
                        placeholder="/var/log/nocobase/logs/**/*.log"
                        value={src.include}
                        onChange={(vals) => updateSource(idx, { include: vals })}
                      />
                    </Col>
                    <Col xs={24} md={12}>
                      <Typography.Text strong>{t('Exclude file paths (optional)')}</Typography.Text>
                      <LinesTextArea
                        rows={2}
                        disabled={disabled}
                        ariaLabel={t('Exclude file paths (optional)')}
                        placeholder="/var/log/**/*.gz"
                        value={src.exclude}
                        onChange={(vals) => updateSource(idx, { exclude: vals })}
                      />
                    </Col>
                  </>
                )}
                {src.type === 'docker_logs' && (
                  <>
                    <Col xs={24} md={16}>
                      <Typography.Text strong>{t('Docker socket / host')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        value={src.dockerHost || 'unix:///var/run/docker.sock'}
                        onChange={(e) => updateSource(idx, { dockerHost: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Include labels (key=value)')}</Typography.Text>
                      <LinesTextArea
                        rows={2}
                        disabled={disabled}
                        ariaLabel={t('Include labels (key=value)')}
                        placeholder="com.docker.compose.project=nocobase-portal"
                        value={src.includeLabels}
                        onChange={(vals) => updateSource(idx, { includeLabels: vals })}
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Include containers (optional)')}</Typography.Text>
                      <Select
                        mode="tags"
                        tokenSeparators={[',']}
                        style={{ width: '100%' }}
                        disabled={disabled}
                        aria-label={t('Include containers (optional)')}
                        placeholder="app-x, worker"
                        value={src.includeContainers || []}
                        onChange={(vals) =>
                          updateSource(idx, { includeContainers: vals.map((v) => v.trim()).filter(Boolean) })
                        }
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Exclude containers (optional)')}</Typography.Text>
                      <Select
                        mode="tags"
                        tokenSeparators={[',']}
                        style={{ width: '100%' }}
                        disabled={disabled}
                        aria-label={t('Exclude containers (optional)')}
                        placeholder="nocobase-vector"
                        value={src.excludeContainers || []}
                        onChange={(vals) =>
                          updateSource(idx, { excludeContainers: vals.map((v) => v.trim()).filter(Boolean) })
                        }
                      />
                    </Col>
                  </>
                )}
                {src.type === 'journald' && (
                  <>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('Include systemd units')}</Typography.Text>
                      <Select
                        mode="tags"
                        tokenSeparators={[',']}
                        style={{ width: '100%' }}
                        disabled={disabled}
                        aria-label={t('Include systemd units')}
                        placeholder="nginx.service, app.service"
                        value={src.includeUnits || []}
                        onChange={(vals) =>
                          updateSource(idx, { includeUnits: vals.map((v) => v.trim()).filter(Boolean) })
                        }
                      />
                    </Col>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('Exclude systemd units')}</Typography.Text>
                      <Select
                        mode="tags"
                        tokenSeparators={[',']}
                        style={{ width: '100%' }}
                        disabled={disabled}
                        aria-label={t('Exclude systemd units')}
                        value={src.excludeUnits || []}
                        onChange={(vals) =>
                          updateSource(idx, { excludeUnits: vals.map((v) => v.trim()).filter(Boolean) })
                        }
                      />
                    </Col>
                    <Col xs={24} md={4}>
                      <Typography.Text strong>{t('Current boot only')}</Typography.Text>
                      <div>
                        <Switch
                          disabled={disabled}
                          aria-label={t('Current boot only')}
                          checked={Boolean(src.currentBootOnly)}
                          onChange={(checked) => updateSource(idx, { currentBootOnly: checked })}
                        />
                      </div>
                    </Col>
                  </>
                )}
              </Row>
            </Card>
          ))}
        </Space>
      </Card>

      {/* 2. FILTERS & VRL RULES */}
      <Card
        size="small"
        title={t('2. Filter & routing rules (App, Level, Text, Regex → Vector VRL)')}
        extra={
          <Button size="small" disabled={disabled} onClick={addFilter}>
            {t('+ Add filter rule')}
          </Button>
        }
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          {(spec.filters || []).length === 0 && (
            <Typography.Text type="secondary">
              {t(
                'No custom filters yet. Add a filter rule to route specific apps, levels, keywords, or regex patterns to chosen destinations.',
              )}
            </Typography.Text>
          )}
          {(spec.filters || []).map((flt, idx) => {
            let vrlPreview = '';
            let regexError = false;
            try {
              vrlPreview = buildFilterVrlCondition(flt);
            } catch {
              vrlPreview = t('Invalid regex pattern');
              regexError = true;
            }
            return (
              <Card
                key={`${idx}-filter`}
                size="small"
                type="inner"
                title={
                  <Space wrap>
                    <Switch
                      size="small"
                      checked={flt.enabled}
                      disabled={disabled}
                      aria-label={`${t('Enable filter')} ${flt.id}`}
                      onChange={(checked) => updateFilter(idx, { enabled: checked })}
                    />
                    <Tag color="purple">filter</Tag>
                    <Input
                      size="small"
                      style={{ width: 150 }}
                      disabled={disabled}
                      aria-label={t('Filter ID')}
                      value={flt.id}
                      onChange={(e) => updateFilter(idx, { id: e.target.value })}
                    />
                    <Input
                      size="small"
                      style={{ width: 200 }}
                      disabled={disabled}
                      placeholder={t('Rule description')}
                      value={flt.name || ''}
                      onChange={(e) => updateFilter(idx, { name: e.target.value })}
                    />
                  </Space>
                }
                extra={
                  <Button size="small" danger disabled={disabled} onClick={() => removeFilter(idx)}>
                    {t('Remove')}
                  </Button>
                }
              >
                <Row gutter={[12, 12]}>
                  <Col xs={24} md={8}>
                    <Typography.Text strong>{t('From sources (empty = all)')}</Typography.Text>
                    <Select
                      mode="multiple"
                      allowClear
                      style={{ width: '100%' }}
                      disabled={disabled}
                      options={enabledSourceOptions}
                      value={flt.sourceIds || []}
                      onChange={(vals) => updateFilter(idx, { sourceIds: vals })}
                    />
                  </Col>
                  <Col xs={24} md={8}>
                    <Typography.Text strong>{t('Include apps / services')}</Typography.Text>
                    <Select
                      mode="tags"
                      tokenSeparators={[',']}
                      style={{ width: '100%' }}
                      disabled={disabled}
                      aria-label={t('Include apps / services')}
                      placeholder="app-x, payment-api"
                      value={flt.appsInclude || []}
                      onChange={(vals) => updateFilter(idx, { appsInclude: vals.map((v) => v.trim()).filter(Boolean) })}
                    />
                  </Col>
                  <Col xs={24} md={8}>
                    <Typography.Text strong>{t('Exclude apps / services')}</Typography.Text>
                    <Select
                      mode="tags"
                      tokenSeparators={[',']}
                      style={{ width: '100%' }}
                      disabled={disabled}
                      aria-label={t('Exclude apps / services')}
                      placeholder="health-probe"
                      value={flt.appsExclude || []}
                      onChange={(vals) => updateFilter(idx, { appsExclude: vals.map((v) => v.trim()).filter(Boolean) })}
                    />
                  </Col>
                  <Col xs={24} md={12}>
                    <Typography.Text strong>{t('Allowed log levels (empty = all)')}</Typography.Text>
                    <div>
                      <Checkbox.Group
                        disabled={disabled}
                        options={PIPELINE_LOG_LEVELS.map((lvl) => ({ label: t(lvl), value: lvl }))}
                        value={flt.levels || []}
                        onChange={(vals) => updateFilter(idx, { levels: vals as PipelineLogLevel[] })}
                      />
                    </div>
                  </Col>
                  <Col xs={24} md={6}>
                    <Typography.Text strong>{t('Message contains text')}</Typography.Text>
                    <Input
                      disabled={disabled}
                      placeholder="timeout"
                      value={flt.textContains || ''}
                      onChange={(e) => updateFilter(idx, { textContains: e.target.value })}
                    />
                  </Col>
                  <Col xs={24} md={6}>
                    <Typography.Text strong>{t('Message excludes text')}</Typography.Text>
                    <Input
                      disabled={disabled}
                      placeholder="ping"
                      value={flt.textNotContains || ''}
                      onChange={(e) => updateFilter(idx, { textNotContains: e.target.value })}
                    />
                  </Col>
                  <Col xs={24} md={12}>
                    <Typography.Text strong>{t('Match regex (keep matching lines)')}</Typography.Text>
                    <Input
                      disabled={disabled}
                      placeholder="(ERROR|Exception|status=5\\d{2})"
                      value={flt.regexMatch || ''}
                      onChange={(e) => updateFilter(idx, { regexMatch: e.target.value })}
                    />
                  </Col>
                  <Col xs={24} md={12}>
                    <Typography.Text strong>{t('Exclude regex (drop matching noise)')}</Typography.Text>
                    <Input
                      disabled={disabled}
                      placeholder="GET /(health|metrics|readiness)"
                      value={flt.regexExclude || ''}
                      onChange={(e) => updateFilter(idx, { regexExclude: e.target.value })}
                    />
                  </Col>
                  <Col xs={24}>
                    <Typography.Text strong>{t('Custom VRL condition (optional)')}</Typography.Text>
                    <Input
                      disabled={disabled}
                      aria-label={t('Custom VRL condition (optional)')}
                      placeholder=".http_status >= 500 || exists(.trace_id)"
                      value={flt.customVrlCondition || ''}
                      onChange={(e) => updateFilter(idx, { customVrlCondition: e.target.value })}
                      style={{ fontFamily: 'monospace' }}
                    />
                  </Col>
                  <Col xs={24}>
                    <Typography.Text type={regexError ? 'danger' : 'secondary'}>
                      {t('Compiled VRL condition')}: <code>{vrlPreview}</code>
                    </Typography.Text>
                  </Col>
                </Row>
              </Card>
            );
          })}
          <Collapse
            size="small"
            items={[
              {
                key: 'vrl',
                label: t('Advanced VRL remap enrichment (optional)'),
                children: (
                  <Input.TextArea
                    rows={3}
                    disabled={disabled}
                    placeholder={'del(.headers)\n.env = "' + environment + '"'}
                    value={spec.customRemapVrl || ''}
                    onChange={(e) => onChange({ ...spec, customRemapVrl: e.target.value })}
                    style={{ fontFamily: 'monospace' }}
                  />
                ),
              },
            ]}
          />
        </Space>
      </Card>

      {/* 3. SINKS & SCHEDULE */}
      <Card
        size="small"
        title={t('3. Destinations & push schedule (Vector sinks)')}
        extra={
          <Space wrap>
            <Button size="small" type="dashed" disabled={disabled} onClick={() => addSink('aws_s3')}>
              {t('+ AWS S3 / MinIO')}
            </Button>
            <Button size="small" disabled={disabled} onClick={() => addSink('nocobase_http')}>
              {t('+ NocoBase Viewer')}
            </Button>
            <Button size="small" disabled={disabled} onClick={() => addSink('loki')}>
              {t('+ Loki')}
            </Button>
            <Button size="small" disabled={disabled} onClick={() => addSink('elasticsearch')}>
              {t('+ Elasticsearch')}
            </Button>
            <Button size="small" disabled={disabled} onClick={() => addSink('http_webhook')}>
              {t('+ HTTP Webhook')}
            </Button>
          </Space>
        }
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          {spec.sinks.map((snk, idx) => (
            <Card
              key={`${idx}-${snk.type}`}
              size="small"
              type="inner"
              title={
                <Space wrap>
                  <Switch
                    size="small"
                    checked={snk.enabled}
                    disabled={disabled}
                    aria-label={`${t('Enable sink')} ${snk.id}`}
                    onChange={(checked) => updateSink(idx, { enabled: checked })}
                  />
                  <Tag color={snk.type === 'aws_s3' ? 'gold' : snk.type === 'nocobase_http' ? 'green' : 'cyan'}>
                    {snk.type}
                  </Tag>
                  <Input
                    size="small"
                    style={{ width: 170 }}
                    disabled={disabled}
                    aria-label={t('Sink ID')}
                    value={snk.id}
                    onChange={(e) => updateSink(idx, { id: e.target.value })}
                  />
                </Space>
              }
              extra={
                spec.sinks.length > 1 && (
                  <Button size="small" danger disabled={disabled} onClick={() => removeSink(idx)}>
                    {t('Remove')}
                  </Button>
                )
              }
            >
              <Row gutter={[12, 12]}>
                <Col xs={24} md={10}>
                  <Typography.Text strong>{t('Receive logs from (inputs / filters)')}</Typography.Text>
                  <Select
                    mode="multiple"
                    style={{ width: '100%' }}
                    disabled={disabled}
                    options={sinkInputOptions}
                    value={snk.inputs}
                    onChange={(vals) => updateSink(idx, { inputs: vals.length > 0 ? vals : ['log_envelope'] })}
                  />
                </Col>
                <Col xs={24} md={7}>
                  <Typography.Text strong>{t('Push interval preset')}</Typography.Text>
                  <Select
                    style={{ width: '100%' }}
                    disabled={disabled}
                    value={
                      schedulePresets.some((p) => p.value === snk.batchTimeoutSecs) ? snk.batchTimeoutSecs : undefined
                    }
                    placeholder={t('Custom seconds')}
                    options={schedulePresets}
                    onChange={(val) => updateSink(idx, { batchTimeoutSecs: val })}
                  />
                </Col>
                <Col xs={24} md={7}>
                  <Typography.Text strong>{t('Flush interval (seconds)')}</Typography.Text>
                  <InputNumber
                    min={1}
                    max={86400}
                    style={{ width: '100%' }}
                    disabled={disabled}
                    aria-label={t('Flush interval (seconds)')}
                    value={snk.batchTimeoutSecs}
                    onChange={(val) => updateSink(idx, { batchTimeoutSecs: Number(val || 1) })}
                  />
                </Col>

                {snk.type === 'nocobase_http' && (
                  <>
                    <Col xs={24} md={12}>
                      <Typography.Text strong>{t('NocoBase ingest URI')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        value={snk.uri || ''}
                        onChange={(e) => updateSink(idx, { uri: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('Bearer secret reference')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        value={snk.tokenSecretRef || 'SECRET[local.vector_ingest]'}
                        onChange={(e) => updateSink(idx, { tokenSecretRef: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('Batch max events (1-100)')}</Typography.Text>
                      <InputNumber
                        min={1}
                        max={100}
                        style={{ width: '100%' }}
                        disabled={disabled}
                        value={snk.batchMaxEvents ?? 100}
                        onChange={(val) => updateSink(idx, { batchMaxEvents: Number(val || 100) })}
                      />
                    </Col>
                  </>
                )}

                {snk.type === 'aws_s3' && (
                  <>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('S3 Bucket')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        aria-label={t('S3 Bucket')}
                        placeholder="my-logs-bucket"
                        value={snk.bucket || ''}
                        onChange={(e) => updateSink(idx, { bucket: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={5}>
                      <Typography.Text strong>{t('Region')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="ap-southeast-1"
                        value={snk.region || ''}
                        onChange={(e) => updateSink(idx, { region: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Custom S3 / MinIO endpoint (optional)')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="http://minio:9000"
                        value={snk.endpoint || ''}
                        onChange={(e) => updateSink(idx, { endpoint: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={5}>
                      <Typography.Text strong>{t('Force path style (MinIO)')}</Typography.Text>
                      <div>
                        <Switch
                          disabled={disabled}
                          checked={Boolean(snk.forcePathStyle)}
                          onChange={(checked) => updateSink(idx, { forcePathStyle: checked })}
                        />
                      </div>
                    </Col>
                    <Col xs={24} md={12}>
                      <Typography.Text strong>{t('Object key prefix (date / service partition)')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="logs/service={{ service }}/dt=%Y-%m-%d/"
                        value={snk.keyPrefix || ''}
                        onChange={(e) => updateSink(idx, { keyPrefix: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('Compression')}</Typography.Text>
                      <Select
                        style={{ width: '100%' }}
                        disabled={disabled}
                        value={snk.compression || 'gzip'}
                        onChange={(val) => updateSink(idx, { compression: val })}
                        options={[
                          { value: 'gzip', label: 'gzip' },
                          { value: 'zstd', label: 'zstd' },
                          { value: 'none', label: 'none' },
                        ]}
                      />
                    </Col>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('Max file batch size (MiB)')}</Typography.Text>
                      <InputNumber
                        min={1}
                        max={512}
                        style={{ width: '100%' }}
                        disabled={disabled}
                        value={Math.max(1, Math.round((snk.batchMaxBytes ?? 10485760) / 1048576))}
                        onChange={(val) => updateSink(idx, { batchMaxBytes: Number(val || 10) * 1048576 })}
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('S3 authentication')}</Typography.Text>
                      <Select
                        style={{ width: '100%' }}
                        disabled={disabled}
                        value={snk.authMode || 'access_keys'}
                        onChange={(val) => updateSink(idx, { authMode: val })}
                        options={[
                          { value: 'access_keys', label: t('Access key secret references') },
                          { value: 'env_or_iam', label: t('Host IAM role / default AWS env') },
                        ]}
                      />
                    </Col>
                    {(snk.authMode || 'access_keys') === 'access_keys' && (
                      <>
                        <Col xs={24} md={8}>
                          <Typography.Text strong>{t('Access key reference')}</Typography.Text>
                          <Input
                            disabled={disabled}
                            placeholder="${AWS_ACCESS_KEY_ID}"
                            value={snk.accessKeyRef || ''}
                            onChange={(e) => updateSink(idx, { accessKeyRef: e.target.value })}
                          />
                        </Col>
                        <Col xs={24} md={8}>
                          <Typography.Text strong>{t('Secret key reference')}</Typography.Text>
                          <Input
                            disabled={disabled}
                            placeholder="${AWS_SECRET_ACCESS_KEY}"
                            value={snk.secretKeyRef || ''}
                            onChange={(e) => updateSink(idx, { secretKeyRef: e.target.value })}
                          />
                        </Col>
                      </>
                    )}
                  </>
                )}

                {snk.type === 'loki' && (
                  <>
                    <Col xs={24} md={10}>
                      <Typography.Text strong>{t('Loki endpoint')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="http://loki:3100"
                        value={snk.lokiEndpoint || ''}
                        onChange={(e) => updateSink(idx, { lokiEndpoint: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Bearer secret reference (optional)')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="SECRET[local.loki_token]"
                        value={snk.tokenSecretRef || ''}
                        onChange={(e) => updateSink(idx, { tokenSecretRef: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('Compression')}</Typography.Text>
                      <Select
                        style={{ width: '100%' }}
                        disabled={disabled}
                        value={snk.compression || 'gzip'}
                        onChange={(val) => updateSink(idx, { compression: val })}
                        options={[
                          { value: 'gzip', label: 'gzip' },
                          { value: 'snappy', label: 'snappy' },
                          { value: 'none', label: 'none' },
                        ]}
                      />
                    </Col>
                    <Col xs={24} md={16}>
                      <Typography.Text strong>{t('Loki labels (key=value, one per line)')}</Typography.Text>
                      <KeyValueTextArea
                        disabled={disabled}
                        ariaLabel={t('Loki labels (key=value, one per line)')}
                        placeholder={'service={{ service }}\nlevel={{ level }}'}
                        value={snk.lokiLabels}
                        onChange={(nextLabels) => updateSink(idx, { lokiLabels: nextLabels })}
                      />
                    </Col>
                  </>
                )}

                {snk.type === 'elasticsearch' && (
                  <>
                    <Col xs={24} md={12}>
                      <Typography.Text strong>{t('Elasticsearch endpoints')}</Typography.Text>
                      <Select
                        mode="tags"
                        tokenSeparators={[',']}
                        style={{ width: '100%' }}
                        disabled={disabled}
                        aria-label={t('Elasticsearch endpoints')}
                        placeholder="http://elasticsearch:9200"
                        value={snk.esEndpoints || []}
                        onChange={(vals) => updateSink(idx, { esEndpoints: vals.map((v) => v.trim()).filter(Boolean) })}
                      />
                    </Col>
                    <Col xs={24} md={12}>
                      <Typography.Text strong>{t('Index pattern')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="vector-logs-%Y.%m.%d"
                        value={snk.esIndex || ''}
                        onChange={(e) => updateSink(idx, { esIndex: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Basic auth user (optional)')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="${ES_USER}"
                        value={snk.authUserRef || ''}
                        onChange={(e) => updateSink(idx, { authUserRef: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Typography.Text strong>{t('Basic auth password reference (optional)')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="${ES_PASSWORD}"
                        value={snk.authPasswordRef || ''}
                        onChange={(e) => updateSink(idx, { authPasswordRef: e.target.value })}
                      />
                    </Col>
                  </>
                )}

                {snk.type === 'http_webhook' && (
                  <>
                    <Col xs={24} md={10}>
                      <Typography.Text strong>{t('Webhook URI')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="https://hooks.example.com/logs"
                        value={snk.uri || ''}
                        onChange={(e) => updateSink(idx, { uri: e.target.value })}
                      />
                    </Col>
                    <Col xs={24} md={6}>
                      <Typography.Text strong>{t('Bearer secret reference (optional)')}</Typography.Text>
                      <Input
                        disabled={disabled}
                        placeholder="SECRET[local.webhook_token]"
                        value={snk.tokenSecretRef || ''}
                        onChange={(e) => updateSink(idx, { tokenSecretRef: e.target.value })}
                      />
                    </Col>
                    <Col xs={12} md={4}>
                      <Typography.Text strong>{t('Compression')}</Typography.Text>
                      <Select<'gzip' | 'none'>
                        style={{ width: '100%' }}
                        disabled={disabled}
                        value={snk.compression === 'gzip' ? 'gzip' : 'none'}
                        onChange={(val) => updateSink(idx, { compression: val })}
                        options={[
                          { value: 'gzip', label: 'gzip' },
                          { value: 'none', label: 'none' },
                        ]}
                      />
                    </Col>
                    <Col xs={12} md={4}>
                      <Typography.Text strong>{t('Batch max events')}</Typography.Text>
                      <InputNumber
                        min={1}
                        max={10000}
                        style={{ width: '100%' }}
                        disabled={disabled}
                        value={snk.batchMaxEvents ?? 100}
                        onChange={(val) => updateSink(idx, { batchMaxEvents: Number(val || 100) })}
                      />
                    </Col>
                  </>
                )}

                <Col xs={24} md={8}>
                  <Typography.Text strong>{t('Buffer mode')}</Typography.Text>
                  <Select
                    style={{ width: '100%' }}
                    disabled={disabled}
                    value={snk.bufferType}
                    onChange={(val) => updateSink(idx, { bufferType: val })}
                    options={[
                      { value: 'disk', label: t('Disk buffer (survives restarts)') },
                      { value: 'memory', label: t('Memory buffer') },
                    ]}
                  />
                </Col>
              </Row>
            </Card>
          ))}
        </Space>
      </Card>
    </Space>
  );
}
