/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { DataTypes } from '@nocobase/database';
import { Migration } from '@nocobase/server';

/**
 * Migration 4: add modern cryptography, PQC HPKE, Sign-then-Encrypt (`aud`),
 * HMAC-SHA384, and TLS 1.3 PQC / mTLS fields to `apiRoutes`.
 */
export default class extends Migration {
  on = 'afterLoad';

  async up() {
    const collection = this.app.db.getCollection('apiRoutes');
    if (!collection) return;
    const tableName = collection.model.tableName;
    const qi = this.app.db.sequelize.getQueryInterface();

    try {
      const table = (await qi.describeTable(tableName)) as Record<string, unknown>;
      const columnsToAdd: Array<[string, Record<string, unknown>]> = [
        ['hybridEncryptKeyName', { type: DataTypes.STRING, allowNull: true }],
        ['hybridDecryptKeyName', { type: DataTypes.STRING, allowNull: true }],
        ['aadBindingEnabled', { type: DataTypes.BOOLEAN, allowNull: true, defaultValue: false }],
        ['payloadSignEnabled', { type: DataTypes.BOOLEAN, allowNull: true, defaultValue: false }],
        ['payloadSignKeyName', { type: DataTypes.STRING, allowNull: true }],
        ['payloadVerifyKeyName', { type: DataTypes.STRING, allowNull: true }],
        ['payloadRecipientId', { type: DataTypes.STRING, allowNull: true }],
        ['hmacAlgorithm', { type: DataTypes.STRING, allowNull: true, defaultValue: 'sha256' }],
        ['tlsMinVersion', { type: DataTypes.STRING, allowNull: true, defaultValue: 'TLSv1.3' }],
        ['mtlsEnabled', { type: DataTypes.BOOLEAN, allowNull: true, defaultValue: false }],
        ['mtlsClientCertPem', { type: DataTypes.TEXT, allowNull: true }],
        ['mtlsClientKeyName', { type: DataTypes.STRING, allowNull: true }],
        ['mtlsCaCertPem', { type: DataTypes.TEXT, allowNull: true }],
        ['inboundMtlsThumbprint', { type: DataTypes.STRING, allowNull: true }],
      ];

      for (const [colName, spec] of columnsToAdd) {
        if (!table[colName]) {
          await qi.addColumn(tableName, colName, spec);
        }
      }
    } catch (error) {
      this.app.logger?.warn?.(
        `[api-manager] modern crypto migration skipped or deferred to collection sync: ${(error as Error).message}`,
      );
    }
  }
}
