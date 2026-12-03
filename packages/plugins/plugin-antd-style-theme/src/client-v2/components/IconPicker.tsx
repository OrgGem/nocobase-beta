// SPDX-License-Identifier: Apache-2.0

import { CloseOutlined } from '@ant-design/icons';
import { connect, mapReadPretty } from '@formily/react';
import { Icon, icons } from '@nocobase/client-v2';
import { Button, Empty, Flex, Input, Popover, Radio, Space } from 'antd';
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getIconGroup, ICON_GROUPS } from '../icons';

interface IconPickerProps {
  value?: string;
  onChange?: (value: string | null) => void;
  onChangeComplete?: (value: string | null) => void;
  disabled?: boolean;
  suffix?: React.ReactNode;
  iconSize?: number;
  searchable?: boolean;
}

const PAGE_SIZE = 120;

export function NativeIconPicker({
  value,
  onChange,
  onChangeComplete,
  disabled,
  suffix,
  iconSize = 20,
  searchable = true,
}: IconPickerProps) {
  const { t } = useTranslation(['plugin-antd-style-theme', 'client']);
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState('Outlined');
  const [search, setSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);

  const available = useMemo(() => [...icons.keys()], []);
  const groups = useMemo(
    () => ICON_GROUPS.filter((name) => available.some((key) => getIconGroup(key) === name)),
    [available],
  );
  const filtered = useMemo(() => {
    if (!open) return [];
    const query = search.trim().toLowerCase();
    return available.filter((key) => getIconGroup(key) === group && key.toLowerCase().includes(query));
  }, [available, group, open, search]);

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [group, search, open]);

  const displayed = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);
  const hasMore = filtered.length > visibleLimit;

  const select = (key: string | null) => {
    onChange?.(key);
    onChangeComplete?.(key);
    setOpen(false);
  };

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (!hasMore) return;
    const el = event.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 48) {
      setVisibleLimit((prev) => prev + PAGE_SIZE);
    }
  };

  return (
    <Space.Compact>
      <Popover
        trigger="click"
        placement="bottom"
        destroyTooltipOnHide
        open={!disabled && open}
        onOpenChange={setOpen}
        content={
          open ? (
            <Flex vertical gap="small" style={{ width: 420, maxWidth: '80vw' }}>
              {searchable && (
                <Input.Search
                  allowClear
                  aria-label={t('Search icons')}
                  placeholder={t('Search icons')}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              )}
              <Radio.Group
                size="small"
                optionType="button"
                value={group}
                onChange={(event) => setGroup(event.target.value)}
                options={groups.map((name) => ({ label: t(name), value: name }))}
              />
              <Flex wrap gap="small" style={{ maxHeight: 280, overflowY: 'auto' }} onScroll={handleScroll}>
                {displayed.length ? (
                  <>
                    {displayed.map((key) => (
                      <Button
                        key={key}
                        type={value?.toLowerCase() === key ? 'primary' : 'text'}
                        title={key}
                        aria-label={key}
                        aria-pressed={value?.toLowerCase() === key}
                        onClick={() => select(key)}
                        icon={<Icon type={key} style={{ fontSize: iconSize }} />}
                      />
                    ))}
                    {hasMore && (
                      <div style={{ width: '100%', textAlign: 'center', paddingBlock: 4 }}>
                        <Button size="small" type="link" onClick={() => setVisibleLimit((prev) => prev + PAGE_SIZE)}>
                          {t('Show more icons')} ({filtered.length - visibleLimit})
                        </Button>
                      </div>
                    )}
                  </>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No icons')} />
                )}
              </Flex>
            </Flex>
          ) : null
        }
      >
        <Button disabled={disabled} aria-label={t('Select icon')}>
          {value && icons.has(value.toLowerCase()) ? <Icon type={value} /> : t('Select icon')}
          {suffix}
        </Button>
      </Popover>
      {value && !disabled && (
        <Button aria-label={t('Clear icon')} icon={<CloseOutlined />} onClick={() => select(null)} />
      )}
    </Space.Compact>
  );
}

export const IconPicker = connect(
  NativeIconPicker,
  mapReadPretty(({ value }: Pick<IconPickerProps, 'value'>) => (value ? <Icon type={value} /> : null)),
);
