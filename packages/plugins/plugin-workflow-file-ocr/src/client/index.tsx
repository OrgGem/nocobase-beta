/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client';
import { Instruction } from '@nocobase/plugin-workflow/client';
class OcrInstruction extends Instruction {
  title = '{{t("File OCR", { ns: "plugin-workflow-file-ocr" })}}';
  type = 'file-ocr';
  group = 'extended';
  description = '{{t("Process an authenticated OCR request", { ns: "plugin-workflow-file-ocr" })}}';
}
export default class extends Plugin {
  async load() {
    this.app.pm
      .get<{ registerInstruction(name: string, instruction: typeof OcrInstruction): void }>('workflow')
      ?.registerInstruction('file-ocr', OcrInstruction);
  }
}
