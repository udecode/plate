import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  type BuildOptions,
  build as esbuildBuild,
  type OnResolveArgs,
  type Plugin,
  stop,
} from 'esbuild';

const BUILT_PLATE_DIST_PATTERN =
  /(?:^|[\\/])platejs[\\/]dist[\\/].+\.(?:m?js)$/;
const PLATE_PACKAGE_SPECIFIER_PATTERN = /^platejs(?:\/|$)/;
const STOPPED_SERVICE_PATTERN =
  /The service (?:was stopped|is no longer running)/;

const esmDirectoryCache = new Map<string, boolean>();

const isEsmDirectory = (directory: string): boolean => {
  const cached = esmDirectoryCache.get(directory);

  if (cached !== undefined) return cached;

  const packageJsonPath = join(directory, 'package.json');

  if (existsSync(packageJsonPath)) {
    let isModule = false;

    try {
      const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as {
        type?: unknown;
      };

      isModule = parsed.type === 'module';
    } catch {
      isModule = false;
    }
    esmDirectoryCache.set(directory, isModule);

    return isModule;
  }

  const parent = dirname(directory);
  const result = parent === directory ? false : isEsmDirectory(parent);

  esmDirectoryCache.set(directory, result);

  return result;
};

const isBuiltEsmFile = (filePath: string): boolean => {
  if (filePath.endsWith('.mjs')) return true;
  if (!filePath.endsWith('.js')) return false;

  return isEsmDirectory(dirname(filePath));
};

const EMPTY_STYLES_PATTERN = /\.(?:css|less|s[ac]ss)$/;

export const emptyStylesPlugin = (): Plugin => ({
  name: 'plate-empty-styles',
  setup(context) {
    context.onResolve({ filter: EMPTY_STYLES_PATTERN }, (args) => ({
      namespace: 'plate-empty-style',
      path: args.path,
    }));
    context.onLoad({ filter: /.*/, namespace: 'plate-empty-style' }, () => ({
      contents: 'export default {};',
      loader: 'js',
    }));
  },
});

/**
 * Externalize prebuilt `platejs` ESM entrypoints to `file://` URLs so
 * disposable CLI runners load installed package dist directly instead of
 * rebundling the framework on every invocation. Source `.ts`/`.tsx` mappings
 * (unbuilt workspace fallback) still bundle normally.
 */
export const externalizeBuiltPlatePackages = (entryPath?: string): Plugin => ({
  name: 'plate-external-built-packages',
  setup(context) {
    const resolveExternal = async (args: OnResolveArgs) => {
      if (
        typeof args.pluginData === 'object' &&
        args.pluginData !== null &&
        'skipPlateExternal' in args.pluginData
      ) {
        return null;
      }
      // The compiler and editor must use the same nominal facet tokens.
      const anchor =
        entryPath && PLATE_PACKAGE_SPECIFIER_PATTERN.test(args.path)
          ? entryPath
          : undefined;
      const resolved = await context.resolve(args.path, {
        importer: anchor ?? args.importer,
        kind: args.kind,
        pluginData: {
          ...(typeof args.pluginData === 'object' && args.pluginData !== null
            ? args.pluginData
            : {}),
          skipPlateExternal: true,
        },
        resolveDir: anchor ? dirname(anchor) : args.resolveDir,
      });

      if (
        resolved.errors.length > 0 ||
        !resolved.path ||
        !isBuiltEsmFile(resolved.path)
      ) {
        return anchor ? resolved : null;
      }

      return {
        external: true,
        path: pathToFileURL(resolved.path).href,
        sideEffects: resolved.sideEffects,
      };
    };

    context.onResolve(
      { filter: PLATE_PACKAGE_SPECIFIER_PATTERN },
      resolveExternal
    );
    context.onResolve({ filter: BUILT_PLATE_DIST_PATTERN }, resolveExternal);
  },
});

/**
 * esbuild shares one service process per host process and never respawns it,
 * so once that child dies (a test runner's timeout cleanup, the OOM killer)
 * every later build would fail. Stopping resets the service so the retry
 * spawns a fresh one.
 */
export const build = async (options: BuildOptions) => {
  try {
    return await esbuildBuild(options);
  } catch (error) {
    if (
      !(error instanceof Error && STOPPED_SERVICE_PATTERN.test(error.message))
    ) {
      throw error;
    }
    await stop();

    return esbuildBuild(options);
  }
};
