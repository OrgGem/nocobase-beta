/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { generateKeyPairSync } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { verifyArtifactBinding } from '../services/artifact-verifier';
import { FilesystemArtifactStore } from '../services/filesystem-artifact-store';
import { SignatureService } from '../services/signature-service';
import { MarkdownSkillService } from '../services/markdown-skill-service';
import type { RegistryModel } from '../services/model-values';
import type { RegistryDatabase, RegistryRepository } from '../services/repository-types';
import { parseSkillMarkdownFrontmatter, splitSkillMarkdown } from '../services/skill-markdown-meta';

function model(values: Record<string, unknown>): RegistryModel {
  return { get: (attribute: string) => values[attribute] };
}

function repository(overrides: Partial<RegistryRepository> = {}): RegistryRepository {
  return {
    find: vi.fn().mockResolvedValue([]),
    findOne: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue(model({ id: 'created' })),
    update: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    count: vi.fn().mockResolvedValue(0),
    ...overrides,
  };
}

function createService(repositories: Record<string, RegistryRepository>) {
  const database: RegistryDatabase = {
    getRepository(name: string): RegistryRepository {
      return repositories[name];
    },
  };
  return new MarkdownSkillService(database, {} as never, {} as never);
}

describe('skill markdown frontmatter', () => {
  it('parses declared metadata from the skill file', () => {
    const content =
      '---\nname: report\ndescription: "Builds reports"\nversion: 1.2.0\nverbose: true\n---\nBody text.\n';
    expect(parseSkillMarkdownFrontmatter(content)).toEqual({
      name: 'report',
      description: 'Builds reports',
      version: '1.2.0',
      verbose: true,
    });
  });

  it('returns an empty object when the skill file has no frontmatter', () => {
    expect(parseSkillMarkdownFrontmatter('# Title\nBody')).toEqual({});
  });

  it('splits the frontmatter from the markdown body', () => {
    const content = '---\nversion: 2.0.0\n---\nBody text.\n';
    expect(splitSkillMarkdown(content)).toEqual({
      frontmatter: { version: '2.0.0' },
      body: 'Body text.\n',
    });
  });

  it('keeps content without frontmatter entirely in the body', () => {
    expect(splitSkillMarkdown('Body only')).toEqual({ frontmatter: {}, body: 'Body only' });
  });
});

