/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * Enhanced IconPicker that supports extra icon groups
 * (Material Design, Bootstrap, Heroicons, Feather)
 * alongside the default Antd icon groups (Outlined, Filled, TwoTone).
 *
 * This replaces the core IconPicker via plugin schema component override.
 */

import { CloseOutlined, LoadingOutlined } from '@ant-design/icons';
import { useFormLayout } from '@formily/antd-v5';
import { connect, mapProps, mapReadPretty } from '@formily/react';
import { isValid } from '@formily/shared';
import { Button, Empty, Input, Space, theme, Radio, Flex } from 'antd';
import { debounce, groupBy } from 'lodash';
import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon, hasIcon, icons, StablePopover } from '@nocobase/client';

const { Search } = Input;

export interface IconPickerProps {
  value?: string;
  onChange?: (value: string | null) => void;
  disabled?: boolean;
  suffix?: React.ReactNode;
  iconSize?: number;
  searchable?: boolean;
}

const groupByIconName = (data: string[]) => {
  return groupBy(data, (str) => {
    if (str.endsWith('outlined')) return 'Outlined';
    if (str.endsWith('filled')) return 'Filled';
    if (str.endsWith('twotone')) return 'TwoTone';
    if (str.startsWith('md')) return 'Material';
    if (str.startsWith('bs')) return 'Bootstrap';
  });
};

function IconField(props: IconPickerProps) {
  const { fontSizeXL } = theme.useToken().token;
  const availableIcons = useMemo(() => [...icons.keys()], []);
  const layout = useFormLayout();
  const buttonSize =
    layout?.size === 'small' || layout?.size === 'middle' || layout?.size === 'large' ? layout.size : undefined;
  const { value, onChange, disabled, iconSize = fontSizeXL, searchable = true } = props;
  const [visible, setVisible] = useState(false);
  const [filteredIcons, setFilteredIcons] = useState(availableIcons);
  const [type, setType] = useState('Outlined');
  const { t } = useTranslation();
  const groupIconData = useMemo(() => groupByIconName(availableIcons), [availableIcons]);

  const style: React.CSSProperties = {
    width: '26em',
    [searchable ? 'height' : 'maxHeight']: '20em',
    overflowY: 'auto',
  };

  const filterIcons = debounce((value) => {
    const searchValue = value?.trim() ?? '';
    setFilteredIcons(
      searchValue.length
        ? availableIcons.filter((i) => i.split(' ').some((val) => val.includes(searchValue)))
        : availableIcons,
    );
  }, 250);

  // Build radio options dynamically — only show tabs that have icons
  const radioOptions = useMemo(() => {
    const opts = [
      { label: t('Outlined'), value: 'Outlined' },
      { label: t('Filled'), value: 'Filled' },
      { label: t('Two tone'), value: 'TwoTone' },
    ];
    if (groupIconData['Material']?.length) opts.push({ label: 'Material', value: 'Material' });
    if (groupIconData['Bootstrap']?.length) opts.push({ label: 'Bootstrap', value: 'Bootstrap' });
    return opts;
  }, [groupIconData, t]);

  const filteredSet = useMemo(() => new Set(filteredIcons), [filteredIcons]);

  const IconContent = () => {
    const currentGroup = groupIconData[type] || [];
    const matched = currentGroup.filter((key) => filteredSet.has(key)).slice(0, 200);
    return (
      <Flex vertical gap="middle">
        <Radio.Group
          options={radioOptions}
          value={type}
          optionType="button"
          size="small"
          onChange={(e) => {
            setType(e.target.value);
          }}
        />
        <div>
          {matched.map((key) => (
            <span
              key={key}
              title={key.replace(/outlined|filled|twotone$/i, '')}
              style={{ fontSize: iconSize, marginRight: 10, cursor: 'pointer' }}
              onClick={() => {
                onChange?.(key);
                setVisible(false);
              }}
            >
              <Icon type={key} />
            </span>
          ))}
          {matched.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No icons')} />}
        </div>
      </Flex>
    );
  };

  return (
    <div>
      <Space.Compact>
        <StablePopover
          placement={'bottom'}
          open={visible}
          onOpenChange={(val) => {
            if (disabled) return;
            setVisible(val);
          }}
          content={
            <div style={style}>
              {filteredIcons.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} /> : <IconContent />}
            </div>
          }
          title={
            <div>
              {searchable && (
                <Search
                  style={{ marginTop: 8 }}
                  role="search"
                  name="icon-search"
                  placeholder={t('Search')}
                  allowClear
                  onSearch={filterIcons}
                  onChange={(event) => filterIcons(event.target?.value)}
                />
              )}
            </div>
          }
          trigger="click"
        >
          <Button size={buttonSize} disabled={disabled}>
            {hasIcon(value) ? <Icon type={value} /> : t('Select icon')}
          </Button>
        </StablePopover>
        {value && !disabled && (
          <Button
            size={buttonSize}
            icon={<CloseOutlined />}
            aria-label={t('Clear icon')}
            onClick={() => {
              onChange?.(null);
            }}
          ></Button>
        )}
      </Space.Compact>
    </div>
  );
}

export const IconPicker = connect(
  IconField,
  mapProps((props: IconPickerProps, field) => {
    return {
      ...props,
      suffix: <span>{field?.['loading'] || field?.['validating'] ? <LoadingOutlined /> : props.suffix}</span>,
    };
  }),
  mapReadPretty((props) => {
    if (!isValid(props.value)) {
      return <div></div>;
    }
    return <Icon type={props.value} />;
  }),
);

export default IconPicker;
