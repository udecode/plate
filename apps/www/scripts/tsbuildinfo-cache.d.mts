export declare function resolveTsbuildinfoCacheDir(
  appRoot: string,
  options?: {
    cacheDir?: string;
    env?: Record<string, string | undefined>;
    tsVersion?: string;
  }
): string | null;

export declare function isValidTsbuildinfoFile(filePath: string): boolean;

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
