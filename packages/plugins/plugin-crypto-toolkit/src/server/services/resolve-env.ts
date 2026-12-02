/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

const ENV_TEMPLATE_RE = /\{\{\s*\$env\.([a-zA-Z0-9_]+)\s*\}\}/g;

export type EnvVariableGetter = (name: string) => string | undefined;

/**
 * Expand `{{$env.NAME}}` references. Only the braced syntax is supported so
 * literal values can never be partially rewritten; unknown variables are left
 * untouched.
 */
export function resolveEnvValue(
  val: string | null | undefined,
  getEnvVal: EnvVariableGetter,
): string | null | undefined {
  if (!val || typeof val !== 'string') return val;
  return val.replace(ENV_TEMPLATE_RE, (match, name) => getEnvVal(name) ?? match);
}

export function isEnvTemplate(val: string | null | undefined): boolean {
  if (!val || typeof val !== 'string') return false;
  return new RegExp(ENV_TEMPLATE_RE.source).test(val);
}

export function createEnvGetter(app: unknown): EnvVariableGetter {
  return (name: string) => {
    const envService = (
      app as {
        environment?: {
          getVariable?: (n: string) => unknown;
          getVariables?: () => Record<string, unknown> | undefined;
        };
      }
    ).environment;
    let value: unknown;
    if (envService) {
      if (typeof envService.getVariable === 'function') {
        value = envService.getVariable(name);
      }
      // The real NocoBase Environment class exposes getVariables() (a name->value map),
      // not getVariable(name). Fall back to the map so DB-stored secret env vars resolve.
      if (value == null && typeof envService.getVariables === 'function') {
        value = envService.getVariables()?.[name];
      }
    }
    if (value != null) return String(value);
    const fromProcess = process.env[name];
    return fromProcess == null ? undefined : fromProcess;
  };
}

interface EnvAppLike {
  environment?: {
    setVariable?: (name: string, value: string, options?: { isSecret?: boolean }) => void;
  };
  aesEncryptor?: {
    decrypt?: (cipherText: string) => Promise<string>;
  };
  db?: {
    getRepository?: (name: string) =>
      | {
          findOne?: (opts: Record<string, unknown>) => Promise<{
            get?: (field: string) => unknown;
            type?: unknown;
            value?: unknown;
          } | null>;
        }
      | undefined;
  };
}

/**
 * HA-safe environment variable lookup: checks in-memory `app.environment` and `process.env`
 * first, then falls back to the `environmentVariables` table (decrypting `secret` rows via
 * `app.aesEncryptor` and caching into `app.environment`) when another cluster node created
 * or rotated a secret that has not yet propagated to this node's memory.
 */
export async function resolveEnvVarAsync(app: unknown, name: string): Promise<string | undefined> {
  const cached = createEnvGetter(app)(name);
  if (cached !== undefined) return cached;

  try {
    const typedApp = app as EnvAppLike | null | undefined;
    const repo = typedApp?.db?.getRepository?.('environmentVariables');
    if (!repo || typeof repo.findOne !== 'function') return undefined;

    const row = await repo.findOne({ filter: { name } });
    if (!row) return undefined;
    const rawValue = typeof row.get === 'function' ? row.get('value') : row.value;
    if (rawValue == null) return undefined;
    const rowType = String((typeof row.get === 'function' ? row.get('type') : row.type) ?? 'default');
    const isSecret = rowType === 'secret';
    let plain = String(rawValue);
    if (isSecret && typeof typedApp?.aesEncryptor?.decrypt === 'function') {
      plain = await typedApp.aesEncryptor.decrypt(plain);
    }
    typedApp?.environment?.setVariable?.(name, plain, { isSecret });
    return plain;
  } catch {
    return undefined;
  }
}
