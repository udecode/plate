export declare const DEFAULT_PREWARM_ROUTE: string;

export declare function routeFamily(route: string): string;

export declare function staticParamsFamily(route: string): string | null;

export declare function pruneRedundantPrewarmRoutes(
  routes: readonly string[]
): string[];

export declare function orderPrewarmRoutes(routes: readonly string[]): string[];

export declare function resolvePrewarmRoutes(
  appRoot: string,
  args: readonly string[],
  options?: { fallbackWhenEmpty?: boolean }
): string[];

export declare function resolveWavePlan(
  appRoot: string,
  args: readonly string[]
): {
  sharedArgs: string[];
  stages: Array<{ family: string; followups: string[]; leader: string }>;
  waves: Array<{ requiredStage: number; specs: string[] }>;
} | null;

export declare function shouldUseSharedServerWavePlan(
  wavePlan: ReturnType<typeof resolveWavePlan>,
  alreadyWarmed?: ReadonlySet<string>
): boolean;

export declare function buildSharedBrowserPrewarmSpecs(
  projects: readonly string[],
  options?: {
    env?: Record<string, string | undefined>;
    platform?: NodeJS.Platform;
    tmpdirPath?: string;
  }
): Array<{
  browserName: 'chromium' | 'firefox';
  launchOptions: Record<string, unknown>;
  options: { scope: string };
}>;
