import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import type { Registry, RegistryItem } from 'shadcn/schema';

import registryShadcnData from '../../registry-shadcn.json';
import {
  PLATE_DEFAULT_REGISTRY_BASE,
  type PlateRegistryBase,
} from './plate-registry-styles';

type RegistryMetadataFile = {
  generation: string;
  registries: Record<PlateRegistryBase, Registry>;
};

export const registryShadcn = registryShadcnData as unknown as Registry;

const PLATE_REGISTRY_NAMESPACE = '@plate/';
const SHADCN_REGISTRY_NAMESPACE = '@shadcn/';
const shadcnRegistryNames = new Set(
  registryShadcn.items.map((item) => item.name)
);
export const shadcnItemsByName = new Map(
  registryShadcn.items.map((item) => [item.name, item])
);

let cachedPlateRegistry: {
  itemsByName: Map<string, RegistryItem>;
  mtimeMs: number;
  names: Set<string>;
  path: string;
  registry: Registry;
} | null = null;

function resolveRegistryMetadataPath() {
  const appPath = path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'src/__registry__/registry-metadata.json'
  );
  if (
    existsSync(
      /* turbopackIgnore: true */
      appPath
    )
  ) {
    return appPath;
  }

  const repoPath = path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'apps/www/src/__registry__/registry-metadata.json'
  );
  if (
    existsSync(
      /* turbopackIgnore: true */
      repoPath
    )
  ) {
    return repoPath;
  }

  return appPath;
}

function readRegistryMetadataMtime(metadataPath: string) {
  try {
    return statSync(
      /* turbopackIgnore: true */
      metadataPath
    ).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(
        `Registry metadata not found at ${metadataPath}. Run pnpm --filter www build:registry.`,
        { cause: error }
      );
    }
    throw error;
  }
}

export function getPlateRegistryState() {
  if (
    cachedPlateRegistry &&
    process.env.NEXT_PHASE === 'phase-production-build'
  ) {
    return cachedPlateRegistry;
  }

  const metadataPath = resolveRegistryMetadataPath();
  const mtimeMs = readRegistryMetadataMtime(metadataPath);

  if (
    cachedPlateRegistry &&
    cachedPlateRegistry.path === metadataPath &&
    cachedPlateRegistry.mtimeMs === mtimeMs
  ) {
    return cachedPlateRegistry;
  }

  const parsed = JSON.parse(
    readFileSync(
      /* turbopackIgnore: true */
      metadataPath,
      'utf-8'
    )
  ) as RegistryMetadataFile;
  const registry = parsed.registries[PLATE_DEFAULT_REGISTRY_BASE];

  cachedPlateRegistry = {
    itemsByName: new Map(registry.items.map((item) => [item.name, item])),
    mtimeMs,
    names: new Set(registry.items.map((item) => item.name)),
    path: metadataPath,
    registry,
  };

  return cachedPlateRegistry;
}

export function resolveRegistryDependency(
  name: string,
  isShadcnContext?: boolean
) {
  if (name.startsWith(PLATE_REGISTRY_NAMESPACE)) {
    return {
      isShadcn: false,
      name: name.slice(PLATE_REGISTRY_NAMESPACE.length),
    };
  }

  if (name.startsWith(SHADCN_REGISTRY_NAMESPACE)) {
    return {
      isShadcn: true,
      name: name.slice(SHADCN_REGISTRY_NAMESPACE.length),
    };
  }

  if (isShadcnContext) {
    return { isShadcn: true, name };
  }

  if (getPlateRegistryState().names.has(name)) {
    return { isShadcn: false, name };
  }

  if (shadcnRegistryNames.has(name)) {
    return { isShadcn: true, name };
  }

  return { isShadcn: false, name };
}

// A dependency list holds `@plate/<name>` for a Plate item and a bare name for
// a shadcn item; check-registry-source rejects a bare name shadcn lacks.
export function resolveRegistryEdge(edge: string) {
  if (edge.startsWith(PLATE_REGISTRY_NAMESPACE)) {
    return {
      isShadcn: false,
      name: edge.slice(PLATE_REGISTRY_NAMESPACE.length),
    };
  }

  return {
    isShadcn: true,
    name: edge.startsWith(SHADCN_REGISTRY_NAMESPACE)
      ? edge.slice(SHADCN_REGISTRY_NAMESPACE.length)
      : edge,
  };
}

export function getSeenKey(name: string, isShadcn?: boolean) {
  return `${isShadcn ? 'shadcn' : 'plate'}:${name}`;
}

export function normalizeRegistryFilePath(filePath: string) {
  return filePath.startsWith('src/registry/')
    ? filePath
    : `src/registry/${filePath}`;
}

export function getRegistryDefinition(name: string, isShadcn?: boolean) {
  return isShadcn
    ? shadcnItemsByName.get(name)
    : getPlateRegistryState().itemsByName.get(name);
}

export function resolveRegistrySourceFile(appRoot: string, filePath: string) {
  const relativePath = filePath.replace(/^src\/registry\//, '');

  if (
    path.isAbsolute(relativePath) ||
    relativePath.split(/[\\/]/).includes('..')
  ) {
    throw new Error(`Invalid registry file path: ${filePath}`);
  }

  return path.join(appRoot, 'src/registry', relativePath);
}