describe('MarkdownSkillService.getSkillDetail', () => {
  const content = '---\nversion: 1.1.0\ndescription: Builds reports from data.\n---\nFollow these steps.\n';

  it('returns skill.md metadata and the published version history', async () => {
    const skill = model({
      id: 'skill-1',
      ownerId: 'user-1',
      namespace: 'acme',
      slug: 'report',
      displayName: 'Report',
      description: '',
      content,
      tags: [],
      visibility: 'shared',
      status: 'published',
      packageId: 'package-1',
    });
    const markdownSkills = repository({ findOne: vi.fn().mockResolvedValue(skill) });
    const versionFind = vi.fn().mockResolvedValue([
      model({
        id: 'version-2',
        version: '1.1.0',
        channel: 'stable',
        status: 'published',
        changelog: 'New',
        publishedAt: '2026-08-02T00:00:00.000Z',
      }),
      model({
        id: 'version-1',
        version: '1.0.0',
        channel: 'stable',
        status: 'yanked',
        changelog: '',
        publishedAt: '2026-08-01T00:00:00.000Z',
      }),
    ]);
    const versions = repository({ find: versionFind });
    const service = createService({ skillRegistryMarkdownSkills: markdownSkills, skillRegistryVersions: versions });

    const detail = await service.getSkillDetail('skill-1', 'user-1');

    expect(detail.markdown.frontmatter).toEqual({ version: '1.1.0', description: 'Builds reports from data.' });
    expect(detail.markdown.body).toBe('Follow these steps.\n');
    expect(detail.versions.map((version) => version.version)).toEqual(['1.1.0', '1.0.0']);
    expect(detail.versions[1].changelog).toBeNull();
    expect(versionFind).toHaveBeenCalledWith({ filter: { packageId: 'package-1' }, sort: ['-publishedAt', '-id'] });
  });

  it('returns no versions before the skill is published', async () => {
    const skill = model({ id: 'skill-1', ownerId: 'user-1', content: 'No frontmatter.', packageId: null });
    const markdownSkills = repository({ findOne: vi.fn().mockResolvedValue(skill) });
    const versions = repository();
    const service = createService({ skillRegistryMarkdownSkills: markdownSkills, skillRegistryVersions: versions });

    const detail = await service.getSkillDetail('skill-1', 'user-1');

    expect(detail.versions).toEqual([]);
    expect(detail.markdown.body).toBe('No frontmatter.');
    expect(versions.find).not.toHaveBeenCalled();
  });

  it('denies access to users who do not own the skill', async () => {
    const skill = model({ id: 'skill-1', ownerId: 'user-1', content: 'Body' });
    const markdownSkills = repository({ findOne: vi.fn().mockResolvedValue(skill) });
    const service = createService({ skillRegistryMarkdownSkills: markdownSkills });

    await expect(service.getSkillDetail('skill-1', 'user-2')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
  });
});

describe('MarkdownSkillService access control', () => {
  function sharedSkill(overrides: Record<string, unknown> = {}): RegistryModel {
    return model({
      id: 'skill-1',
      ownerId: 'user-1',
      content: 'Body',
      status: 'published',
      visibility: 'shared',
      packageId: 'package-1',
      ...overrides,
    });
  }

  function accessService(skill: RegistryModel, shareRecord: RegistryModel | null = null) {
    const markdownSkills = repository({ findOne: vi.fn().mockResolvedValue(skill) });
    const shares = repository({ findOne: vi.fn().mockResolvedValue(shareRecord) });
    const versions = repository();
    return {
      service: createService({
        skillRegistryMarkdownSkills: markdownSkills,
        skillRegistryPackageShares: shares,
        skillRegistryVersions: versions,
      }),
      shares,
    };
  }

  it('allows the owner to read the skill', async () => {
    const { service } = accessService(sharedSkill());

    const skill = await service.getSkill('skill-1', 'user-1');

    expect(skill.get('id')).toBe('skill-1');
  });

  it('allows a shared user with a package share record', async () => {
    const { service, shares } = accessService(sharedSkill(), model({ id: 'share-1' }));

    const skill = await service.getSkill('skill-1', 'user-2');

    expect(skill.get('id')).toBe('skill-1');
    expect(shares.findOne).toHaveBeenCalledWith({ filter: { packageId: 'package-1', userId: 'user-2' } });
  });

  it('denies a shared user without a package share record', async () => {
    const { service } = accessService(sharedSkill(), null);

    await expect(service.getSkill('skill-1', 'user-2')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
  });

  it('denies access to private skills even when a share record exists', async () => {
    const { service } = accessService(sharedSkill({ visibility: 'private' }), model({ id: 'share-1' }));

    await expect(service.getSkill('skill-1', 'user-2')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
  });

  it('denies access to unpublished shared skills without a package binding', async () => {
    const { service } = accessService(sharedSkill({ packageId: null }), model({ id: 'share-1' }));

    await expect(service.getSkill('skill-1', 'user-2')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
  });

  it('skips the access check when no user id is provided', async () => {
    const { service, shares } = accessService(sharedSkill());

    const skill = await service.getSkill('skill-1');

    expect(skill.get('id')).toBe('skill-1');
    expect(shares.findOne).not.toHaveBeenCalled();
  });

  it('keeps management actions exclusive to the owner even with a valid share', async () => {
    const { service, shares } = accessService(sharedSkill(), model({ id: 'share-1' }));
    const denied = { code: 'FORBIDDEN', status: 403 };
    await expect(service.share('skill-1', 'user-3', 'user-2')).rejects.toMatchObject(denied);
    await expect(service.unshare('skill-1', 'user-2', 'user-2')).rejects.toMatchObject(denied);
    await expect(service.listShares('skill-1', 'user-2')).rejects.toMatchObject(denied);
    await expect(
      service.publish({ markdownSkillId: 'skill-1', publishedById: 'user-2', version: '2.0.0' }),
    ).rejects.toMatchObject(denied);
    expect(shares.create).not.toHaveBeenCalled();
    expect(shares.destroy).not.toHaveBeenCalled();
  });

  it('does not permit sharing a private or withdrawn skill', async () => {
    const { service } = accessService(sharedSkill({ visibility: 'private' }));
    await expect(service.share('skill-1', 'user-2', 'user-1')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const draft = accessService(sharedSkill({ status: 'draft' }), model({ id: 'old-share' }));
    await expect(draft.service.share('skill-1', 'user-2', 'user-1')).rejects.toMatchObject({
      code: 'MARKDOWN_SKILL_NOT_PUBLISHED',
    });
    await expect(draft.service.getSkill('skill-1', 'user-2')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('synchronizes visibility and revokes shares in the same transaction as the edit', async () => {
    const skills = repository({ findOne: vi.fn().mockResolvedValue(sharedSkill()) });
    const packages = repository({ findOne: vi.fn().mockResolvedValue(model({ id: 'package-1', ownerId: 'user-1' })) });
    const shares = repository();
    const repositories: Record<string, RegistryRepository> = {
      skillRegistryMarkdownSkills: skills,
      skillRegistryPackages: packages,
      skillRegistryPackageShares: shares,
      skillRegistrySourceItems: repository(),
    };
    const transaction = { id: 'tx' };
    const service = new MarkdownSkillService(
      {
        getRepository: (name) => repositories[name],
        sequelize: { transaction: (handler) => handler(transaction) },
      },
      {} as never,
      {} as never,
    );
    await service.updateSkill('skill-1', { visibility: 'private' }, 'user-1');
    expect(packages.update).toHaveBeenCalledWith({
      filterByTk: 'package-1',
      transaction,
      values: { visibility: 'private' },
    });
    expect(shares.destroy).toHaveBeenCalledWith({ filter: { packageId: 'package-1' }, transaction });
    expect(skills.update).toHaveBeenCalledWith({
      filterByTk: 'skill-1',
      transaction,
      values: { visibility: 'private' },
    });
  });

  it('prevents a bound skill from silently changing package identity', async () => {
    const { service } = accessService(sharedSkill({ slug: 'report' }));
    await expect(service.updateSkill('skill-1', { slug: 'different' }, 'user-1')).rejects.toMatchObject({
      code: 'PACKAGE_IDENTITY_COLLISION',
      status: 409,
    });
  });

  it('returns skill detail to a shared user', async () => {
    const { service } = accessService(sharedSkill(), model({ id: 'share-1' }));

    const detail = await service.getSkillDetail('skill-1', 'user-2');

    expect(detail.skill.get('id')).toBe('skill-1');
    expect(detail.markdown.body).toBe('Body');
    expect(detail.versions).toEqual([]);
  });
});

describe('MarkdownSkillService writes', () => {
  it('uses deterministic ordering, limit and offset for the owner page', async () => {
    const skills = repository({ count: vi.fn().mockResolvedValue(42) });
    const service = createService({ skillRegistryMarkdownSkills: skills });
    await expect(service.listOwnSkills(1, 3, 20)).resolves.toEqual({ rows: [], count: 42 });
    expect(skills.find).toHaveBeenCalledWith({
      filter: { ownerId: 1 },
      sort: ['-updatedAt', '-id'],
      limit: 20,
      offset: 40,
    });
    expect(skills.count).toHaveBeenCalledWith({ filter: { ownerId: 1 } });
  });

  it.each([null, 'user-1', 'user-2'])('rejects a source-owned package with ownerId %s', async (ownerId) => {
    const skill = model({ id: 'skill-1', namespace: 'acme', slug: 'report', ownerId: 'user-1', content: 'Body' });
    const packages = repository({ findOne: vi.fn().mockResolvedValue(model({ id: 'pkg', ownerId })) });
    const service = createService({
      skillRegistryMarkdownSkills: repository({ findOne: vi.fn().mockResolvedValue(skill) }),
      skillRegistryPackages: packages,
      skillRegistrySourceItems: repository({ findOne: vi.fn().mockResolvedValue(model({ id: 'source-item' })) }),
    });
    await expect(
      service.publish({ markdownSkillId: 'skill-1', version: '2.0.0', publishedById: 'user-1' }),
    ).rejects.toMatchObject({ code: 'PACKAGE_IDENTITY_COLLISION', status: 409 });
    expect(packages.update).not.toHaveBeenCalled();
  });

  it('only retries a matching live Markdown release and repairs stale package visibility', async () => {
    const skill = model({
      id: 'skill-1',
      ownerId: 'user-1',
      namespace: 'acme',
      slug: 'report',
      displayName: 'Report',
      content: 'Instructions',
      visibility: 'private',
      packageId: 'package-1',
      status: 'published',
    });
    const pkg = model({ id: 'package-1', ownerId: 'user-1', status: 'published', visibility: 'shared' });
    const packages = repository({ findOne: vi.fn().mockResolvedValue(pkg) });
    const versions = repository({
      create: vi.fn(async ({ values }: { values: Record<string, unknown> }) => model({ ...values, id: 'v1' })),
    });
    const shares = repository();
    const repositories: Record<string, RegistryRepository> = {
      skillRegistryMarkdownSkills: repository({ findOne: vi.fn().mockResolvedValue(skill) }),
      skillRegistryPackages: packages,
      skillRegistrySourceItems: repository(),
      skillRegistryVersions: versions,
      skillRegistryArtifacts: repository(),
      skillRegistryPackageShares: shares,
    };
    const store = {
      keyForDigestGeneration: vi.fn().mockReturnValue('key'),
      putAt: vi.fn().mockResolvedValue({ storageKey: 'key', sizeBytes: 10 }),
    };
    const service = new MarkdownSkillService(
      { getRepository: (name) => repositories[name] },
      store as never,
      { signEnvelope: () => null } as never,
    );
    const request = { markdownSkillId: 'skill-1', publishedById: 'user-1', version: '1.0.0', channel: 'beta' };
    const existing = await service.publish(request);
    vi.mocked(versions.findOne).mockResolvedValue(existing);
    expect(await service.publish(request)).toBe(existing);
    expect(packages.update).toHaveBeenLastCalledWith(expect.objectContaining({ values: { visibility: 'private' } }));
    expect(shares.destroy).toHaveBeenCalledWith(expect.objectContaining({ filter: { packageId: 'package-1' } }));
    const conflict = { code: 'VERSION_IMMUTABLE', status: 409 };
    await expect(service.publish({ ...request, channel: 'stable' })).rejects.toMatchObject(conflict);
    vi.mocked(versions.findOne).mockResolvedValue(
      model({ candidateDigest: existing.get('candidateDigest'), channel: 'beta', status: 'yanked' }),
    );
    await expect(service.publish(request)).rejects.toMatchObject(conflict);
    expect(store.putAt).toHaveBeenCalledTimes(1);
    expect(versions.create).toHaveBeenCalledTimes(1);
  });

  it('publishes version-bound ZIPs that pass artifact and signature verification', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'registry-markdown-signing-'));
    const keys = generateKeyPairSync('ed25519');
    vi.stubEnv(
      'SKILL_REGISTRY_SIGNING_PRIVATE_KEY',
      keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    );
    vi.stubEnv('SKILL_REGISTRY_SIGNING_PUBLIC_KEY', keys.publicKey.export({ type: 'spki', format: 'pem' }).toString());
    vi.stubEnv('SKILL_REGISTRY_SIGNING_KEY_ID', 'markdown-test');
    try {
      const skills = repository({
        findOne: vi.fn().mockResolvedValue(
          model({
            id: 'skill-1',
            ownerId: 'user-1',
            namespace: 'acme',
            slug: 'report',
            displayName: 'Report',
            content: '# Instructions\nSynthetic test.',
            visibility: 'private',
          }),
        ),
      });
      const packages = repository({
        findOne: vi.fn().mockResolvedValue(model({ id: 'package-1', ownerId: 'user-1' })),
      });
      const artifacts = repository({
        create: vi.fn(async ({ values }: { values: Record<string, unknown> }) =>
          model({ ...values, id: 'artifact-1' }),
        ),
      });
      const versions = repository({
        create: vi.fn(async ({ values }: { values: Record<string, unknown> }) => model({ ...values, id: 'version-1' })),
      });
      const repositories: Record<string, RegistryRepository> = {
        skillRegistryMarkdownSkills: skills,
        skillRegistrySourceItems: repository(),
        skillRegistryPackages: packages,
        skillRegistryArtifacts: artifacts,
        skillRegistryVersions: versions,
      };
      const database: RegistryDatabase = { getRepository: (name) => repositories[name] };
      const store = new FilesystemArtifactStore(directory);
      const signatures = new SignatureService();
      const service = new MarkdownSkillService(database, store, signatures);
      const digests: string[] = [];
      for (const version of ['1.0.0', '1.1.0']) {
        const published = await service.publish({ markdownSkillId: 'skill-1', version, publishedById: 'user-1' });
        const artifactValues = vi.mocked(artifacts.create).mock.calls.at(-1)?.[0].values;
        expect(artifactValues).toBeDefined();
        const bytes = await store.read(String(artifactValues?.storageKey));
        const envelope = {
          packageName: 'acme/report',
          version,
          manifestDigest: String(published.get('manifestDigest')),
          artifactDigest: String(published.get('artifactDigest')),
        };
        const checked = verifyArtifactBinding(bytes, {
          ...envelope,
          runtime: 'instruction',
          entrypoint: 'skill.md',
          manifest: published.get('manifest'),
          artifactManifestDigest: String(artifactValues?.manifestDigest),
        });
        expect(checked.manifest.version).toBe(version);
        expect(checked.files.get('skill.md')?.toString()).toContain('Synthetic test.');
        expect(signatures.verifyEnvelope(envelope, String(published.get('registrySignature')), 'markdown-test')).toBe(
          true,
        );
        expect(
          signatures.verifyEnvelope(
            { ...envelope, version: '9.0.0' },
            String(published.get('registrySignature')),
            'markdown-test',
          ),
        ).toBe(false);
        digests.push(envelope.artifactDigest);
      }
      expect(new Set(digests).size).toBe(2);
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('returns the saved model rather than the repository update result', async () => {
    const before = model({ id: 'skill-1', ownerId: 'user-1', content: 'Before' });
    const after = model({ id: 'skill-1', ownerId: 'user-1', content: 'After' });
    const skills = repository({ findOne: vi.fn().mockResolvedValueOnce(before).mockResolvedValueOnce(after) });
    const service = createService({ skillRegistryMarkdownSkills: skills });
    expect(await service.updateSkill('skill-1', { content: 'After' }, 'user-1')).toBe(after);
    expect(skills.update).toHaveBeenCalledWith({ filterByTk: 'skill-1', values: { content: 'After' } });
  });

  it('locks the complete package identity before publishing', async () => {
    const skills = repository({
      findOne: vi.fn().mockResolvedValue(
        model({
          id: 'skill-1',
          ownerId: 'user-1',
          namespace: 'acme',
          slug: 'report',
          content: 'Instructions',
        }),
      ),
    });
    const tryAcquire = vi.fn().mockRejectedValue(new Error('busy'));
    const service = new MarkdownSkillService({ getRepository: () => skills }, {} as never, {} as never, { tryAcquire });
    await expect(
      service.publish({ markdownSkillId: 'skill-1', version: '1.0.0', publishedById: 'user-1' }),
    ).rejects.toMatchObject({
      code: 'REGISTRY_OPERATION_BUSY',
    });
    expect(tryAcquire).toHaveBeenCalledWith('skill-registry:package-identity:acme/report', 0);
  });
});
