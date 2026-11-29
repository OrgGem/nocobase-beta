/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client-v2';
import { Instruction } from '@nocobase/plugin-workflow/client-v2';
import React from 'react';
import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';

function OcrFields() {
  const { t } = useTranslation('plugin-workflow-file-ocr');
  return (
    <Alert
      type="info"
      showIcon
      message={t('This node processes the file attached to the OCR request. No additional configuration is required.')}
    />
  );
}

class OcrInstruction extends Instruction {
  title = '{{t("File OCR", { ns: "plugin-workflow-file-ocr" })}}';
  type = 'file-ocr';
  group = 'extended';
  description = '{{t("Process an authenticated OCR request", { ns: "plugin-workflow-file-ocr" })}}';
  FieldsetLoader = async () => ({ default: OcrFields });
}
export default class extends Plugin {
  async load() {
    this.app.pm
      .get<{ registerInstruction(name: string, instruction: typeof OcrInstruction): void }>('workflow')
      ?.registerInstruction('file-ocr', OcrInstruction);
  }
}
