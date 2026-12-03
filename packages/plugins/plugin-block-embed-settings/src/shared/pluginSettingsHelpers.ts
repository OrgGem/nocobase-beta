// SPDX-License-Identifier: Apache-2.0

export interface PluginSettingsLookupManager {
  has: (name: string) => boolean;
  get?: (name: string, filterAuth?: boolean) => unknown;
  getSetting?: (name: string) => unknown;
  getPluginSettingsName?: (pluginName: string) => string;
}

export function getPluginNameCandidates(
  manager: PluginSettingsLookupManager | undefined,
  pluginName?: string,
): string[] {
  if (!pluginName) return [];

  const candidates = new Set<string>();
  const addCandidate = (value?: string) => {
    if (!value) return;
    candidates.add(value);
    const linked = manager?.getPluginSettingsName?.(value);
    if (linked) {
      candidates.add(linked);
    }
  };

  addCandidate(pluginName);

  if (pluginName.startsWith('plugin-') && pluginName.length > 'plugin-'.length) {
    addCandidate(pluginName.slice('plugin-'.length));
  } else if (!pluginName.includes('.') && !pluginName.includes(':')) {
    addCandidate(`plugin-${pluginName}`);
  }

  return Array.from(candidates);
}

export function isPluginSettingsRegistered(
  manager: PluginSettingsLookupManager | undefined,
  pluginName?: string,
): boolean {
  if (!pluginName || !manager) return false;
  if (manager.has(pluginName)) return true;
  return Boolean(manager.getSetting?.(pluginName));
}

export function resolvePluginSettingsName(
  manager: PluginSettingsLookupManager | undefined,
  pluginName?: string,
): string | undefined {
  if (!pluginName) return undefined;
  if (!manager) return pluginName;

  const candidates = getPluginNameCandidates(manager, pluginName);
  for (const candidate of candidates) {
    if (manager.has(candidate)) {
      return candidate;
    }
  }

  for (const candidate of candidates) {
    if (manager.getSetting?.(candidate)) {
      return candidate;
    }
  }

  return pluginName;
}

export function resolveSelectedPluginTabs<TTab extends { value: string }>(
  tabOptions: readonly TTab[],
  enabledTabKeys: string[] | undefined,
  rawPluginName: string | undefined,
  resolvedPluginName: string | undefined,
  manager?: PluginSettingsLookupManager,
): TTab[] {
  if (!Array.isArray(enabledTabKeys)) {
    return [...tabOptions];
  }
  if (enabledTabKeys.length === 0 || tabOptions.length === 0) {
    return [];
  }

  const aliases = new Set<string>([
    ...getPluginNameCandidates(manager, rawPluginName),
    ...getPluginNameCandidates(manager, resolvedPluginName),
  ]);
  const acceptedKeys = new Set<string>();

  for (const rawKey of enabledTabKeys) {
    if (typeof rawKey !== 'string' || !rawKey) continue;
    acceptedKeys.add(rawKey);

    if (!resolvedPluginName) continue;

    for (const alias of aliases) {
      if (rawKey.startsWith(`${alias}.`)) {
        const suffix = rawKey.slice(alias.length + 1);
        acceptedKeys.add(`${resolvedPluginName}.${suffix}`);
        if (suffix === 'index' && tabOptions.length === 1 && tabOptions[0].value === resolvedPluginName) {
          acceptedKeys.add(resolvedPluginName);
        }
      }
    }

    if (aliases.has(rawKey) && tabOptions.length === 1 && tabOptions[0].value === `${resolvedPluginName}.index`) {
      acceptedKeys.add(`${resolvedPluginName}.index`);
    }
  }

  return tabOptions.filter((tab) => acceptedKeys.has(tab.value));
}

export function isTransientRequestError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;

  const err = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown };
  };

  if (err.name === 'AbortError' || err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
    return false;
  }

  const status = typeof err.response?.status === 'number' ? err.response.status : err.status;
  if (typeof status === 'number') {
    return status >= 500 || status === 408 || status === 425 || status === 429;
  }

  return true;
}
