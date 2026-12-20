export declare const DEFAULT_PREWARM_ROUTE: string;

export declare function routeFamily(route: string): string;

export declare function orderPrewarmRoutes(routes: readonly string[]): string[];

export declare function resolvePrewarmRoutes(
  appRoot: string,
  args: readonly string[],
  options?: { fallbackWhenEmpty?: boolean }
): string[];
