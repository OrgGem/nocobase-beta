/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * DUMMY COLLECTION
 * This collection is created to prevent NocoBase workflow/ACL from throwing the error:
 * '[Workflow pre-action]: collection "filePreviewAuth" not found'
 *
 * Since 'filePreviewAuth' is registered as a resourcer in plugin.ts, NocoBase
 * implicitly looks for a collection with the same name.
 * We set dumpRules: 'skip' and avoid timestamps to ensure this collection
 * is completely ignored during backups/migrations and doesn't pollute the actual DB.
 */
export default {
  name: 'filePreviewAuth',
  dumpRules: 'skip',
  autoGenId: true,
  createdAt: false,
  updatedAt: false,
  fields: [
    {
      name: 'name',
      type: 'string',
    },
  ],
};
