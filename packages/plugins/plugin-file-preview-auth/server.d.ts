import { Plugin } from '@nocobase/server';

export interface OcrRect {
  x: number;
  y: number;
  width: number;
  height: number;
  unit: string;
}

export interface OcrWordItem {
  id: string;
  key: string;
  value: string;
  page: number;
  confidence: number;
  rect: OcrRect;
  status: string;
}

export declare class TesseractRunner {
  constructor(app?: unknown, options?: { commandTimeoutMs?: number; maxPdfPages?: number });
  runOcr(
    filePath: string,
    attachmentId: number | string,
    signal?: AbortSignal,
  ): Promise<{ pages: Array<{ page_number: number; items: OcrWordItem[] }> }>;
}

export declare class PluginFilePreviewAuthServer extends Plugin {}

export default PluginFilePreviewAuthServer;
