/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

declare module 'adm-zip' {
  export type ZipEntry = {
    entryName: string;
    isDirectory: boolean;
    header: {
      size: number;
      compressedSize: number;
      time: Date;
    };
    getData(): Buffer;
  };

  export default class AdmZip {
    addFile(entryName: string, content: Buffer, comment?: string, attr?: number): ZipEntry;
    getEntries(): ZipEntry[];
    readAsText(entry: ZipEntry, encoding?: BufferEncoding): string;
    toBuffer(): Buffer;
    extractAllTo(targetPath: string, overwrite?: boolean, keepOriginalPermission?: boolean): void;
    constructor(buffer?: Buffer | string);
  }
}
