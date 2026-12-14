// SPDX-License-Identifier: Apache-2.0

import { expect, it, vi } from 'vitest';
import PluginFilePreviewAuthClient from '../index';

interface PreviewDescriptor {
  match: (file: unknown) => boolean;
  getThumbnailURL?: (file: unknown) => string | null;
}

const registries = vi.hoisted(() => ({
  legacy: { add: vi.fn<[PreviewDescriptor], void>() },
  modern: { add: vi.fn<[PreviewDescriptor], void>() },
}));

vi.mock('@nocobase/client', () => ({
  Plugin: class {},
  attachmentFileTypes: { add: vi.fn() },
}));
vi.mock('@nocobase/plugin-file-manager/client', () => ({ filePreviewTypes: registries.legacy }));
vi.mock('@nocobase/plugin-file-manager/client-v2', () => ({ filePreviewTypes: registries.modern }));
vi.mock('../AIFilePreviewAction', () => ({ registerFilePreviewAIWorkContext: vi.fn() }));
vi.mock('../../shared/DocumentPreviewModal', () => ({ DocumentPreviewController: class {} }));

it('registers image previews in both client registries using normalized MIME types or extensions', async () => {
  await new PluginFilePreviewAuthClient({}, {} as never).load();
  for (const registry of [registries.legacy, registries.modern]) {
    const descriptor = registry.add.mock.calls.map(([entry]) => entry).find((entry) => entry.getThumbnailURL);
    expect(descriptor).toBeDefined();
    expect(descriptor.match({ mimetype: 'IMAGE/TIFF; charset=utf-8' })).toBe(true);
    expect(descriptor.match({ type: 'file', filename: 'picture.avif' })).toBe(true);
    expect(descriptor.match({ originFileObj: new Blob(['test'], { type: 'image/webp' }) })).toBe(true);
    expect(descriptor.match({ mimetype: 'image/' })).toBe(false);
    expect(descriptor.match({ mimetype: 'application/pdf' })).toBe(false);
  }
});
