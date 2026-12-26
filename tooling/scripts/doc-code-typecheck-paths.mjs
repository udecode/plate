import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import module, { createRequire } from 'node:module';
import path from 'node:path';
import url, { fileURLToPath } from 'node:url';

import { toPosix } from './doc-code-typecheck-prelude.mjs';
import { groupFindings } from './finding-baseline.mjs';

export const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
export const BASELINE_PATH = 'tooling/config/doc-code-typecheck-baseline.json';
export const AMBIENT_DECLS_PATH = 'tooling/config/doc-code-ambient.d.ts';
export const DOC_CODE_RULES = [
  'legacy-fence',
  'pseudo-fence',
  'pseudo-meta',
  'syntax',
  'type',
];

function loadPathsFromTsconfig(configPath, out) {
  if (!existsSync(configPath)) return;
  const raw = JSON.parse(readFileSync(configPath, 'utf-8'));
  const configDir = path.dirname(configPath);
  for (const [key, targets] of Object.entries(
    raw.compilerOptions?.paths ?? {}
  )) {
    if (!Array.isArray(targets)) continue;
    out[key] = targets.map((target) =>
      toPosix(path.resolve(configDir, target))
    );
  }
}

export function loadWorkspacePaths(root) {
  const wwwSrc = toPosix(path.join(root, 'apps/www/src'));
  const registryRoot = toPosix(path.join(root, 'apps/www/src/registry'));
  const paths = {};

  // 1. Load all aliases from apps/www/tsconfig.json (including site-registry
  // overrides for toolbar, tooltip, context-menu, dropdown-menu, etc.).
  const wwwTsconfigPath = path.join(root, 'apps/www/tsconfig.json');
  const wwwPaths = {};
  loadPathsFromTsconfig(wwwTsconfigPath, wwwPaths);
  Object.assign(paths, wwwPaths);

  // Project `@/registry/components/editor/<name>` site-registry overrides onto
  // `@/components/editor/<name>` as well, since user-facing docs import from
  // `@/components/editor/...`.
  const registryEditorPrefix = '@/registry/components/editor/';
  for (const [key, targets] of Object.entries(wwwPaths)) {
    if (key.startsWith(registryEditorPrefix) && !key.includes('*')) {
      const rest = key.slice(registryEditorPrefix.length);
      paths[`@/components/editor/${rest}`] = [
        ...targets,
        `${registryRoot}/components/editor/${rest}`,
      ];
    }
  }

  // 2. Overlay live workspace source paths for platejs / platejs/* so fences
  // compile directly against packages/platejs/src without requiring dist/.
  loadPathsFromTsconfig(
    path.join(root, 'tooling/config/tsconfig.type-tests.json'),
    paths
  );

  // 3. Optional private Business / Pro registry paths when present on disk so
  // commercial docs compile directly against the real registry source.
  const businessRegistryDir = path.join(root, 'business/src/registry');
  if (existsSync(businessRegistryDir)) {
    const businessRegistryRoot = toPosix(businessRegistryDir);
    paths['@/server/plate-security/*'] = [`${businessRegistryRoot}/*`];
  }

  const proRegistryDir = path.join(root, 'api/pro/registry');
  if (existsSync(proRegistryDir)) {
    const proRegistryRoot = toPosix(proRegistryDir);
    paths['@/lib/agent-starter/*'] = [`${proRegistryRoot}/agent-starter/*`];
    paths['@/lib/board/*'] = [`${proRegistryRoot}/board-workspace/*`];
    paths['@/lib/deck/*'] = [`${proRegistryRoot}/deck/*`];
    paths['@/lib/deep-research/*'] = [`${proRegistryRoot}/deep-research/*`];
    paths['@/lib/doc-share/*'] = [`${proRegistryRoot}/doc-share/*`];
    paths['@/lib/live-blocks/*'] = [`${proRegistryRoot}/live-blocks/*`];
    paths['@/lib/mcp-apps/*'] = [`${proRegistryRoot}/mcp-apps/*`];
  }

  // 4. Wildcard fallbacks for copied registry imports in docs.
  paths['@/components/editor/*'] = [`${registryRoot}/components/editor/*`];
  paths['@/components/*'] = [
    `${wwwSrc}/components/*`,
    `${registryRoot}/components/*`,
  ];
  paths['@/registry/*'] = [`${registryRoot}/*`];
  paths['@/*'] = [`${wwwSrc}/*`];

  return paths;
}

