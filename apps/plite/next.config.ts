import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { NextConfig } from 'next';

import { isMainCheckout } from '../../config/main-checkout.mjs';
import { getWorkspaceSourceEntries } from '../../config/workspace-source-entries.mjs';

const APP_ROOT = import.meta.dirname;
const REPO_ROOT = path.resolve(APP_ROOT, '../..');
const WWW_ROOT = path.join(REPO_ROOT, 'apps/www');

const toAppImportPath = (targetPath: string) => {
  const relativePath = path
    .relative(APP_ROOT, targetPath)
    .replaceAll('\\', '/');

  return relativePath.startsWith('.') ? relativePath : `./${relativePath}`;
};

const buildWorkspaceSourceAliases = () =>
  Object.fromEntries(
    getWorkspaceSourceEntries(REPO_ROOT).flatMap(
      ({ sourceEntry, specifier }) =>
        fs.existsSync(sourceEntry)
          ? [[specifier, toAppImportPath(sourceEntry)]]
          : []
    )
  );

const buildWorkspaceDevAliases = () => ({
  ...buildWorkspaceSourceAliases(),
  '@': toAppImportPath(path.join(WWW_ROOT, 'src')),
});

const nextConfig: NextConfig = {
  allowedDevOrigins: [
    '127.0.0.1',
    ...Object.values(os.networkInterfaces()).flatMap((addresses) =>
      (addresses ?? []).flatMap(({ address, family, internal }) =>
        family === 'IPv4' && !internal ? [address] : []
      )
    ),
  ],
  distDir: '.next',
  experimental: {
    externalDir: true,
    instantInsights: {
      validationLevel: 'manual-warning',
    },
    // Turbopack's dev disk cache pays back mostly when a server restarts on the
    // same folder, which happens in the main checkout. In a worktree it
    // rewrites gigabytes that a restart rarely reads back.
    turbopackFileSystemCacheForBuild: true,
    turbopackFileSystemCacheForDev: isMainCheckout(REPO_ROOT),
    turbopackRustReactCompiler: true,
  },
  logging: {
    browserToTerminal: true,
  },
  output: 'export',
  reactCompiler: true,
  reactStrictMode: true,
  trailingSlash: false,
  typescript: {
    ignoreBuildErrors: true,
  },
  turbopack: {
    root: REPO_ROOT,
    resolveAlias: buildWorkspaceDevAliases(),
  },
  typedRoutes: true,
};

export default nextConfig;
