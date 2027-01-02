import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getWorkspaceSourceEntries } from '../../../config/workspace-source-entries.mjs';

export const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..'
);

let compiler;
export const loadTypeScript = () =>
  (compiler ??= createRequire(import.meta.url)('@typescript/typescript6'));

let testPreloadAliases;
export const preloadAliases = () =>
  (testPreloadAliases ??= new Map(
    getWorkspaceSourceEntries(repoRoot).map(({ sourceEntry, specifier }) => [
      specifier,
      sourceEntry,
    ])
  ));

export const readCompilerOptions = (ts, configPath, host) =>
  configPath === undefined
    ? {
        allowJs: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        resolveJsonModule: true,
      }
    : ts.parseJsonConfigFileContent(
        ts.readConfigFile(configPath, host.readFile).config,
        { ...host, readDirectory: () => [] },
        path.dirname(configPath)
      ).options;

const compilerOptionsByConfig = new Map();

const compilerOptions = (directory) => {
  const ts = loadTypeScript();
  const configPath = ts.findConfigFile(directory, ts.sys.fileExists);

  if (!compilerOptionsByConfig.has(configPath)) {
    compilerOptionsByConfig.set(
      configPath,
      readCompilerOptions(ts, configPath, ts.sys)
    );
  }

  return compilerOptionsByConfig.get(configPath);
};

const tsconfigChainByDirectory = new Map();

const findNearestTsconfig = (startDir) => {
  let dir = path.resolve(startDir);
  while (true) {
    const candidate = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
};

// Bun and Vite compile each file with its nearest tsconfig.json and the files
// that one extends.
export const tsconfigChain = (filename) => {
  const directory = path.dirname(filename);
  const cached = tsconfigChainByDirectory.get(directory);
  if (cached) return cached;

  const chain = [];
  const visitConfig = (configPath) => {
    if (!configPath || chain.includes(configPath)) return;

    chain.push(configPath);

    let config;
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch {
      const ts = loadTypeScript();
      const { config: parsedConfig, error } = ts.readConfigFile(
        configPath,
        ts.sys.readFile
      );
      if (error) {
        throw new Error(
          `${configPath} does not parse, so its chain is unknown`
        );
      }
      config = parsedConfig;
    }

    for (const parent of [config.extends ?? []].flat()) {
      if (!parent.startsWith('.')) {
        throw new Error(
          `${configPath} extends ${parent}, which the hash model cannot follow`
        );
      }

      visitConfig(path.resolve(path.dirname(configPath), parent));
    }
  };

  visitConfig(findNearestTsconfig(directory));
  tsconfigChainByDirectory.set(directory, chain);

  return chain;
};

// `io` answers every file system question resolution asks: `host` is the
// TypeScript module resolution host, and the rest are this module's own reads.
export const resolveWith = (io, fromFile, specifier) => {
  const directory = path.dirname(fromFile);
  const request = specifier.split('?')[0];
  let resolved = preloadAliases().get(request);

  if (!resolved) {
    const ts = loadTypeScript();
    const { resolvedModule } = ts.resolveModuleName(
      request,
      fromFile,
      io.options(directory),
      io.host
    );

    if (resolvedModule && !resolvedModule.isExternalLibraryImport) {
      resolved = resolvedModule.resolvedFileName;

      // TypeScript resolves a JavaScript module to its declaration file, but
      // the runtime loads the module.
      const runtimeFile = resolved.replace(
        /\.d\.([cm]?)ts$/u,
        (_, kind) => `.${kind}js`
      );

      if (runtimeFile !== resolved && io.exists(runtimeFile)) {
        resolved = runtimeFile;
      }
    } else if (request.startsWith('.')) {
      const candidate = path.resolve(directory, request);

      if (io.isFile(candidate)) resolved = candidate;
    }
  }
  if (resolved) resolved = io.realpath(resolved);

  return resolved && !resolved.includes('/node_modules/') ? resolved : null;
};

export const isFile = (file) =>
  fs.existsSync(file) && fs.statSync(file).isFile();

const systemIo = {
  exists: fs.existsSync,
  get host() {
    return loadTypeScript().sys;
  },
  isFile,
  options: compilerOptions,
  realpath: fs.realpathSync,
};

const resolutionCache = new Map();

export const resolveImport = (fromFile, specifier) => {
  const key = `${path.dirname(fromFile)}\0${specifier}`;

  if (!resolutionCache.has(key)) {
    resolutionCache.set(key, resolveWith(systemIo, fromFile, specifier));
  }

  return resolutionCache.get(key);
};
