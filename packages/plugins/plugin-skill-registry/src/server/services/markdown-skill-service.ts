/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { packageSearchClauses } from '../../common/search';
import { buildArtifact } from './artifact-builder';
import { candidateDigest } from './canonical-json';
import { RegistryError } from '../contracts/errors';
import type { RegistrySkillManifestV1 } from '../contracts/types';
import { getString, type RegistryModel } from './model-values';
import {
  artifactOperationLockKey,
  packageIdentityLockKey,
  runRegistryOperation,
  tryRunRegistryOperation,
  type RegistryOperationLockManager,
} from './operation-lock';
import type { RegistryDatabase } from './repository-types';
import { withTransaction } from './repository-types';
import { SignatureService } from './signature-service';
import { FilesystemArtifactStore } from './filesystem-artifact-store';
import { splitSkillMarkdown, type SkillMarkdownDocument } from './skill-markdown-meta';
import { assertChannel, assertSemver, normalizeIdentity } from './validation';

function modelId(model: RegistryModel): string {
  return getString(model, 'id');
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && error.name === 'SequelizeUniqueConstraintError';
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function positiveInteger(value: string | undefined, fallback: number, maximum: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : fallback;
}

function publishLockTtlMs(): number {
  return positiveInteger(process.env.SKILL_REGISTRY_PUBLISH_LOCK_TTL_MS, 10 * 60 * 1000, 60 * 60 * 1000);
}

export interface MarkdownSkillInput {
  namespace: string;
  slug: string;
  displayName: string;
  description?: string;
  content: string;
  tags?: string[];
  visibility?: 'private' | 'shared';
}

export interface MarkdownSkillValues {
  namespace: string;
  slug: string;
  displayName: string;
  description: string;
  content: string;
  tags: string[];
  visibility: 'private' | 'shared';
}

export interface MarkdownSkillVersionSummary {
  id: string;
  version: string;
  channel: string;
  status: string;
  changelog: string | null;
  publishedAt: unknown;
}

export interface MarkdownSkillDetail {
  skill: RegistryModel;
  markdown: SkillMarkdownDocument;
  versions: MarkdownSkillVersionSummary[];
}

export class MarkdownSkillService {
  constructor(
    private readonly database: RegistryDatabase,
    private readonly artifactStore: FilesystemArtifactStore,
    private readonly signatureService: SignatureService,
    private readonly lockManager?: RegistryOperationLockManager,
  ) {}

  private buildCandidate(skill: RegistryModel) {
    const namespace = normalizeIdentity(getString(skill, 'namespace'), 'namespace');
    const slug = normalizeIdentity(getString(skill, 'slug'), 'slug');
    const displayName = getString(skill, 'displayName');
    const description = getString(skill, 'description');
    const tags = normalizeTags(skill.get('tags'));
    const content = getString(skill, 'content');

    if (!content.trim()) {
      throw new RegistryError('INVALID_MARKDOWN_SKILL', 422, 'Markdown skill content is required.');
    }

    const manifest: RegistrySkillManifestV1 = {
      schemaVersion: 'registry.skill.nocobase.io/v1',
      name: `${namespace}/${slug}`,
      displayName,
      description,
      runtime: { kind: 'instruction', entrypoint: 'skill.md' },
      inputSchema: {},
      outputSchema: {},
      permissions: {},
      dependencies: [],
      compatibility: {},
      tags,
    };

    const files = [{ path: 'skill.md', content: Buffer.from(content, 'utf8') }];
    const digest = candidateDigest(manifest, files);

    return {
      contractVersion: 'registry-candidate/v1' as const,
      source: {
        provider: 'skill-hub' as const,
        sourceId: '',
        externalKey: '',
        revision: digest,
      },
      identity: { namespace, slug },
      manifest,
      files,
      candidateDigest: digest,
    };
  }

  private async getOwnedSkill(
    id: string | number,
    ownerId: string | number,
    transaction?: unknown,
  ): Promise<RegistryModel> {
    const skill = await this.database.getRepository('skillRegistryMarkdownSkills').findOne({
      filterByTk: id,
      transaction,
      lock: Boolean(transaction),
    });
    if (!skill) {
      throw new RegistryError('MARKDOWN_SKILL_NOT_FOUND', 404, 'Markdown skill was not found.');
    }
    if (!ownerId || getString(skill, 'ownerId') !== String(ownerId)) {
      throw new RegistryError('FORBIDDEN', 403, 'Only the owner can manage this markdown skill.');
    }
    return skill;
  }

  private async assertPackageBinding(
    skill: RegistryModel,
    record: RegistryModel | null,
    transaction: unknown,
  ): Promise<void> {
    const binding = getString(skill, 'packageId');
    if (
      !record ||
      getString(record, 'ownerId') !== getString(skill, 'ownerId') ||
      (binding && binding !== modelId(record)) ||
      (await this.database.getRepository('skillRegistrySourceItems').findOne({
        filter: { packageId: modelId(record) },
        transaction,
      }))
    ) {
      throw new RegistryError('PACKAGE_IDENTITY_COLLISION', 409, 'This package is managed by another owner or source.');
    }
  }

  private async setPackageVisibility(packageId: string, visibility: string, transaction: unknown): Promise<void> {
    await this.database.getRepository('skillRegistryPackages').update({
      filterByTk: packageId,
      transaction,
      values: { visibility },
    });
    if (visibility === 'private') {
      await this.database.getRepository('skillRegistryPackageShares').destroy({ filter: { packageId }, transaction });
    }
  }

  private async findPublishedVersion(
    packageId: string,
    version: string,
    transaction?: unknown,
  ): Promise<RegistryModel | null> {
    return this.database.getRepository('skillRegistryVersions').findOne({
      filter: { packageId, version },
      transaction,
    });
  }

  async createSkill(input: MarkdownSkillInput, ownerId: string | number): Promise<RegistryModel> {
    const values = this.normalizeValues(input);
    const existing = await this.database.getRepository('skillRegistryMarkdownSkills').findOne({
      filter: { namespace: values.namespace, slug: values.slug },
    });
    if (existing) {
      throw new RegistryError(
        'MARKDOWN_SKILL_EXISTS',
        409,
        'A markdown skill with this namespace and slug already exists.',
      );
    }
    return this.database.getRepository('skillRegistryMarkdownSkills').create({
      values: {
        ...values,
        ownerId,
        status: 'draft',
      },
    });
  }

  async updateSkill(
    id: string | number,
    input: Partial<MarkdownSkillInput>,
    ownerId: string | number,
  ): Promise<RegistryModel> {
    const values: Partial<MarkdownSkillValues> = {};
    if (input.namespace !== undefined) {
      values.namespace = normalizeIdentity(input.namespace, 'namespace');
    }
    if (input.slug !== undefined) {
      values.slug = normalizeIdentity(input.slug, 'slug');
    }
    if (input.displayName !== undefined) {
      values.displayName = input.displayName.trim();
    }
    if (input.description !== undefined) {
      values.description = input.description;
    }
    if (input.content !== undefined) {
      values.content = input.content;
    }
    if (input.tags !== undefined) {
      values.tags = input.tags;
    }
    if (input.visibility !== undefined) {
      values.visibility = input.visibility;
    }
    await withTransaction(this.database, async (transaction) => {
      const skill = await this.getOwnedSkill(id, ownerId, transaction);
      const packageId = getString(skill, 'packageId');
      if (
        packageId &&
        ((values.namespace !== undefined && values.namespace !== getString(skill, 'namespace')) ||
          (values.slug !== undefined && values.slug !== getString(skill, 'slug')))
      ) {
        throw new RegistryError(
          'PACKAGE_IDENTITY_COLLISION',
          409,
          'A published skill cannot change its package identity.',
        );
      }
      if (packageId && values.visibility) {
        const linked = await this.database.getRepository('skillRegistryPackages').findOne({
          filterByTk: packageId,
          transaction,
          lock: true,
        });
        await this.assertPackageBinding(skill, linked, transaction);
        await this.setPackageVisibility(packageId, values.visibility, transaction);
      }
      await this.database.getRepository('skillRegistryMarkdownSkills').update({ filterByTk: id, values, transaction });
    });
    return this.getSkill(id, ownerId);
  }

  async deleteSkill(id: string | number, ownerId: string | number): Promise<void> {
    await withTransaction(this.database, async (transaction) => {
      const skill = await this.getOwnedSkill(id, ownerId, transaction);
      const packageId = getString(skill, 'packageId');
      if (packageId) {
        await this.database.getRepository('skillRegistryPackageShares').destroy({ filter: { packageId }, transaction });
      }
      await this.database.getRepository('skillRegistryMarkdownSkills').destroy({ filterByTk: id, transaction });
    });
  }

  async getSkill(id: string | number, userId?: string | number): Promise<RegistryModel> {
    const skill = await this.database.getRepository('skillRegistryMarkdownSkills').findOne({
      filterByTk: id,
      appends: ['owner'],
    });
    if (!skill) {
      throw new RegistryError('MARKDOWN_SKILL_NOT_FOUND', 404, 'Markdown skill was not found.');
    }
    if (userId !== undefined && !(await this.canAccessSkill(skill, userId))) {
      throw new RegistryError('FORBIDDEN', 403, 'You do not have access to this markdown skill.');
    }
    return skill;
  }

  async getSkillDetail(id: string | number, userId?: string | number): Promise<MarkdownSkillDetail> {
    const skill = await this.getSkill(id, userId);
    const markdown = splitSkillMarkdown(getString(skill, 'content'));
    const packageId = skill.get('packageId');
    const versionRows = packageId
      ? await this.database.getRepository('skillRegistryVersions').find({
          filter: { packageId },
          sort: ['-publishedAt', '-id'],
        })
      : [];
    const versions = versionRows.map((version) => ({
      id: modelId(version),
      version: getString(version, 'version'),
      channel: getString(version, 'channel'),
      status: getString(version, 'status'),
      changelog: getString(version, 'changelog') || null,
      publishedAt: version.get('publishedAt'),
    }));
    return { skill, markdown, versions };
  }

  async publish(input: {
    markdownSkillId: string | number;
    version: string;
    channel?: string;
    changelog?: string;
    publishedById: string | number;
  }): Promise<RegistryModel> {
    const skill = await this.getOwnedSkill(input.markdownSkillId, input.publishedById);
    const candidate = this.buildCandidate(skill);
    const version = assertSemver(input.version);
    const channel = assertChannel(input.channel || 'stable');
    const namespace = candidate.identity.namespace;
    const slug = candidate.identity.slug;

    const attempted = await tryRunRegistryOperation(
      this.lockManager,
      packageIdentityLockKey(namespace, slug),
      publishLockTtlMs(),
      () => this.publishWithLock(skill, candidate, version, channel, input.changelog, input.publishedById),
    );

    if (!attempted.acquired) {
      throw new RegistryError(
        'REGISTRY_OPERATION_BUSY',
        409,
        'This skill is currently being published. Retry the request.',
      );
    }

    return attempted.value;
  }

  private async publishWithLock(
    originalSkill: RegistryModel,
    candidate: ReturnType<typeof this.buildCandidate>,
    version: string,
    channel: string,
    changelog: string | undefined,
    publishedById: string | number,
  ): Promise<RegistryModel> {
    const namespace = candidate.identity.namespace;
    const slug = candidate.identity.slug;
    const packageName = `${namespace}/${slug}`;

    return runRegistryOperation(
      this.lockManager,
      artifactOperationLockKey(candidate.candidateDigest),
      publishLockTtlMs(),
      async () => {
        return withTransaction(this.database, async (transaction) => {
          const skill = await this.getOwnedSkill(modelId(originalSkill), publishedById, transaction);
          if (this.buildCandidate(skill).candidateDigest !== candidate.candidateDigest) {
            throw new RegistryError('SOURCE_REVISION_CHANGED', 409, 'The skill changed while publish was waiting.');
          }
          const packages = this.database.getRepository('skillRegistryPackages');
          let packageRecord = await packages.findOne({ filter: { namespace, slug }, transaction, lock: true });

          if (packageRecord) {
            await this.assertPackageBinding(skill, packageRecord, transaction);
          } else {
            packageRecord = await packages.create({
              transaction,
              values: {
                namespace,
                slug,
                displayName: candidate.manifest.displayName,
                description: candidate.manifest.description,
                tags: candidate.manifest.tags,
                visibility: getString(skill, 'visibility') || 'shared',
                status: 'draft',
                defaultChannel: 'stable',
                ownerId: skill.get('ownerId'),
              },
            });
          }

          const packageId = modelId(packageRecord);

          const existingVersion = await this.findPublishedVersion(packageId, version, transaction);
          if (existingVersion) {
            if (
              getString(existingVersion, 'candidateDigest') !== candidate.candidateDigest ||
              getString(existingVersion, 'channel') !== channel ||
              getString(existingVersion, 'status') !== 'published' ||
              getString(packageRecord, 'status') !== 'published'
            ) {
              throw new RegistryError(
                'VERSION_IMMUTABLE',
                409,
                'This version cannot be republished. Choose a new version.',
              );
            }
            // Repair bindings and visibility left out of sync by older releases, without changing the artifact.
            const visibility = getString(skill, 'visibility', 'shared');
            if (getString(packageRecord, 'visibility') !== visibility) {
              await this.setPackageVisibility(packageId, visibility, transaction);
            }
            if (getString(skill, 'packageId') !== packageId || getString(skill, 'status') !== 'published') {
              await this.database.getRepository('skillRegistryMarkdownSkills').update({
                filterByTk: modelId(skill),
                values: { packageId, status: 'published' },
                transaction,
              });
            }
            return existingVersion;
          }

          const manifest = { ...candidate.manifest, name: packageName, version };
          const artifact = buildArtifact({ ...candidate, manifest });
          const targetStorageKey = this.artifactStore.keyForDigestGeneration(artifact.digest);
          const storedArtifact = await this.artifactStore.putAt(targetStorageKey, artifact.digest, artifact.content);

          try {
            const signature = this.signatureService.signEnvelope({
              packageName,
              version,
              manifestDigest: artifact.manifestDigest,
              artifactDigest: artifact.digest,
            });

            const artifacts = this.database.getRepository('skillRegistryArtifacts');
            let artifactRecord = await artifacts.findOne({ filter: { digest: artifact.digest }, transaction });
            if (!artifactRecord) {
              artifactRecord = await artifacts.create({
                transaction,
                values: {
                  digest: artifact.digest,
                  storageDriver: 'filesystem',
                  storageKey: storedArtifact.storageKey,
                  format: 'zip',
                  contentType: 'application/zip',
                  sizeBytes: storedArtifact.sizeBytes,
                  expandedSizeBytes: artifact.expandedSizeBytes,
                  manifestDigest: artifact.manifestDigest,
                  verificationStatus: 'verified',
                },
              });
            }

            const versions = this.database.getRepository('skillRegistryVersions');
            const createdVersion = await versions.create({
              transaction,
              values: {
                packageId,
                sourceItemId: null,
                version,
                channel,
                status: 'published',
                sourceRevision: candidate.candidateDigest,
                candidateDigest: candidate.candidateDigest,
                manifest,
                manifestDigest: artifact.manifestDigest,
                runtime: candidate.manifest.runtime.kind,
                entrypoint: candidate.manifest.runtime.entrypoint,
                permissions: candidate.manifest.permissions,
                dependencies: candidate.manifest.dependencies,
                compatibility: candidate.manifest.compatibility,
                changelog: changelog || null,
                artifactId: modelId(artifactRecord),
                artifactDigest: artifact.digest,
                registrySignature: signature,
                signatureKeyId: signature ? this.signatureService.keyId : null,
                validationReport: { artifact: 'verified' },
                publishedById,
                publishedAt: new Date(),
              },
            });

            const packageValues: Record<string, unknown> = {
              status: 'published',
              publishedAt: packageRecord.get('publishedAt') || new Date(),
              displayName: candidate.manifest.displayName,
              description: candidate.manifest.description,
              tags: candidate.manifest.tags,
              visibility: getString(skill, 'visibility') || 'shared',
              ownerId: skill.get('ownerId'),
            };
            if (channel === 'stable') {
              packageValues.latestStableVersionId = modelId(createdVersion);
            }
            await packages.update({ filterByTk: packageId, values: packageValues, transaction });

            await this.database.getRepository('skillRegistryMarkdownSkills').update({
              filterByTk: modelId(skill),
              values: { packageId, status: 'published' },
              transaction,
            });

            return createdVersion;
          } catch (error) {
            const tracked = await this.database.getRepository('skillRegistryArtifacts').findOne({
              filter: { digest: artifact.digest },
            });
            if (!tracked) {
              await this.artifactStore.remove(storedArtifact.storageKey).catch(() => undefined);
            }
            if (isUniqueConstraintError(error)) {
              throw new RegistryError(
                'VERSION_IMMUTABLE',
                409,
                `Version ${version} conflicts with an existing version.`,
              );
            }
            throw error;
          }
        });
      },
    );
  }

  async share(markdownSkillId: string | number, userId: string | number, sharedById: string | number): Promise<void> {
    await withTransaction(this.database, async (transaction) => {
      const skill = await this.getOwnedSkill(markdownSkillId, sharedById, transaction);
      const packageId = getString(skill, 'packageId');
      if (!packageId || getString(skill, 'status') !== 'published') {
        throw new RegistryError('MARKDOWN_SKILL_NOT_PUBLISHED', 409, 'Skill must be published before sharing.');
      }
      if (getString(skill, 'visibility') !== 'shared') {
        throw new RegistryError('FORBIDDEN', 403, 'Private skills cannot be shared.');
      }
      const shares = this.database.getRepository('skillRegistryPackageShares');
      const existing = await shares.findOne({ filter: { packageId, userId }, transaction });
      if (!existing) {
        await shares.create({ values: { packageId, userId }, transaction });
      }
    });
  }

  async unshare(markdownSkillId: string | number, userId: string | number, sharedById: string | number): Promise<void> {
    const skill = await this.getOwnedSkill(markdownSkillId, sharedById);
    const packageId = skill.get('packageId');
    if (!packageId) {
      return;
    }
    await this.database.getRepository('skillRegistryPackageShares').destroy({
      filter: { packageId, userId },
    });
  }

  async listShares(markdownSkillId: string | number, ownerId: string | number): Promise<RegistryModel[]> {
    const skill = await this.getOwnedSkill(markdownSkillId, ownerId);
    const packageId = skill.get('packageId');
    if (!packageId) {
      return [];
    }
    return this.database.getRepository('skillRegistryPackageShares').find({
      filter: { packageId },
      appends: ['user'],
    });
  }

  private normalizeValues(input: MarkdownSkillInput): MarkdownSkillValues {
    return {
      namespace: normalizeIdentity(input.namespace, 'namespace'),
      slug: normalizeIdentity(input.slug, 'slug'),
      displayName: input.displayName.trim(),
      description: input.description?.trim() || '',
      content: input.content,
      tags: normalizeTags(input.tags),
      visibility: input.visibility === 'private' ? 'private' : 'shared',
    };
  }

  private async canAccessSkill(skill: RegistryModel, userId: string | number): Promise<boolean> {
    if (String(skill.get('ownerId')) === String(userId)) {
      return true;
    }
    if (getString(skill, 'visibility') !== 'shared' || getString(skill, 'status') !== 'published') {
      return false;
    }
    const packageId = skill.get('packageId');
    if (!packageId) {
      return false;
    }
    const share = await this.database.getRepository('skillRegistryPackageShares').findOne({
      filter: { packageId, userId },
    });
    return Boolean(share);
  }

  async listOwnSkills(
    userId: string | number,
    page: number,
    pageSize: number,
    q?: string,
  ): Promise<{ rows: RegistryModel[]; count: number }> {
    const repository = this.database.getRepository('skillRegistryMarkdownSkills');
    const filter = { ownerId: userId, ...(q && { $or: packageSearchClauses(q) }) };
    const rows = await repository.find({
      filter,
      sort: ['-updatedAt', '-id'],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
    const count = await repository.count({ filter });
    return { rows, count };
  }
}
