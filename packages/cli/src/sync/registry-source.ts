import fs from 'node:fs/promises';
import path from 'node:path';

import { isEnoentError } from '../shared/safe-path';
import {
  assertSecureUrl,
  expandEnvTemplate,
  readRequiredEnvToken,
  secureFetchJson,
} from '../shared/secure-fetch';
import {
  type ComponentsJson,
  ComponentsJsonSchema,
  type ShadcnRegistryItem,
  ShadcnRegistryItemSchema,
  type SyncRegistryOptions,
  type TrackedItemSource,
  type UiSyncStateV1,
  UiSyncStateV1Schema,
} from './schemas';

export async function readOptionalComponentsJson(
  cwd: string
): Promise<ComponentsJson | null> {
  const filePath = path.join(cwd, 'components.json');
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return ComponentsJsonSchema.parse(JSON.parse(raw));
  } catch (error) {
    if (isEnoentError(error)) {
      return null;
    }
    throw new Error(
      `Failed to parse components.json: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

export async function readOptionalState(
  statePath: string
): Promise<UiSyncStateV1 | null> {
  try {
    const raw = await fs.readFile(statePath, 'utf-8');
    return UiSyncStateV1Schema.parse(JSON.parse(raw));
  } catch (error) {
    if (isEnoentError(error)) {
      return null;
    }
    throw new Error(
      `Failed to read sync state at ${statePath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

export async function readOptionalText(
  filePath: string
): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch (error) {
    if (isEnoentError(error)) {
      return null;
    }
    throw error;
  }
}

function buildItemRequest(
  itemSpecifier: string,
  options: Readonly<{
    componentsConfig: ComponentsJson | null;
    env: Readonly<Record<string, string | undefined>>;
    registry?: string;
    style?: string;
    tokenEnv?: string;
  }>
): { headers: Record<string, string>; itemName: string; url: string } {
  const style =
    options.style ?? options.componentsConfig?.style ?? 'ui-sdk-nova';
  const namespaceMatch = /^(@[a-z0-9-]+)\/([a-z0-9-]+)$/.exec(itemSpecifier);

  if (options.registry) {
    const itemName = namespaceMatch ? namespaceMatch[2] : itemSpecifier;
    if (!/^[a-z0-9-]+$/.test(itemName)) {
      throw new Error(`Invalid registry item name: ${itemSpecifier}`);
    }
    let url = options.registry;
    if (url.includes('{style}')) {
      url = url.replaceAll('{style}', encodeURIComponent(style));
    }
    if (url.includes('{name}')) {
      url = url.replaceAll('{name}', encodeURIComponent(itemName));
    } else {
      url = `${url.replace(/\/+$/, '')}/${encodeURIComponent(itemName)}.json`;
    }
    const headers: Record<string, string> = {};
    if (options.tokenEnv) {
      headers.Authorization = `Bearer ${readRequiredEnvToken(options.tokenEnv, options.env)}`;
    }
    return { headers, itemName, url };
  }

  if (namespaceMatch) {
    const [, namespace, itemName] = namespaceMatch;
    const configEntry = options.componentsConfig?.registries?.[namespace];
    if (!configEntry) {
      throw new Error(
        `Registry namespace "${namespace}" is not configured in components.json and --registry was not passed.`
      );
    }
    const rawTemplate =
      typeof configEntry === 'string' ? configEntry : configEntry.url;
    let url = expandEnvTemplate(
      rawTemplate,
      options.env,
      `components.json registries.${namespace}.url`
    );
    url = url
      .replaceAll('{style}', encodeURIComponent(style))
      .replaceAll('{name}', encodeURIComponent(itemName));

    const headers: Record<string, string> = {};
    if (typeof configEntry !== 'string' && configEntry.headers) {
      for (const [key, val] of Object.entries(configEntry.headers)) {
        headers[key] = expandEnvTemplate(
          val,
          options.env,
          `components.json registries.${namespace}.headers.${key}`
        );
      }
    }
    if (options.tokenEnv) {
      headers.Authorization = `Bearer ${readRequiredEnvToken(options.tokenEnv, options.env)}`;
    }
    if (typeof configEntry !== 'string' && configEntry.params) {
      const parsed = assertSecureUrl(url);
      for (const [key, val] of Object.entries(configEntry.params)) {
        parsed.searchParams.set(
          key,
          expandEnvTemplate(
            val,
            options.env,
            `components.json registries.${namespace}.params.${key}`
          )
        );
      }
      url = parsed.toString();
    }

    return { headers, itemName: itemSpecifier, url };
  }

  throw new Error(
    `No registry configured for "${itemSpecifier}". Pass --registry <url>, --registry-dir <dir>, or use @namespace/item configured in components.json.`
  );
}

export async function loadRegistryItem(
  itemSpecifier: string,
  options: Readonly<{
    componentsConfig: ComponentsJson | null;
    cwd: string;
    env: Readonly<Record<string, string | undefined>>;
    fetchImpl?: typeof fetch;
    registry?: string;
    registryDir?: string;
    style?: string;
    tokenEnv?: string;
  }>
): Promise<ShadcnRegistryItem> {
  if (options.registryDir) {
    const bareName = itemSpecifier.includes('/')
      ? (itemSpecifier.split('/').at(-1) ?? '')
      : itemSpecifier;
    if (!/^[a-z0-9-]+$/.test(bareName)) {
      throw new Error(`Invalid registry item name: ${itemSpecifier}`);
    }
    const dir = path.resolve(options.cwd, options.registryDir);
    const style = options.style ?? options.componentsConfig?.style;
    const candidates = [
      ...(style ? [path.join(dir, style, `${bareName}.json`)] : []),
      path.join(dir, `${bareName}.json`),
    ];
    for (const candidate of candidates) {
      try {
        const raw = await fs.readFile(candidate, 'utf-8');
        return ShadcnRegistryItemSchema.parse(JSON.parse(raw));
      } catch (error) {
        if (isEnoentError(error)) {
          continue;
        }
        throw error;
      }
    }
    throw new Error(
      `Registry item "${itemSpecifier}" not found in ${options.registryDir}.`
    );
  }

  const req = buildItemRequest(itemSpecifier, options);
  return secureFetchJson(req.url, {
    fetchImpl: options.fetchImpl,
    headers: req.headers,
    schema: ShadcnRegistryItemSchema,
  });
}

export function resolveItemSource(
  specifier: string,
  options: SyncRegistryOptions,
  existingState: UiSyncStateV1 | null,
  defaultStyle: string | undefined
): TrackedItemSource {
  if (options.registryDir) {
    return {
      registryDir: options.registryDir,
      ...(defaultStyle ? { style: defaultStyle } : {}),
    };
  }
  if (options.registry) {
    return {
      registry: options.registry,
      ...(defaultStyle ? { style: defaultStyle } : {}),
    };
  }

  const saved = existingState?.items?.[specifier];
  if (saved) {
    return {
      ...saved,
      ...(options.style ? { style: options.style } : {}),
    };
  }

  // Legacy state files without per-item `items` map fall back to top-level registry.
  if (existingState && !specifier.startsWith('@')) {
    if (existingState.registry.startsWith('local:')) {
      return {
        registryDir: existingState.registry.slice('local:'.length),
        ...(defaultStyle ? { style: defaultStyle } : {}),
      };
    }
    if (existingState.registry !== 'components.json') {
      return {
        registry: existingState.registry,
        ...(defaultStyle ? { style: defaultStyle } : {}),
      };
    }
  }

  return defaultStyle ? { style: defaultStyle } : {};
}
