import { Application, Plugin } from '@nocobase/client-v2';

export type DocumentPreviewRecordCollection = 'aiFiles' | 'attachments';

export type DocumentPreviewSource =
  | {
      kind: 'record';
      collection: DocumentPreviewRecordCollection;
      id: string | number;
      displayName?: string;
    }
  | {
      kind: 'skillHub';
      execId: string;
      filename: string;
      displayName?: string;
    }
  | {
      kind: 'extStorage';
      directoryId: string | number;
      path: string;
      displayName?: string;
    };

export interface DocumentPreviewHandle {
  close: () => void;
}

export declare class PluginFilePreviewAuthClient extends Plugin<Record<string, never>, Application> {
  openDocumentPreview(source: DocumentPreviewSource): DocumentPreviewHandle;
  load(): Promise<void>;
}

export default PluginFilePreviewAuthClient;