export function ensureWwwNodeModulesLink(cacheDir, resolvedRoot) {
  const wwwNodeModules = path.join(resolvedRoot, 'apps/www/node_modules');
  const linkPath = path.join(cacheDir, 'node_modules');

  if (!existsSync(wwwNodeModules)) {
    try {
      lstatSync(linkPath);
      unlinkSync(linkPath);
    } catch {
      // Nothing to remove.
    }
    return;
  }

  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink() && readlinkSync(linkPath) === wwwNodeModules) {
      return;
    }
    rmSync(linkPath, { force: true, recursive: true });
  } catch {
    // Link does not exist yet.
  }

  symlinkSync(wwwNodeModules, linkPath, 'dir');
}

export function writeIfChanged(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  if (existsSync(filePath)) {
    try {
      if (readFileSync(filePath, 'utf-8') === content) return false;
    } catch {
      // Overwrite unreadable file.
    }
  }
  writeFileSync(filePath, content);
  return true;
}

export function pruneStaleFiles(dir, keepFiles) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      pruneStaleFiles(full, keepFiles);
      if (readdirSync(full).length === 0) {
        rmSync(full, { force: true, recursive: true });
      }
    } else if (!keepFiles.has(full)) {
      rmSync(full, { force: true });
    }
  }
}

export function normalizeMessage(message, root, cacheDir) {
  const posixRoot = toPosix(root);
  const posixCache = toPosix(cacheDir);
  return message
    .split(posixCache)
    .join('<cache>')
    .split(cacheDir)
    .join('<cache>')
    .split(posixRoot)
    .join('<repo>')
    .split(root)
    .join('<repo>')
    .replace(/\s+/gu, ' ')
    .trim();
}

// TypeScript switches between base error codes and "Did you mean" twin codes
// when an unrelated export or object key is added nearby. Map twins to their
// canonical base code so harmless source additions cannot break baselined docs.
const CANONICAL_TYPE_CODE = {
  TS2551: 'TS2339',
  TS2552: 'TS2304',
  TS2561: 'TS2353',
  TS2724: 'TS2305',
  TS2820: 'TS2322',
};

export function makeFindingIdentity(code, lineText, message) {
  return `${code} | ${lineText.trim()} | ${message}`;
}

export function makeTypeFindingIdentity(code, lineText) {
  const canonicalCode = CANONICAL_TYPE_CODE[code] ?? code;
  return `${canonicalCode} | ${lineText.trim()}`;
}

export function groupDocFindings(findings) {
  const emptyRules = Object.fromEntries(
    DOC_CODE_RULES.map((rule) => [rule, {}])
  );
  return {
    ...emptyRules,
    ...groupFindings(findings),
  };
}

const localRequire = createRequire(import.meta.url);
const nativeTscCache = new Map();

export function resolveTscBinary(root) {
  const normalizedRoot = path.resolve(root);
  const cached = nativeTscCache.get(normalizedRoot);
  if (cached && existsSync(cached)) return cached;

  for (const base of [normalizedRoot, DEFAULT_ROOT]) {
    const getExePathFile = path.join(
      base,
      'node_modules',
      'typescript',
      'lib',
      'getExePath.js'
    );
    if (!existsSync(getExePathFile)) continue;
    try {
      const loaded = localRequire(getExePathFile);
      const getExePath =
        typeof loaded === 'function' ? loaded : loaded?.default;
      if (typeof getExePath === 'function') {
        const exe = getExePath({ fs, module, path, url });
        if (typeof exe === 'string' && existsSync(exe)) {
          nativeTscCache.set(normalizedRoot, exe);
          return exe;
        }
      }
    } catch {
      // Fall back to .bin/tsc shim.
    }
  }

  const candidates = [
    path.join(normalizedRoot, 'node_modules/.bin/tsc'),
    path.join(DEFAULT_ROOT, 'node_modules/.bin/tsc'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      nativeTscCache.set(normalizedRoot, candidate);
      return candidate;
    }
  }
  return 'tsc';
}
