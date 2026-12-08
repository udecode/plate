export declare const TSBUILDINFO_CACHE_SCHEMA_VERSION: number;
export declare const DEFAULT_TSBUILDINFO_FILES: string[];

export declare function readTypescriptVersion(appRoot: string): string;

export declare function resolveTsbuildinfoCacheDir(
  appRoot: string,
  options?: {
    cacheDir?: string;
    env?: Record<string, string | undefined>;
    tsVersion?: string;
  }
): string | null;

export declare function isValidTsbuildinfoFile(filePath: string): boolean;

export declare function copyFileFastAtomic(
  sourcePath: string,
  targetPath: string
): void;

export declare function shouldSaveTsbuildinfo(
  appRoot: string,
  cachedPath: string,
  options?: {
    env?: Record<string, string | undefined>;
    forceSave?: boolean;
    maxAgeMs?: number;
    now?: number;
  }
): boolean;

export declare function restoreTsbuildinfoFromCache(
  appRoot: string,
  options?: {
    cacheDir?: string;
    env?: Record<string, string | undefined>;
    files?: string[];
    tsVersion?: string;
  }
): {
  restored: string[];
  skipped: string[];
};

export declare function saveTsbuildinfoToCache(
  appRoot: string,
  options?: {
    cacheDir?: string;
    env?: Record<string, string | undefined>;
    files?: string[];
    forceSave?: boolean;
    maxAgeMs?: number;
    now?: number;
    tsVersion?: string;
  }
): {
  saved: string[];
  skipped: string[];
};
