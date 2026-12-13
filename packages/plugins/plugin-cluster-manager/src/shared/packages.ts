/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export interface WorkerPackageMap {
  apt?: string[];
  npm?: string[];
  python?: string[];
}

export interface CustomPackageMap {
  python?: string[];
  node?: string[];
  npm?: string[];
}

export interface WorkerPackagePreset {
  key: string;
  label: string;
  description: string;
  packages: Required<WorkerPackageMap>;
}

// Keep defaults lean for NocoBase app/worker nodes; AI Sandbox runtime libraries are baked into nocobase-ai-sandbox-runtime.
export const DEFAULT_WORKER_PACKAGES: Required<WorkerPackageMap> = {
  apt: ['git'],
  python: [],
  npm: [],
};

export const WORKER_PACKAGE_PRESETS: ReadonlyArray<WorkerPackagePreset> = [
  {
    key: 'git',
    label: 'Git Manager',
    description: 'CLI binary required by plugin-git-manager on stock NocoBase images',
    packages: {
      apt: ['git'],
      python: [],
      npm: [],
    },
  },
  {
    key: 'file-search-pageindex',
    label: 'File Search (PageIndex)',
    description: 'Python runtime and PageIndex packages used by plugin-file-search',
    packages: {
      apt: ['python3', 'python3-pip', 'python3-venv'],
      python: ['pageindex', 'litellm', 'pymupdf', 'PyPDF2', 'python-dotenv'],
      npm: [],
    },
  },
  {
    key: 'local-ocr',
    label: 'Local OCR (Tesseract)',
    description: 'System binaries for local Tesseract/PDF OCR in plugin-file-preview-auth',
    packages: {
      apt: ['tesseract-ocr', 'tesseract-ocr-vie', 'poppler-utils'],
      python: [],
      npm: [],
    },
  },
];

export function normalizePackages(packages?: Array<string | undefined>): string[] {
  if (!Array.isArray(packages)) return [];
  return Array.from(
    new Set(
      packages
        .filter((pkg): pkg is string => typeof pkg === 'string')
        .map((pkg) => pkg.trim())
        .filter(Boolean),
    ),
  );
}

export function parsePackageText(value: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(value)) return normalizePackages(value);
  if (typeof value !== 'string') return normalizePackages(fallback);
  const parsed = value
    .split(/[\n,]/)
    .map((pkg) => pkg.trim())
    .filter(Boolean);
  return normalizePackages(parsed);
}

export function formatPackageText(packages?: string[]): string {
  return normalizePackages(packages).join('\n');
}

export function packagesFromConfig(config: {
  aptPackages?: unknown;
  pythonPackages?: unknown;
  npmPackages?: unknown;
}): WorkerPackageMap {
  return {
    apt: parsePackageText(config.aptPackages, DEFAULT_WORKER_PACKAGES.apt),
    python: parsePackageText(config.pythonPackages, DEFAULT_WORKER_PACKAGES.python),
    npm: parsePackageText(config.npmPackages, DEFAULT_WORKER_PACKAGES.npm),
  };
}
