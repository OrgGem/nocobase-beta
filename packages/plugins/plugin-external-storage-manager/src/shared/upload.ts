// SPDX-License-Identifier: Apache-2.0

import type { UploadFile } from 'antd';

export async function uploadAndGetRemaining(
  files: UploadFile[],
  upload: (files: File[]) => Promise<unknown>,
): Promise<UploadFile[]> {
  const selected = files.flatMap((file) => (file.originFileObj ? [file.originFileObj] : []));
  if (!selected.length) return files;
  const response = await upload(selected);
  // Both hooks unwrap the HTTP response once. NocoBase can also wrap the action's own { data } body.
  const results = response && typeof response === 'object' && 'data' in response ? response.data : response;
  // extStorage:upload returns one result per file in multipart order. Filenames can repeat or be normalized.
  if (!Array.isArray(results) || results.length !== selected.length) return files;
  let index = 0;
  return files.filter((file) => !file.originFileObj || results[index++]?.success !== true);
}
