/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Checkbox, Form, Input, InputNumber, Radio } from 'antd';
import React from 'react';
import { CHANNELS, GIT_LAYOUTS } from '../../shared/constants';
import { useT } from '../locale';

const identifierInputProps = {
  autoCorrect: 'off',
  autoCapitalize: 'none',
  spellCheck: false,
} as const;

function TransportSourceFields() {
  const t = useT();
  const channel = Form.useWatch(['config', 'channel']) as string | undefined;

  return (
    <>
      <Form.Item name={['config', 'channel']} label={t('Transport Channel')} initialValue={CHANNELS.local}>
        <Radio.Group
          options={[
            { value: CHANNELS.local, label: t('Local Archive') },
            { value: CHANNELS.externalStorage, label: t('External Storage') },
            { value: CHANNELS.git, label: t('Git Manager') },
          ]}
        />
      </Form.Item>

      <Form.Item
        name={['config', 'artifactPath']}
        label={t('Artifact / Target Path')}
        extra={t('Supports workflow variables, e.g. {{$jobsMapByNodeKey.migration_export.artifactPath}}')}
      >
        <Input {...identifierInputProps} placeholder="migrations/nocobase-bundle.json" />
      </Form.Item>

      {channel === CHANNELS.externalStorage ? (
        <>
          <Form.Item
            name={['config', 'externalStorage', 'provider']}
            label={t('External Storage Provider')}
            initialValue="directory"
          >
            <Radio.Group
              options={[
                { value: 'directory', label: t('External Storage Directory') },
                { value: 'fileStorage', label: t('File Manager Storage') },
              ]}
            />
          </Form.Item>
          <Form.Item name={['config', 'externalStorage', 'directoryId']} label={t('Directory ID')}>
            <InputNumber style={{ width: '100%' }} min={1} />
          </Form.Item>
          <Form.Item name={['config', 'externalStorage', 'storageName']} label={t('Storage Engine Name')}>
            <Input {...identifierInputProps} placeholder="s3-backup" />
          </Form.Item>
        </>
      ) : null}

      {channel === CHANNELS.git ? (
        <>
          <Form.Item name={['config', 'git', 'repositoryId']} label={t('Git Repository ID')}>
            <InputNumber style={{ width: '100%' }} min={1} />
          </Form.Item>
          <Form.Item name={['config', 'git', 'branch']} label={t('Git Branch / Ref')}>
            <Input {...identifierInputProps} placeholder="main" />
          </Form.Item>
          <Form.Item
            name={['config', 'git', 'layout']}
            label={t('Git Bundle Layout')}
            initialValue={GIT_LAYOUTS.directory}
          >
            <Radio.Group
              options={[
                { value: GIT_LAYOUTS.directory, label: t('Structured Directory (Diff-friendly)') },
                { value: GIT_LAYOUTS.singleFile, label: t('Single JSON File') },
              ]}
            />
          </Form.Item>
        </>
      ) : null}
    </>
  );
}

export function MigrationExportFieldset() {
  const t = useT();
  const channel = Form.useWatch(['config', 'channel']) as string | undefined;

  return (
    <>
      <Form.Item
        name={['config', 'profileId']}
        label={t('Migration Profile ID')}
        extra={t('Optional: load selection and destination defaults from a saved Migration Profile.')}
      >
        <InputNumber style={{ width: '100%' }} min={1} />
      </Form.Item>

      <TransportSourceFields />

      {channel === CHANNELS.git ? (
        <>
          <Form.Item name={['config', 'git', 'commitMessage']} label={t('Commit Message')}>
            <Input placeholder="chore(migration): automated NocoBase export" />
          </Form.Item>
          <Form.Item name={['config', 'git', 'push']} valuePropName="checked" initialValue={false}>
            <Checkbox>{t('Push commit to remote origin')}</Checkbox>
          </Form.Item>
        </>
      ) : null}

      <Form.Item name={['config', 'ignoreFail']} valuePropName="checked" initialValue={false}>
        <Checkbox>{t('Ignore failed execution and continue workflow')}</Checkbox>
      </Form.Item>
    </>
  );
}

export function MigrationValidateFieldset() {
  const t = useT();
  return (
    <>
      <TransportSourceFields />
      <Form.Item name={['config', 'failOnConflicts']} valuePropName="checked" initialValue={false}>
        <Checkbox>{t('Fail validation when field schema conflicts are detected')}</Checkbox>
      </Form.Item>
      <Form.Item name={['config', 'ignoreFail']} valuePropName="checked" initialValue={false}>
        <Checkbox>{t('Ignore failed execution and continue workflow')}</Checkbox>
      </Form.Item>
    </>
  );
}

export function MigrationImportFieldset() {
  const t = useT();
  return (
    <>
      <TransportSourceFields />
      <Form.Item name={['config', 'overwrite']} valuePropName="checked" initialValue={false}>
        <Checkbox>{t('Overwrite existing items')}</Checkbox>
      </Form.Item>
      <Form.Item name={['config', 'preserveWorkflowEnabled']} valuePropName="checked" initialValue={false}>
        <Checkbox>{t('Preserve workflow enabled state')}</Checkbox>
      </Form.Item>
      <Form.Item name={['config', 'ignoreFail']} valuePropName="checked" initialValue={false}>
        <Checkbox>{t('Ignore failed execution and continue workflow')}</Checkbox>
      </Form.Item>
    </>
  );
}
