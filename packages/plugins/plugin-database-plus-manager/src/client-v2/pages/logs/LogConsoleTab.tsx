// SPDX-License-Identifier: Apache-2.0

import {
  ClearOutlined,
  DeleteOutlined,
  DownloadOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  RobotOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Empty,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearLogFile,
  deleteLogFile,
  downloadLogArchive,
  fetchLogFiles,
  parseNaturalLanguageFilter,
  readLogLines,
  tailLogFile,
  type LogFileItem,
} from '../../api/logs';
import { useT } from '../../locale';
import type { DiagnosticsSeed } from './AiDiagnosticsDrawer';

const { Text } = Typography;

interface LogConsoleTabProps {
  dataSource: string;
  onDiagnose: (seed: DiagnosticsSeed) => void;
}

function getLineColor(line: string): string {
  if (/\[error\]|"level":"error"|level=error|\bERROR\b/i.test(line)) return '#ff7875';
  if (/\[warn\]|"level":"warn"|level=warn|\bWARN\b/i.test(line)) return '#ffc069';
  if (/\[debug\]|"level":"debug"|level=debug|\bDEBUG\b/i.test(line)) return '#69b1ff';
  return '#d9d9d9';
}

export default function LogConsoleTab({ dataSource, onDiagnose }: LogConsoleTabProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [files, setFiles] = useState<LogFileItem[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>();
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [level, setLevel] = useState<string>('ALL');
  const [keyword, setKeyword] = useState('');
  const [isRegex, setIsRegex] = useState(false);
  const [maxLines, setMaxLines] = useState<number>(300);
  const [liveTail, setLiveTail] = useState(false);
  const [nlQuery, setNlQuery] = useState('');

  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string>();

  const offsetRef = useRef<number>(0);
  const terminalRef = useRef<HTMLDivElement | null>(null);

  const refreshFileList = useCallback(
    async (preserveCurrent = true) => {
      try {
        const list = await fetchLogFiles(api, dataSource, true);
        setFiles(list);
        setSelectedFile((prev) => {
          if (preserveCurrent && prev && list.some((f) => f.relativePath === prev)) {
            return prev;
          }
          if (dataSource && dataSource !== 'main' && dataSource !== '__all__') {
            const dsSpecific = list.find((f) => f.dataSourceKey === dataSource);
            if (dsSpecific) return dsSpecific.relativePath;
          }
          return list[0]?.relativePath;
        });
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [api, dataSource],
  );

  useEffect(() => {
    setLiveTail(false);
    offsetRef.current = 0;
    refreshFileList(false);
  }, [refreshFileList]);

  const filteredFiles = useMemo(
    () => (categoryFilter === 'ALL' ? files : files.filter((f) => f.category === categoryFilter)),
    [files, categoryFilter],
  );

  const loadSnapshot = useCallback(
    async (targetFile = selectedFile, overrideLevel = level, overrideKeyword = keyword) => {
      if (!targetFile) {
        setLines([]);
        return;
      }
      setLoading(true);
      setError(undefined);
      try {
        const res = await readLogLines(api, {
          fileName: targetFile,
          lines: maxLines,
          level: overrideLevel === 'ALL' ? undefined : overrideLevel,
          keyword: overrideKeyword.trim() || undefined,
          isRegex,
        });
        setLines(res.lines || []);
        setTruncated(Boolean(res.truncated));
        offsetRef.current = res.totalSize || 0;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [api, selectedFile, maxLines, level, keyword, isRegex],
  );

  useEffect(() => {
    if (selectedFile && !liveTail) {
      loadSnapshot(selectedFile);
    }
  }, [selectedFile, liveTail, loadSnapshot]);

  useEffect(() => {
    if (!liveTail || !selectedFile) return undefined;

    const timer = setInterval(async () => {
      try {
        const res = await tailLogFile(api, {
          fileName: selectedFile,
          offsetBytes: offsetRef.current,
        });
        offsetRef.current = res.newOffset;
        if (res.lines.length > 0) {
          setLines((prev) => {
            const merged = [...prev, ...res.lines];
            return merged.slice(-maxLines);
          });
          if (terminalRef.current) {
            terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
          }
        }
      } catch {
        // Pause live tail silently if file rotates or disappears momentarily
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [liveTail, selectedFile, maxLines, api]);

  async function handleApplyNaturalFilter() {
    if (!nlQuery.trim()) return;
    try {
      const parsed = await parseNaturalLanguageFilter(api, nlQuery);
      const nextLevel = parsed.level || 'ALL';
      const nextKeyword = parsed.keyword || parsed.collectionName || '';
      setLevel(nextLevel);
      setKeyword(nextKeyword);
      await loadSnapshot(selectedFile, nextLevel, nextKeyword);
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleTruncateFile() {
    if (!selectedFile) return;
    try {
      await clearLogFile(api, selectedFile);
      setLines([]);
      offsetRef.current = 0;
      message.success(t('Log file cleared'));
      await refreshFileList(true);
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDeleteFile() {
    if (!selectedFile) return;
    try {
      await deleteLogFile(api, selectedFile);
      message.success(t('Log file deleted'));
      await refreshFileList(false);
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDownloadSelected() {
    try {
      await downloadLogArchive(api, selectedFile ? { files: [selectedFile] } : { dataSource });
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  const currentFileInfo = files.find((f) => f.relativePath === selectedFile);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small" title={t('Streaming Log Console')}>
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Form layout="inline">
            <Form.Item label={t('Category')} htmlFor="dpm-log-cat">
              <Select
                id="dpm-log-cat"
                style={{ width: 130 }}
                value={categoryFilter}
                onChange={(val: string) => {
                  setCategoryFilter(val);
                  const nextMatch = val === 'ALL' ? files[0] : files.find((f) => f.category === val);
                  setSelectedFile(nextMatch?.relativePath);
                }}
                options={[
                  { value: 'ALL', label: t('All categories') },
                  { value: 'SQL', label: 'SQL' },
                  { value: 'Error', label: 'Error' },
                  { value: 'Request', label: 'Request' },
                  { value: 'System', label: 'System' },
                  { value: 'Workflow', label: 'Workflow' },
                  { value: 'DataSource', label: 'DataSource' },
                ]}
              />
            </Form.Item>

            <Form.Item label={t('Log file')} htmlFor="dpm-log-file">
              <Select
                id="dpm-log-file"
                style={{ minWidth: 320 }}
                showSearch
                optionFilterProp="label"
                value={selectedFile}
                onChange={setSelectedFile}
                options={filteredFiles.map((f) => ({
                  value: f.relativePath,
                  label: `[${f.dataSourceKey}] ${f.relativePath} (${f.sizeFormatted})`,
                }))}
              />
            </Form.Item>

            <Form.Item label={t('Level')} htmlFor="dpm-log-level">
              <Select
                id="dpm-log-level"
                style={{ width: 110 }}
                value={level}
                onChange={setLevel}
                options={[
                  { value: 'ALL', label: 'ALL' },
                  { value: 'ERROR', label: 'ERROR' },
                  { value: 'WARN', label: 'WARN' },
                  { value: 'INFO', label: 'INFO' },
                  { value: 'DEBUG', label: 'DEBUG' },
                ]}
              />
            </Form.Item>

            <Form.Item label={t('Tail lines')} htmlFor="dpm-log-lines">
              <Select
                id="dpm-log-lines"
                style={{ width: 100 }}
                value={maxLines}
                onChange={setMaxLines}
                options={[100, 300, 500, 1000, 2000].map((n) => ({ value: n, label: String(n) }))}
              />
            </Form.Item>
          </Form>

          <Space wrap>
            <Input
              aria-label={t('Keyword or regex')}
              style={{ width: 240 }}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onPressEnter={() => loadSnapshot()}
              placeholder={t('Keyword or regex')}
            />
            <Checkbox checked={isRegex} onChange={(e) => setIsRegex(e.target.checked)}>
              Regex
            </Checkbox>
            <Button
              type="primary"
              htmlType="button"
              icon={<SearchOutlined />}
              loading={loading}
              onClick={() => loadSnapshot()}
            >
              {t('Filter')}
            </Button>

            <Space size="small">
              <Switch
                id="dpm-live-tail-switch"
                checked={liveTail}
                onChange={setLiveTail}
                checkedChildren={<PauseCircleOutlined />}
                unCheckedChildren={<PlayCircleOutlined />}
              />
              <label htmlFor="dpm-live-tail-switch">{t('Live tail')}</label>
            </Space>

            <Button
              htmlType="button"
              icon={<RobotOutlined />}
              disabled={lines.length === 0}
              onClick={() =>
                onDiagnose({
                  logText: lines.slice(-60).join('\n'),
                  dataSource: currentFileInfo?.dataSourceKey || dataSource,
                  recordType: currentFileInfo?.category === 'SQL' ? 'slow_sql' : 'error',
                })
              }
            >
              {t('AI Diagnose')}
            </Button>

            <Button htmlType="button" icon={<DownloadOutlined />} onClick={handleDownloadSelected}>
              {t('Download .tar.gz')}
            </Button>

            <Popconfirm title={t('Clear all lines in this log file?')} onConfirm={handleTruncateFile}>
              <Button htmlType="button" icon={<ClearOutlined />} disabled={!selectedFile}>
                {t('Truncate')}
              </Button>
            </Popconfirm>

            <Popconfirm title={t('Delete this log file?')} onConfirm={handleDeleteFile}>
              <Button danger htmlType="button" icon={<DeleteOutlined />} disabled={!selectedFile}>
                {t('Delete')}
              </Button>
            </Popconfirm>
          </Space>

          <Space wrap>
            <Input
              aria-label={t('Natural language filter')}
              style={{ width: 360 }}
              value={nlQuery}
              onChange={(e) => setNlQuery(e.target.value)}
              onPressEnter={handleApplyNaturalFilter}
              placeholder={t('Ask filter, e.g. "errors on orders in last 2 hours"')}
            />
            <Button htmlType="button" onClick={handleApplyNaturalFilter} disabled={!nlQuery.trim()}>
              {t('Apply smart filter')}
            </Button>
            {currentFileInfo ? <Tag>{`${t('Size')}: ${currentFileInfo.sizeFormatted}`}</Tag> : null}
            {liveTail ? <Tag color="green">LIVE</Tag> : null}
          </Space>
        </Space>
      </Card>

      {error ? <Alert role="alert" type="error" showIcon message={error} /> : null}
      {truncated ? (
        <Alert
          type="warning"
          showIcon
          message={t('Scan time budget reached; showing partial matched lines for safety.')}
        />
      ) : null}

      <div
        ref={terminalRef}
        tabIndex={0}
        role="log"
        aria-label={t('Streaming Log Console')}
        style={{
          background: '#141414',
          color: '#d9d9d9',
          borderRadius: 8,
          padding: 12,
          minHeight: 360,
          maxHeight: 560,
          overflowY: 'auto',
          fontFamily: 'Consolas, Monaco, "Courier New", monospace',
          fontSize: 12,
          lineHeight: 1.55,
        }}
      >
        {lines.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={<Text style={{ color: '#8c8c8c' }}>{t('No matching log lines')}</Text>}
          />
        ) : (
          lines.map((line, idx) => (
            <div
              key={`${idx}-${line.slice(0, 24)}`}
              style={{
                color: getLineColor(line),
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
                borderBottom: '1px solid rgba(255,255,255,0.04)',
                padding: '2px 0',
              }}
            >
              {line}
            </div>
          ))
        )}
      </div>
    </Space>
  );
}
