// SPDX-License-Identifier: Apache-2.0

import { PluginS3PrivateStorageServer } from '../plugin';

/**
 * Minimal ACL mock that can answer can() queries.
 */
function createACL(permissions: Record<string, string[]> = {}) {
  return {
    can: ({ resource, action, roles }: { resource: string; action: string; roles: string[] }) => {
      const allowed = permissions[`${resource}:${action}`];
      if (!allowed) return null;
      const hasRole = roles.some((r) => allowed.includes(r));
      if (!hasRole) return null;
      return { resource, action, params: {} };
    },
    allow: () => {},
  };
}

describe('checkParentCollectionAccess', () => {
  it('returns false when no parent collection references the attachment', async () => {
    const app: any = {
      pm: { get: () => ({ registerStorageType: () => {} }) },
      resourceManager: { registerActionHandler: () => {}, getResource: () => null },
      acl: createACL({ 'posts:view': ['member'] }),
      on: () => {},
      environment: null,
      log: {
        child: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
      },
      context: { reqId: 'test' },
      db: {
        collections: new Map([
          [
            'posts',
            {
              name: 'posts',
              fields: new Map([
                [
                  'attachments',
                  {
                    type: 'belongsToMany',
                    options: {
                      target: 'attachments',
                      through: 'posts_attachments',
                      otherKey: 'attachmentId',
                      foreignKey: 'postId',
                    },
                  },
                ],
              ]),
              model: { name: 'Post', primaryKeyAttribute: 'id' },
            },
          ],
        ]),
        getCollection: (name: string) => {
          const col = app.db.collections.get(name);
          return col
            ? {
                ...col,
                repository: {
                  find: async () => [],
                  count: async () => 0,
                },
              }
            : null;
        },
      },
    };

    const plugin = new PluginS3PrivateStorageServer(app, {
      name: 'plugin-s3-private-storage',
      packageName: 'plugin-s3-private-storage',
    });

    const result = await (plugin as any).checkParentCollectionAccess('999', 'attachments', ['member']);
    expect(result).toBe(false);
  });

  it('returns true when the attachment is referenced in an accessible parent', async () => {
    const app: any = {
      pm: { get: () => ({ registerStorageType: () => {} }) },
      resourceManager: { registerActionHandler: () => {}, getResource: () => null },
      acl: createACL({ 'posts:view': ['member'] }),
      on: () => {},
      environment: null,
      log: {
        child: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
      },
      context: { reqId: 'test' },
      db: {
        collections: new Map([
          [
            'posts',
            {
              name: 'posts',
              fields: new Map([
                [
                  'attachments',
                  {
                    type: 'belongsToMany',
                    options: {
                      target: 'attachments',
                      through: 'posts_attachments',
                      otherKey: 'attachmentId',
                      foreignKey: 'postId',
                    },
                  },
                ],
              ]),
              model: { name: 'Post', primaryKeyAttribute: 'id' },
            },
          ],
        ]),
        getCollection: (name: string) => {
          if (name === 'posts_attachments') {
            return {
              name: 'posts_attachments',
              model: { name: 'PostsAttachments', primaryKeyAttribute: 'id' },
              repository: {
                find: async () => [{ get: (k: string) => (k === 'postId' ? 42 : undefined) }],
                count: async () => 1,
              },
            };
          }
          const col = app.db.collections.get(name);
          if (!col) return null;
          return {
            ...col,
            repository: {
              find: async () => [],
              count: async () => 1,
            },
          };
        },
      },
    };

    const plugin = new PluginS3PrivateStorageServer(app, {
      name: 'plugin-s3-private-storage',
      packageName: 'plugin-s3-private-storage',
    });

    const result = await (plugin as any).checkParentCollectionAccess('1', 'attachments', ['member']);

    expect(result).toBe(true);
  });

  it('returns false when the user has no view permission on the parent', async () => {
    const app: any = {
      pm: { get: () => ({ registerStorageType: () => {} }) },
      resourceManager: { registerActionHandler: () => {}, getResource: () => null },
      acl: createACL({}),
      on: () => {},
      environment: null,
      log: {
        child: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
      },
      context: { reqId: 'test' },
      db: {
        collections: new Map([
          [
            'posts',
            {
              name: 'posts',
              fields: new Map([
                [
                  'attachments',
                  {
                    type: 'belongsToMany',
                    options: {
                      target: 'attachments',
                      through: 'posts_attachments',
                      otherKey: 'attachmentId',
                      foreignKey: 'postId',
                    },
                  },
                ],
              ]),
              model: { name: 'Post', primaryKeyAttribute: 'id' },
            },
          ],
        ]),
        getCollection: () => null,
      },
    };

    const plugin = new PluginS3PrivateStorageServer(app, {
      name: 'plugin-s3-private-storage',
      packageName: 'plugin-s3-private-storage',
    });

    const result = await (plugin as any).checkParentCollectionAccess('1', 'attachments', ['guest']);
    expect(result).toBe(false);
  });

  it('fails closed without request context even when an attachment grant exists', async () => {
    const app: any = {
      pm: { get: () => ({ registerStorageType: () => {} }) },
      resourceManager: { registerActionHandler: () => {}, getResource: () => null },
      acl: createACL({ 'attachments:view': ['member'] }),
      on: () => {},
      environment: null,
      log: {
        child: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
      },
      context: { reqId: 'test' },
      db: {
        collections: new Map(),
        getCollection: () => null,
      },
    };

    const plugin = new PluginS3PrivateStorageServer(app, {
      name: 'plugin-s3-private-storage',
      packageName: 'plugin-s3-private-storage',
    });

    const result = await (plugin as any).checkParentCollectionAccess('1', 'attachments', ['member']);

    expect(result).toBe(false);
  });

  it('supports belongsTo relations, Sequelize model.associations foreignKey, and fallback to file collection view permission when unreferenced', async () => {
    const app: any = {
      pm: { get: () => ({ registerStorageType: () => {} }) },
      resourceManager: { registerActionHandler: () => {}, getResource: () => null },
      acl: createACL({
        'ocrDemoInvoices:view': ['member'],
        'documents:view': ['member'],
        'attachments:view': ['member'],
      }),
      on: () => {},
      environment: null,
      log: {
        child: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
      },
      context: { reqId: 'test' },
      db: {
        collections: new Map([
          [
            'ocrDemoInvoices',
            {
              name: 'ocrDemoInvoices',
              fields: new Map([
                [
                  'invoicePdf',
                  {
                    name: 'invoicePdf',
                    type: 'belongsToMany',
                    options: {
                      target: 'attachments',
                      through: 'invoices_attachments',
                    },
                  },
                ],
              ]),
              model: {
                name: 'ocrDemoInvoices',
                primaryKeyAttribute: 'id',
                associations: {
                  invoicePdf: { foreignKey: 'ocrDemoInvoiceId', otherKey: 'attachmentId' },
                },
              },
            },
          ],
          [
            'documents',
            {
              name: 'documents',
              fields: new Map([
                [
                  'file',
                  {
                    name: 'file',
                    type: 'belongsTo',
                    options: {
                      target: 'attachments',
                      foreignKey: 'fileId',
                    },
                  },
                ],
              ]),
              model: { name: 'documents', primaryKeyAttribute: 'id' },
            },
          ],
        ]),
        getCollection: (name: string) => {
          if (name === 'invoices_attachments') {
            return {
              name: 'invoices_attachments',
              repository: {
                find: async ({ filter }: any) =>
                  String(filter.attachmentId) === '10'
                    ? [{ get: (k: string) => (k === 'ocrDemoInvoiceId' ? 77 : undefined) }]
                    : [],
              },
            };
          }
          if (name === 'ocrDemoInvoices') {
            return {
              name: 'ocrDemoInvoices',
              model: { primaryKeyAttribute: 'id' },
              repository: { count: async () => 1 },
            };
          }
          if (name === 'documents') {
            return {
              name: 'documents',
              model: { primaryKeyAttribute: 'id' },
              repository: {
                count: async ({ filter }: any) => {
                  const raw = filter?.$and ? filter.$and[0] : filter;
                  return String(raw?.fileId) === '20' ? 1 : 0;
                },
              },
            };
          }
          return null;
        },
        getRepository: (name: string) =>
          name === 'attachments'
            ? {
                findOne: async ({ filterByTk }: any) => (String(filterByTk) === '30' ? { id: 30 } : null),
              }
            : null,
      },
    };

    const plugin = new PluginS3PrivateStorageServer(app, {
      name: 'plugin-s3-private-storage',
      packageName: 'plugin-s3-private-storage',
    });

    const ctx = { db: app.db, state: { currentRoles: ['member'], currentUser: { id: 5 } } };
    // 1) belongsToMany with camelCase association foreignKey ocrDemoInvoiceId
    expect(await (plugin as any).checkParentCollectionAccess('10', 'attachments', ['member'], ctx)).toBe(true);
    // 2) belongsTo (m2o) parent relation
    expect(await (plugin as any).checkParentCollectionAccess('20', 'attachments', ['member'], ctx)).toBe(true);
    // 3) Standalone attachment unreferenced by any parent falls back to attachments:view
    expect(await (plugin as any).checkParentCollectionAccess('30', 'attachments', ['member'], ctx)).toBe(true);
  });
});
