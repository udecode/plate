export declare const SHARED_BROWSER_ENV_VAR: 'PLATE_PW_SHARED_BROWSER_WS';
export declare const SHARED_BROWSER_SHARDS_ENV_VAR: 'PLATE_PW_SHARED_BROWSER_SHARDS';

export declare const SHARED_BROWSER_ENGINES: readonly [
  'chromium',
  'firefox',
  'webkit',
];

export declare const readWindowServerPressure: (options?: {
  env?: NodeJS.ProcessEnv;
  now?: number;
  platform?: NodeJS.Platform;
}) => {
  forceSharedBrowser: boolean;
  level: string;
  pauseBackgroundBrowsers: boolean;
  ports: number | null;
};

export declare const resolveSharedBrowserShardCount: (
  browserName: 'chromium' | 'firefox' | 'webkit',
  options?: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    requestedWorkers?: number | null;
  }
) => number;

export declare const resolveSharedBrowserScope: (
  browserName: 'chromium' | 'firefox' | 'webkit',
  baseScope?: string,
  options?: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  }
) => string | undefined;

export declare const isSharedPlaywrightBrowserEnabled: (options?: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}) => boolean;

export declare const hasInteractivePlaywrightFlags: (options?: {
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
}) => boolean;

export declare const resolveSharedBrowserConnectOptions: (
  browserName: 'chromium' | 'firefox' | 'webkit',
  options?: {
    argv?: readonly string[];
    disabled?: boolean;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    scope?: string;
  }
) => { wsEndpoint: string } | undefined;

export declare const isSharedBrowserEndpointReachable: (
  wsEndpoint: string,
  options?: { timeoutMs?: number }
) => Promise<boolean>;

export declare const normalizeSharedLaunchOptions: (
  browserName: 'chromium' | 'firefox' | 'webkit',
  rawOptions?: Record<string, unknown>,
  baseEnv?: Record<string, string | undefined>,
  options?: { scope?: string }
) => {
  key: string;
  launchOptions: Record<string, unknown>;
};

export declare const ensureSharedPlaywrightBrowserPool: (options?: {
  argv?: readonly string[];
  baseEnv?: NodeJS.ProcessEnv;
  closeGraceMs?: number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  playwrightRuntime?: unknown;
  resolveFrom?: string;
}) => Promise<{
  close: () => Promise<void>;
  env: Readonly<Record<string, string>>;
  owned: boolean;
  stats?: () => {
    activeServers: number;
    connections: number;
    launches: number;
    restarts: number;
  };
  wsEndpoint: string;
} | null>;
