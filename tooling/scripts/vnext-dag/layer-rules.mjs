import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import {
  extractImportsFromParsedAst,
  parseSourceAst,
} from '../vnext-esbuild.mjs';

export const LAYER_0 = new Set(['core', 'internal']);

// These headless helpers share the core project and cannot be imported back into core.
export const CORE_LEAVES = new Set([
  'html/engine/builder',
  'html/engine/dom',
  'html/engine/list',
  'html/engine/node',
  'html/engine/read',
  'html/engine/render',
  'html/engine/selector',
  'html/engine/spec',
  'html/engine/write',
  'lib/splices',
]);

// Keep moved headless modules separate in the cycle graph.
export const CORE_ADAPTER_IMPORTS = new Map();

export const LAYER_1 = new Set(['dom']);
export const LAYER_2_REACT = new Set(['react']);
export const LAYER_2_STATIC = new Set(['static']);
export const LAYER_3_ORDERED = [
  'history',
  'sync',
  'authored',
  'database',
  'workspace',
];
export const LAYER_3_SIBLINGS = new Set([
  'calc',
  'compiler',
  'diagnostics',
  'diff',
  'interchange',
  'lens',
  'live-block',
  'migrations',
  'outline',
  'pagination',
  'safety',
  'search',
  'spatial',
  'template',
  'timeline',
]);

// The editor AI reaches these through the facets in `core/ai-ports.ts`.
export const AI_PORT_DOMAINS = new Set(['authored', 'explainer', 'ink']);

// Browser clients still have to pass the React ban.
export const BROWSER_CLIENT_DOMAINS = [
  'agent/runs',
  'doc-share',
  'docx/html',
  'docx/paste',
  'features/dnd/browser',
  'features/dnd/dnd-pointer.ts',
  'html/browser-parser.ts',
  'html/browser-platform.ts',
  'markdown/grammar/entities.browser.ts',
  'sync/browser-store.ts',
  'sync/client.ts',
  'sync/index.ts',
  'sync/link.ts',
  'workspace/app',
  'test/browser-handle',
  'test/browser-handle.ts',
  'test/index.ts',
  'test/mock-dom-host.ts',
  'test/physics.ts',
];

export const DEFAULT_REQUIRED_CLOSURE_NAMES = [
  'core',
  'static',
  'history',
  'dom',
  'test/fixtures',
  'sync/server',
  'workspace',
  'workspace/query',
  'workspace/server',
  'authored',
  'lens',
  'markdown',
  'docx',
  'docx/paste',
  'html',
];

