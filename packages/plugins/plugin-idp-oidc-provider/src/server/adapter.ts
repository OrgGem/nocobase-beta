// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { Repository } from '@nocobase/database';
import type { AdapterPayload, ClientMetadata } from 'oidc-provider';
import { Op } from 'sequelize';
import { SecretBox } from './crypto';

export type ResolveClient = (id: string) => Promise<ClientMetadata | undefined>;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function createAdapter(
  repo: Repository,
  box: SecretBox,
  resolveClient: ResolveClient,
  InvalidGrant: new (message?: string) => Error,
) {
  let nextCleanupAt = 0;
  return class DatabaseAdapter {
    constructor(private readonly model: string) {}

    async upsert(id: string, payload: AdapterPayload, expiresIn?: number) {
      await repo.model.upsert(
        {
          model: this.model,
          oidcId: digest(id),
          payload: box.seal(JSON.stringify(payload), `${this.model}:${digest(id)}`),
          uid: payload.uid || null,
          grantId: payload.grantId || null,
          clientId: payload.clientId || null,
          accountId: payload.accountId || null,
          expiresAt: expiresIn === undefined ? null : Math.floor(Date.now() / 1000) + expiresIn,
          consumedAt: payload.consumed || null,
        },
        { conflictFields: ['model', 'oidcId'] },
      );
      const now = Math.floor(Date.now() / 1000);
      if (now >= nextCleanupAt) {
        nextCleanupAt = now + 3600;
        await repo.model.destroy({ where: { expiresAt: { [Op.lte]: now } } });
      }
    }

    private async lookup(filter: Record<string, unknown>) {
      const record = await repo.model.findOne({ where: { model: this.model, ...filter } });
      if (!record) return undefined;
      const expiresAt = Number(record.get('expiresAt'));
      if (expiresAt && expiresAt <= Math.floor(Date.now() / 1000)) return undefined;
      const payload = JSON.parse(
        box.open(String(record.get('payload')), `${this.model}:${record.get('oidcId')}`),
      ) as AdapterPayload;
      if (record.get('consumedAt')) payload.consumed = Number(record.get('consumedAt'));
      if (payload.clientId && !(await resolveClient(payload.clientId))) return undefined;
      return payload;
    }

    async find(id: string) {
      if (this.model === 'Client') return resolveClient(id);
      return this.lookup({ oidcId: digest(id) });
    }

    async findByUid(uid: string) {
      return this.lookup({ uid });
    }

    async findByUserCode() {
      return undefined;
    }

    async consume(id: string) {
      // A conditional database update makes code/refresh consumption single-use across all application nodes.
      const [count] = await repo.model.update(
        { consumedAt: Math.floor(Date.now() / 1000) },
        {
          where: {
            model: this.model,
            oidcId: digest(id),
            consumedAt: null,
            expiresAt: { [Op.gt]: Math.floor(Date.now() / 1000) },
          },
        },
      );
      if (count !== 1) {
        const replayed = await repo.model.findOne({ where: { model: this.model, oidcId: digest(id) } });
        const grantId = replayed?.get('grantId');
        if (replayed?.get('consumedAt') && typeof grantId === 'string') {
          // A competing request may have read the token before the winner consumed it. Revoke the grant as well,
          // so even a successor token saved after this deletion cannot survive concurrent replay detection.
          await repo.model.destroy({
            where: { [Op.or]: [{ grantId }, { model: 'Grant', oidcId: digest(grantId) }] },
          });
        }
        throw new InvalidGrant('The authorization grant has already been used or expired');
      }
    }

    async destroy(id: string) {
      await repo.model.destroy({ where: { model: this.model, oidcId: digest(id) } });
    }

    async revokeByGrantId(grantId: string) {
      await repo.model.destroy({ where: { grantId } });
    }
  };
}
