export {
  hasInteractivePlaywrightFlags,
  isSharedPlaywrightBrowserEnabled,
  LINUX_DOCKER_ENGINES,
  LINUX_DOCKER_ENV_VAR,
  LINUX_DOCKER_IMAGE_ENV_VAR,
  normalizeSharedLaunchOptions,
  readWindowServerPressure,
  resolveLinuxDockerMode,
  resolveSharedBrowserConnectOptions,
  resolveSharedBrowserScope,
  resolveSharedBrowserShardCount,
  SHARED_BROWSER_ENGINES,
  SHARED_BROWSER_ENV_VAR,
  SHARED_BROWSER_SHARDS_ENV_VAR,
  shouldRouteBrowserToLinuxDocker,
} from './shared-playwright-browser/options.mjs';

export declare const isSharedBrowserEndpointReachable: (
  wsEndpoint: string,
  options?: { timeoutMs?: number }
) => Promise<boolean>;

export declare const ensureSharedPlaywrightBrowserPool: (options?: {
  argv?: readonly string[];
  baseEnv?: NodeJS.ProcessEnv;
  closeGraceMs?: number;
  dockerBackend?: unknown;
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
    dockerLaunches: number;
    launches: number;
    restarts: number;
  };
  wsEndpoint: string;
} | null>;
