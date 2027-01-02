export declare const REGISTRY_CACHE_SCHEMA_VERSION: number;

export declare function listRegistryCacheInputs(
  appRoot: string
): Array<{ absPath: string; key: string }>;

export declare function computeRegistryCacheHash(appRoot: string): string;

export declare function resolveRegistryCacheDir(
  appRoot: string,
  options?: { cacheDir?: string }
): string | null;

export declare function hasRegistryOutputs(appRoot: string): boolean;

export declare function isWorktreeRegistryFresh(
  appRoot: string,
  cacheHash: string
): string | false;

export declare function restoreRegistryFromCache(
  appRoot: string,
  cacheHash: string,
  options?: { cacheDir?: string }
): boolean;

export declare function pruneRegistryCache(
  cacheDir: string,
  keepHash?: string,
  options?: { maxEntries?: number; now?: number }
): void;

export declare function saveRegistryToCache(
  appRoot: string,
  cacheHash: string,
  options?: { cacheDir?: string; maxEntries?: number }
): boolean;

export declare function ensureRegistry(
  appRoot: string,
  options?: {
    cacheDir?: string;
    extraArgs?: string[];
    force?: boolean;
    onlyIfMissing?: boolean;
    quiet?: boolean;
  }
): {
  cacheHash?: string;
  generation?: string;
  status: 'cache-hit' | 'cache-hit-latest' | 'fresh' | 'present' | 'rebuilt';
};
