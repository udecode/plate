import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from '@typescript/typescript6';

const NON_JS_ASSET_RE =
  /\.(?:css|scss|sass|less|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|eot|mp4|webm|json)$/u;

const SERVER_SPEC_RE =
  /(?:^|\/)server\/|\.(?:server|functions)(?:\.[cm]?[jt]sx?)?$/u;

export const STARTUP_APPS = [
  {
    aliasRoot: 'private-apps/space/apps/web/src',
    entries: [
      'private-apps/space/apps/web/src/routes/__root.tsx',
      'private-apps/space/apps/web/src/routes/_main.tsx',
      'private-apps/space/apps/web/src/routes/_main/$documentId.tsx',
    ],
    forbiddenLocalPatterns: [
      {
        label: 'components/screens/document-client',
        re: /\/components\/screens\/document-client(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/editor/document-workspace-shell',
        re: /\/components\/editor\/document-workspace-shell(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/editor/plate-editor',
        re: /\/components\/editor\/plate-editor(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'lib/guest-store barrel',
        re: /\/lib\/guest-store\/index\.[cm]?[jt]sx?$/u,
      },
    ],
    metricKey: 'spaceStartupPlateGzipKb',
    name: 'space',
    skipServer: true,
  },
  {
    aliasRoot: 'private-apps/paper/src',
    entries: [
      'private-apps/paper/src/routes/__root.tsx',
      'private-apps/paper/src/routes/_main.tsx',
      'private-apps/paper/src/routes/_main/$documentId.tsx',
    ],
    forbiddenLocalPatterns: [
      {
        label: 'components/screens/document-client',
        re: /\/components\/screens\/document-client(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/editor/plate-editor',
        re: /\/components\/editor\/plate-editor(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/editor/plate-provider-users',
        re: /\/components\/editor\/plate-provider-users(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'lib/guest-store barrel',
        re: /\/lib\/guest-store\/index\.[cm]?[jt]sx?$/u,
      },
    ],
    metricKey: 'paperStartupPlateGzipKb',
    name: 'paper',
    skipServer: true,
  },
  {
    aliasRoot: 'private-apps/agent/src',
    entries: ['private-apps/agent/src/components/agent-shell.tsx'],
    forbiddenLocalPatterns: [
      {
        label: 'app/share/share-viewer-client',
        re: /\/app\/share\/share-viewer-client(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/share/guest-link-viewer',
        re: /\/components\/share\/guest-link-viewer(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'registry/components/editor/agent-workspace-shell',
        re: /\/registry\/components\/editor\/agent-workspace-shell(?:\.[cm]?[jt]sx?)?$/u,
      },
    ],
    metricKey: 'agentStartupPlateGzipKb',
    name: 'agent',
    skipServer: false,
  },
];

function parseStaticValueImports(filePath, sourceText) {
  const kind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    kind
  );
  const imports = [];

  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) {
        imports.push({ names: 'side-effect', spec });
        continue;
      }
      if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const names = [];
      if (clause.name) names.push('default');
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          imports.push({ names: '*', spec });
          continue;
        }
        for (const el of clause.namedBindings.elements) {
          if (el.isTypeOnly) continue;
          names.push((el.propertyName ?? el.name).text);
        }
      }
      if (names.length > 0) imports.push({ names, spec });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      if (stmt.isTypeOnly) continue;
      const spec = stmt.moduleSpecifier.text;
      if (!stmt.exportClause) {
        imports.push({ names: '*', spec });
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        imports.push({ names: '*', spec });
      } else if (ts.isNamedExports(stmt.exportClause)) {
        const names = [];
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue;
          names.push((el.propertyName ?? el.name).text);
        }
        if (names.length > 0) imports.push({ names, spec });
      }
    }
  }
  return imports;
}

function resolveCandidateFile(base) {
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function resolveAppLocalFile(root, aliasRootAbs, fromFile, spec) {
  if (spec.includes('?') || NON_JS_ASSET_RE.test(spec)) return null;
  if (spec.startsWith('@/')) {
    const sub = spec.slice(2);
    const direct = resolveCandidateFile(path.resolve(aliasRootAbs, sub));
    if (direct) return direct;
    // Fall back to apps/www/src/registry when a materialized template registry
    // file has not been synced into a fresh worktree yet.
    if (sub.startsWith('registry/')) {
      return resolveCandidateFile(path.resolve(root, 'apps/www/src', sub));
    }
    return null;
  }
  if (spec.startsWith('.')) {
    return resolveCandidateFile(path.resolve(path.dirname(fromFile), spec));
  }
  return null;
}

/**
 * Walk the static value import graph of an app's client startup routes and
 * return all reachable platejs/* symbols, their first import chains, and any
 * forbidden lazy-only local modules reached statically.
 */
export function collectAppStartupImports(
  root,
  app,
  { readSource = (file) => readFileSync(file, 'utf-8') } = {}
) {
  const resolvedRoot = path.resolve(root);
  const aliasRootAbs = path.join(resolvedRoot, app.aliasRoot);
  const existingEntries = app.entries
    .map((rel) => ({ abs: path.join(resolvedRoot, rel), rel }))
    .filter(({ abs }) => existsSync(abs));

  if (existingEntries.length === 0) return null;

  const seen = new Set();
  const queue = existingEntries.map(({ abs, rel }) => ({
    chain: [rel],
    file: abs,
  }));
  const byPkg = new Map();
  const plateChains = new Map();
  const forbiddenLocalHits = [];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current.file)) continue;
    seen.add(current.file);

    const imports = parseStaticValueImports(
      current.file,
      readSource(current.file)
    );
    for (const imp of imports) {
      const { names, spec } = imp;
      if (spec === 'platejs' || spec.startsWith('platejs/')) {
        let symSet = byPkg.get(spec);
        if (!symSet) {
          symSet = new Set();
          byPkg.set(spec, symSet);
        }
        const syms = Array.isArray(names) ? names : ['*'];
        for (const sym of syms) {
          symSet.add(sym);
          const chainKey = `${spec}#${sym}`;
          if (!plateChains.has(chainKey)) {
            plateChains.set(chainKey, [...current.chain, spec]);
          }
        }
        continue;
      }

      if (app.skipServer && SERVER_SPEC_RE.test(spec)) continue;

      const nextFile = resolveAppLocalFile(
        resolvedRoot,
        aliasRootAbs,
        current.file,
        spec
      );
      if (!nextFile) continue;

      const nextRel = path
        .relative(resolvedRoot, nextFile)
        .replaceAll('\\', '/');
      if (app.skipServer && SERVER_SPEC_RE.test(nextRel)) continue;

      const nextChain = [...current.chain, nextRel];
      for (const rule of app.forbiddenLocalPatterns ?? []) {
        if (rule.re.test(`/${nextRel}`)) {
          forbiddenLocalHits.push({
            chain: nextChain,
            label: rule.label,
            target: nextRel,
          });
        }
      }

      if (!seen.has(nextFile)) {
        queue.push({ chain: nextChain, file: nextFile });
      }
    }
  }

  return {
    appName: app.name,
    byPkg,
    forbiddenLocalHits,
    localFileCount: seen.size,
    plateChains,
  };
}