export function walkTsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'dist' ||
        entry.name === '__tests__'
      ) {
        continue;
      }
      walkTsFiles(full, out);
    } else if (
      /\.(?:ts|tsx|mts)$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts') &&
      !/\.(?:spec|test)\.(?:ts|tsx|mts)$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

export const isBrowserClientFile = (vnextRoot, absFile) => {
  const rel = relative(vnextRoot, absFile).replaceAll('\\', '/');
  return BROWSER_CLIENT_DOMAINS.some(
    (prefix) => rel === prefix || rel.startsWith(`${prefix}/`)
  );
};

export const getDomain = (vnextRoot, absFile) => {
  const rel = relative(vnextRoot, absFile).replaceAll('\\', '/');
  if (rel.startsWith('..')) return null;
  if (
    rel === 'kernel/view.ts' ||
    rel.startsWith('kernel/view/') ||
    rel.startsWith('kernel/engine/view/')
  ) {
    return 'dom';
  }
  if (rel.startsWith('kernel/')) return 'core';
  if (CORE_LEAVES.has(rel.replace(/\.[jt]s$/, ''))) return 'core';
  // Model client adapters separately from the headless engines they compose.
  const adapter =
    /^(?:workspace\/app|(?:workspace|authored|history|timeline|sync|database|pagination)\/react)(?=\/|$)/.exec(
      rel
    );
  return adapter?.[0] ?? rel.split('/')[0];
};

export const getSubDomain = (vnextRoot, absFile, domain) => {
  const rel = relative(vnextRoot, absFile).replaceAll('\\', '/');
  if (domain === 'core') {
    const key = rel.replace(/\.[jt]s$/, '');
    if (CORE_LEAVES.has(key)) return key;
  }
  if (
    domain === 'react' &&
    (rel === 'react' || rel === 'react/index' || rel === 'react/index.ts')
  ) {
    return 'react/index';
  }
  if (domain === 'features') {
    const feature = rel.split('/')[1];
    if (feature && rel.split('/')[2] === 'react') {
      return `features/${feature}/react`;
    }
    if (feature) return `features/${feature}`;
  }
  if (domain === 'subpaths') {
    const subpath = rel.split('/')[1];
    if (subpath) return `subpaths/${subpath}`;
  }
  return domain;
};

export const isReactAllowedFile = (vnextRoot, absFile, domain) => {
  if (LAYER_2_REACT.has(domain)) return true;
  const rel = relative(vnextRoot, absFile);
  return (
    rel === 'react.ts' ||
    rel === 'react.tsx' ||
    rel.includes('/react/') ||
    rel.endsWith('/react.ts') ||
    rel.endsWith('/react.tsx')
  );
};

const sourcePath = (vnextRoot, absFile) =>
  relative(vnextRoot, absFile).replaceAll('\\', '/');

const isMarkdownGrammar = (path) => path.startsWith('markdown/grammar/');

const checkEditorAiRule = ({
  fail,
  fromFile,
  resolvedTarget,
  rootDir,
  spec,
  toDomain,
  vnextRoot,
}) => {
  const from = relative(rootDir, fromFile);
  if (toDomain === 'agent') {
    fail(
      `[DAG Layer 4 ai] ${from} cannot import an agent engine ("${spec}"); the editor AI and platejs/agent stay separate`
    );
  } else if (AI_PORT_DOMAINS.has(toDomain)) {
    fail(
      `[DAG Layer 4 ai] ${from} cannot import "${toDomain}" ("${spec}"); use a facet from core/ai-ports.ts`
    );
  } else if (
    toDomain === 'markdown' &&
    !isMarkdownGrammar(sourcePath(vnextRoot, resolvedTarget))
  ) {
    fail(
      `[DAG Layer 4 ai] ${from} may import only markdown/grammar, found "${spec}"; use the Markdown port in core/ai-ports.ts`
    );
  }
};

// The agent engines run without an editor, so they load only shared helpers.
const isAgentImport = (path) =>
  path.startsWith('internal/') ||
  path.startsWith('safety/') ||
  path === 'core/word-diff' ||
  isMarkdownGrammar(path);

const checkAgentRule = ({
  fail,
  fromFile,
  resolvedTarget,
  rootDir,
  spec,
  vnextRoot,
}) => {
  const target = sourcePath(vnextRoot, resolvedTarget);
  if (isAgentImport(target)) return;
  fail(
    `[DAG Layer 4 agent] ${relative(rootDir, fromFile)} may import only internal, safety, core/word-diff.ts and markdown/grammar, found "${spec}" -> "${target}"`
  );
};

export const checkLayerRule = ({
  fail,
  fromDomain,
  fromFile,
  isPureBarrel,
  resolvedTarget,
  rootDir,
  spec,
  toDomain,
  vnextRoot,
}) => {
  if (!toDomain || fromDomain === toDomain) return;

  if (fromDomain === 'agent') {
    checkAgentRule({
      fail,
      fromFile,
      resolvedTarget,
      rootDir,
      spec,
      vnextRoot,
    });
    return;
  }
  if (fromDomain === 'ai') {
    checkEditorAiRule({
      fail,
      fromFile,
      resolvedTarget,
      rootDir,
      spec,
      toDomain,
      vnextRoot,
    });
  }

  if (LAYER_0.has(fromDomain)) {
    if (toDomain === 'dom' && spec.endsWith('/kernel/view/types')) return;
    fail(
      `[DAG Layer 0] ${relative(rootDir, fromFile)} cannot import "${spec}" (target domain "${toDomain}")`
    );
    return;
  }
  if (LAYER_1.has(fromDomain)) {
    if (!LAYER_0.has(toDomain)) {
      fail(
        `[DAG Layer 1] ${relative(rootDir, fromFile)} may import Layer 0 only, found "${spec}" -> "${toDomain}"`
      );
    }
    return;
  }
  if (LAYER_2_STATIC.has(fromDomain)) {
    if (!LAYER_0.has(toDomain)) {
      fail(
        `[DAG Layer 2 static] ${relative(rootDir, fromFile)} must be DOM/React-free (Layer 0 only), found "${spec}" -> "${toDomain}"`
      );
    }
    return;
  }
  if (LAYER_2_REACT.has(fromDomain)) {
    const fromRel = relative(vnextRoot, fromFile).replaceAll('\\', '/');
    if (fromRel === 'react/index.ts' && isPureBarrel) return;
    if (!LAYER_0.has(toDomain) && !LAYER_1.has(toDomain)) {
      fail(
        `[DAG Layer 2 react] ${relative(rootDir, fromFile)} may import Layers 0-1 only, found "${spec}" -> "${toDomain}"`
      );
    }
    return;
  }

  const fromOrderIdx = LAYER_3_ORDERED.indexOf(fromDomain);
  if (fromOrderIdx !== -1) {
    const toOrderIdx = LAYER_3_ORDERED.indexOf(toDomain);
    if (toOrderIdx > fromOrderIdx) {
      fail(
        `[DAG Layer 3 order] ${relative(rootDir, fromFile)} ("${fromDomain}") cannot import later capability "${toDomain}" ("${spec}")`
      );
    }
    if (
      !LAYER_0.has(toDomain) &&
      toOrderIdx === -1 &&
      !LAYER_3_SIBLINGS.has(toDomain)
    ) {
      fail(
        `[DAG Layer 3] ${relative(rootDir, fromFile)} cannot import "${toDomain}" ("${spec}")`
      );
    }
    return;
  }

  if (LAYER_3_SIBLINGS.has(fromDomain)) {
    const allowed =
      LAYER_0.has(toDomain) ||
      LAYER_3_ORDERED.includes(toDomain) ||
      LAYER_3_SIBLINGS.has(toDomain);
    if (!allowed) {
      fail(
        `[DAG Layer 3 sibling] ${relative(rootDir, fromFile)} ("${fromDomain}") cannot import "${toDomain}" ("${spec}")`
      );
    }
    return;
  }

  // Layer 4 headless files cannot import Layer 2 react
  if (
    LAYER_2_REACT.has(toDomain) &&
    !isReactAllowedFile(vnextRoot, fromFile, fromDomain)
  ) {
    fail(
      `[DAG Layer 4] Headless file ${relative(rootDir, fromFile)} cannot import React layer ("${spec}")`
    );
  }
};

export const checkDomainAcyclicity = (domainGraph, fail) => {
  const state = new Map();
  const stack = [];
  const visit = (node) => {
    state.set(node, 1);
    stack.push(node);
    const neighbors = domainGraph.get(node);
    if (neighbors) {
      for (const next of neighbors) {
        const st = state.get(next) ?? 0;
        if (st === 1) {
          const cycleStart = stack.indexOf(next);
          const cycle = [...stack.slice(cycleStart), next].join(' -> ');
          fail(`[DAG Cycle] Circular dependency detected: ${cycle}`);
        } else if (st === 0) {
          visit(next);
        }
      }
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const node of domainGraph.keys()) {
    if ((state.get(node) ?? 0) === 0) visit(node);
  }
};

export const checkLegacyReverseEdges = ({
  astParser,
  fail,
  rootDir,
  vnextRoot,
}) => {
  const legacyPlateFiles = walkTsFiles(
    resolve(rootDir, 'packages/platejs/src')
  ).filter((file) => !file.startsWith(`${vnextRoot}/`));
  const legacyPliteFiles = walkTsFiles(
    resolve(rootDir, 'packages/plitejs/src')
  );
  for (const file of [...legacyPlateFiles, ...legacyPliteFiles]) {
    const content = readFileSync(file, 'utf-8');
    if (
      content.includes('vnext') ||
      content.includes('platejs/core') ||
      content.includes('platejs/lens')
    ) {
      const specs = extractImportsFromParsedAst(
        parseSourceAst(astParser, content, file, { attachComment: false }),
        content
      );
      for (const spec of specs) {
        if (
          spec.includes('vnext') ||
          spec === 'platejs/core' ||
          spec === 'platejs/lens'
        ) {
          fail(
            `[No-Edge Reverse] Legacy file ${relative(rootDir, file)} imports vNext "${spec}"`
          );
        }
      }
    }
  }
};
