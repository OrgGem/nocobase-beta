// SPDX-License-Identifier: Apache-2.0

import { defineCollection } from '@nocobase/database';

export default defineCollection({
  name: 'databasePlusManagerSettings',
  fields: [
    {
      name: 'paginationMode',
      type: 'string',
      required: true,
      defaultValue: 'offset',
    },
    {
      name: 'defaultLimit',
      type: 'integer',
      defaultValue: 50,
    },
    {
      name: 'collectionModes',
      type: 'json',
      defaultValue: {},
    },
  ],
});
