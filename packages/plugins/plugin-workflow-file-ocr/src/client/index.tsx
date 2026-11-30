/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { FileSearchOutlined } from '@ant-design/icons';
import { Plugin } from '@nocobase/client';
import { Instruction, type VariableOption } from '@nocobase/plugin-workflow/client';
import { OcrFields, buildOcrVariables } from '../client-v2';

class OcrInstruction extends Instruction {
  title = '{{t("File OCR", { ns: "plugin-workflow-file-ocr" })}}';
  type = 'file-ocr';
  group = 'extended';
  icon = (<FileSearchOutlined />);
  description = '{{t("Process an authenticated OCR request", { ns: "plugin-workflow-file-ocr" })}}';
  FieldsetLoader = async () => ({ default: OcrFields });
  useVariables(node: { key: string; title?: string }): VariableOption {
    return buildOcrVariables(node);
  }
}
export default class extends Plugin {
  async load() {
    this.app.pm
      .get<{ registerInstruction(name: string, instruction: typeof OcrInstruction): void }>('workflow')
      ?.registerInstruction('file-ocr', OcrInstruction);
  }
}
