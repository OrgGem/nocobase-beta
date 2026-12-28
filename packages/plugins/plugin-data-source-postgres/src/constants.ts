/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * Constants shared between client and server
 */

export const DATA_SOURCE_TYPE = 'postgres-external';

export const NAMESPACE = 'plugin-data-source-postgres';

export const DEFAULT_PORT = 5432;

export const DEFAULT_SCHEMA = 'public';

export const LIST_SAVED_CONNECTIONS_ACTION = 'dataSources:listPostgresConnections';

export interface SavedPostgresConnection {
  key: string;
  displayName: string;
  host: string;
  port: number;
  database: string;
  schema: string;
  username: string;
  ssl: boolean;
  hasPassword: boolean;
  hasSslCa: boolean;
}

export const POSTGRES_TRIGGER = 'postgres-notify';
export const POSTGRES_CHANNEL = 'nocobase_changes';
