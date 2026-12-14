/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import { Pool } from 'pg';
import { moneyHttp } from './http';
import { loadSettings, oidcClient } from './oidc';
import { MoneyStore } from './store';
import { ExpenseService } from './expenses';

const rpaMoneyRole = 'r_rpa_money';

interface AccountDbLike {
  getRepository(name: string): {
    findOne(options: Record<string, unknown>): Promise<{ get(key: string): unknown } | null>;
  };
}

export async function resolveRpaMoneyAccount(db: AccountDbLike, id: string) {
  const assignment = await db.getRepository('rolesUsers').findOne({
    filter: { userId: id, roleName: rpaMoneyRole },
    fields: ['userId'],
  });
  if (!assignment) return;

  const user = await db
    .getRepository('users')
    .findOne({ filterByTk: id, fields: ['id', 'nickname', 'username', 'passwordChangeTz'] });
  if (!user) return;
  return {
    name: String(user.get('nickname') || user.get('username') || id).trim() || id,
    passwordChangedAt: Number(user.get('passwordChangeTz') || 0),
  };
}

export default class PluginRpaMoney extends Plugin {
  private cleanupPool?: () => Promise<void>;

  async load() {
    let pool: Pool | undefined;
    const createServices = () => {
      const settings = loadSettings();
      const url = process.env.RPA_MONEY_DATABASE_URL;
      if (!url) throw new Error('RPA Money database is unconfigured');
      pool = new Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
      pool.on('error', () => this.app.log.warn('RPA Money database connection interrupted'));
      const store = new MoneyStore(pool);
      return {
        ...settings,
        expenses: new ExpenseService(pool),
        store,
        oidc: oidcClient(settings, store),
        account: (id: string) => resolveRpaMoneyAccount(this.db, id),
      };
    };
    let services: ReturnType<typeof createServices> | undefined;
    this.app.use(
      moneyHttp(
        () => (services ??= createServices()),
        (key) => String(this.t(key, { returnObjects: false })),
      ),
      {
        tag: 'rpa-money-api',
        before: 'dataSource',
        after: 'bodyParser',
      },
    );
    const closePool = async () => {
      services = undefined;
      const current = pool;
      pool = undefined;
      await current?.end();
    };
    this.cleanupPool = closePool;
    this.app.on('beforeStop', closePool);
    this.app.on('beforeReload', closePool);
  }

  async afterDisable() {
    await this.cleanupPool?.();
  }
}
