import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { packageTestFiles } from '../../entrypoints/entrypoint-turbo.mjs';
import { commonDir } from '../check-steps.mjs';
import { storedGraph } from '../import-graph.mjs';
import { repoTrackedFiles, root } from './affected-reach.mjs';

let imports;
export const importGraph = () => {
  if (imports) return imports;
  const real = realpathSync(root);
  const realPrefix = `${real}/`;
  const relPath = (file) =>
    file.startsWith(realPrefix)
      ? file.slice(realPrefix.length)
      : relative(real, file);
  const { moduleSpecifiers, resolveImport, save } = storedGraph(
    join(commonDir(root), 'plate-imports'),
    real
  );
  process.once('exit', save);
  const edges = new Map();
  const edgesOf = (file) => {
    if (!edges.has(file)) {
      let specifiers = [];
      try {
        specifiers = moduleSpecifiers(file);
      } catch {
        // A file that does not parse has no imports to follow; typecheck and
        // the test that loads it report the parse error.
      }
      edges.set(
        file,
        specifiers
          .map((specifier) => resolveImport(file, specifier))
          .filter(Boolean)
      );
    }
    return edges.get(file);
  };
  imports = { edgesOf, real, relPath };
  return imports;
};

const PACKAGE_ROOT_BARRELS = new Set([
  'packages/platejs/src/core/index.ts',
  'packages/platejs/src/react/index.ts',
  'packages/platejs/src/subpaths/react/index.ts',
  'packages/platejs/src/subpaths/root/index.ts',
  'packages/test/src/index.ts',
]);
const PACKAGE_BARREL_RE = /(?:^|\/)index\.[cm]?[jt]sx?$/u;
const MAX_PACKAGE_TEST_DEPTH = 3;
const MAX_NON_BARREL_HUB_FANOUT = 60;
const MAX_TEST_HELPER_FANOUT = 5;
const MAX_TRANSITIVE_PER_FILE = 25;
const MAX_TRANSITIVE_TOTAL = 80;

const isPackageTestHelper = (file, tests) =>
  /\/(?:test|__tests__)\//u.test(file) && !tests.has(file);

const PLATE_AREA_RE = /^packages\/platejs\/src\/([^/]+)\//u;

const testOwnsModule = (test, mod) => {
  if (dirname(test) === dirname(mod)) return true;
  const plateArea = PLATE_AREA_RE.exec(mod);
  return Boolean(
    plateArea && test.startsWith(`packages/platejs/test/${plateArea[1]}`)
  );
};

let packageGraphCache;
const packageTestGraph = () => {
  if (packageGraphCache) return packageGraphCache;
  const { edgesOf, real, relPath } = importGraph();
  const tests = new Set();
  for (const [test, { browser }] of packageTestFiles()) {
    if (!browser) tests.add(test);
  }
  const directTests = new Map();
  const reverseEdges = new Map();
  const seen = new Set();
  const pending = [...tests].map((test) => join(real, test));
  while (pending.length > 0) {
    const current = pending.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    const currentRel = relPath(current);
    const isTest = tests.has(currentRel);
    for (const dep of edgesOf(current)) {
      const depRel = relPath(dep);
      if (!reverseEdges.has(depRel)) reverseEdges.set(depRel, new Set());
      reverseEdges.get(depRel).add(currentRel);
      if (isTest) {
        if (!directTests.has(depRel)) directTests.set(depRel, new Set());
        directTests.get(depRel).add(currentRel);
      }
      if (!seen.has(dep)) pending.push(dep);
    }
  }
  packageGraphCache = { directTests, reverseEdges, tests };
  return packageGraphCache;
};

export const directPackageImporters = (file) => [
  ...(packageTestGraph().reverseEdges.get(file) ?? []),
];

const WORKSPACE_REVERSE_IGNORED_PREFIXES = [
  '.agents/',
  '.claude/',
  '.codex/',
  'apps/www/public/',
  'apps/www/src/__registry__/',
  'apps/www/src/components/ui/',
  'benchmarks/slate-v2/donor/',
  'content/',
  'docs/',
  'private-apps/',
  'skills/',
  'tooling/plite/donor/',
  'tooling/scripts/__fixtures__/load-trace/',
];

let workspaceReverseCache;
const workspaceReverseEdges = () => {
  if (workspaceReverseCache) return workspaceReverseCache;
  const { edgesOf, real, relPath } = importGraph();
  const reverse = new Map();
  for (const file of repoTrackedFiles()) {
    if (
      !/\.[cm]?[jt]sx?$/u.test(file) ||
      file.endsWith('.d.ts') ||
      WORKSPACE_REVERSE_IGNORED_PREFIXES.some((prefix) =>
        file.startsWith(prefix)
      ) ||
      /^apps\/www\/src\/registry\/bases\/[^/]+\/ui\//u.test(file)
    ) {
      continue;
    }
    const abs = join(real, file);
    if (!existsSync(abs)) continue;
    for (const dep of edgesOf(abs)) {
      const depRel = relPath(dep);
      if (!reverse.has(depRel)) reverse.set(depRel, new Set());
      reverse.get(depRel).add(file);
    }
  }
  workspaceReverseCache = reverse;
  return workspaceReverseCache;
};

/**
 * Direct importers across the workspace (plus 1 extra hop through non-root
 * subpath barrels so re-exported type changes still lint their consumers).
 */
export const directWorkspaceImporters = (
  file,
  { expandBarrels = true, max = 250 } = {}
) => {
  const reverse = workspaceReverseEdges();
  const found = new Set();
  const barrelFrontier = [];
  for (const importer of reverse.get(file) ?? []) {
    found.add(importer);
    if (found.size > max) {
      return { importers: [...found], overflow: true };
    }
    if (
      expandBarrels &&
      PACKAGE_BARREL_RE.test(importer) &&
      !PACKAGE_ROOT_BARRELS.has(importer)
    ) {
      barrelFrontier.push(importer);
    }
  }
  for (const barrel of barrelFrontier) {
    for (const importer of reverse.get(barrel) ?? []) {
      if (importer === file) continue;
      found.add(importer);
      if (found.size > max) {
        return { importers: [...found], overflow: true };
      }
    }
  }
  return { importers: [...found], overflow: false };
};

export const directPackageTestImporters = (files) => {
  if (!files.some((file) => file.startsWith('packages/'))) return [];
  const { directTests, reverseEdges, tests } = packageTestGraph();
  const direct = new Set();
  const groups = [];

  for (const file of files) {
    if (!file.startsWith('packages/')) continue;
    if (tests.has(file)) {
      direct.add(file);
      continue;
    }
    const fileDirect = directTests.get(file);
    if (fileDirect) {
      for (const test of fileDirect) direct.add(test);
    }
    const directCount = fileDirect?.size ?? 0;

    // 1-hop test helpers count as direct test bridges (e.g. root barrels),
    // except for narrow 1-3 direct-test files so they keep their narrow slow cap.
    const found = new Map();
    const record = (test, depth, ownerDepth) => {
      const owned = ownerDepth < Infinity;
      const prev = found.get(test);
      if (
        !prev ||
        (owned && !prev.owned) ||
        (owned === prev.owned &&
          (depth < prev.depth ||
            (depth === prev.depth && ownerDepth < prev.ownerDepth)))
      ) {
        found.set(test, { depth, owned, ownerDepth });
      }
    };
    if (directCount === 0 || directCount > 3) {
      for (const importer of reverseEdges.get(file) ?? []) {
        if (!isPackageTestHelper(importer, tests)) continue;
        const helperTests = directTests.get(importer);
        if (!helperTests || helperTests.size > MAX_TEST_HELPER_FANOUT) continue;
        for (const test of helperTests) {
          record(test, 2, 0);
        }
      }
    }

    // Files with 1-3 direct tests stay narrow so package-tests.mjs can apply
    // its narrow direct-importer slow cap without transitive fanout noise.
    // Blind-spot files (0 direct tests) expand up to depth 3; broad core files
    // (>3 direct tests) add only depth-2 owning tests so root/hub changes stay bounded.
    if (
      !PACKAGE_ROOT_BARRELS.has(file) &&
      (directCount === 0 || directCount > 3)
    ) {
      const maxDepth = directCount === 0 ? MAX_PACKAGE_TEST_DEPTH : 2;
      const visited = new Set([file]);
      const ownerDirs = new Map([[dirname(file), 0]]);
      const ownerAreas = new Map();
      const fileArea = PLATE_AREA_RE.exec(file)?.[1];
      if (fileArea) ownerAreas.set(fileArea, 0);
      const knownOwnerDepth = (test) => {
        let best = ownerDirs.get(dirname(test)) ?? Infinity;
        for (const [area, areaDepth] of ownerAreas) {
          if (
            areaDepth < best &&
            test.startsWith(`packages/platejs/test/${area}`)
          ) {
            best = areaDepth;
          }
        }
        return best;
      };
      let frontier = [file];
      for (
        let depth = 1;
        depth <= maxDepth && frontier.length > 0;
        depth += 1
      ) {
        const next = [];
        for (const node of frontier) {
          const importers = reverseEdges.get(node);
          if (!importers) continue;
          const isIntermediate = depth >= 2;
          const helper = isPackageTestHelper(node, tests);
          const restrictToOwners =
            isIntermediate &&
            !helper &&
            (PACKAGE_BARREL_RE.test(node) ||
              importers.size > MAX_NON_BARREL_HUB_FANOUT);
          for (const importer of importers) {
            if (tests.has(importer)) {
              let ownerDepth = Infinity;
              if (testOwnsModule(importer, file)) {
                ownerDepth = 0;
              } else {
                const known = knownOwnerDepth(importer);
                if (helper || testOwnsModule(importer, node)) {
                  ownerDepth = Math.min(depth - 1, known);
                } else if (!restrictToOwners) {
                  ownerDepth = known;
                }
              }
              const owned = ownerDepth < Infinity;
              if (
                (restrictToOwners || (directCount > 3 && depth === 2)) &&
                !owned
              ) {
                continue;
              }
              record(importer, depth, ownerDepth);
            } else if (!visited.has(importer) && !restrictToOwners) {
              visited.add(importer);
              if (PACKAGE_ROOT_BARRELS.has(importer)) continue;
              next.push(importer);
            }
          }
        }
        for (const mod of next) {
          if (PACKAGE_BARREL_RE.test(mod)) continue;
          const dir = dirname(mod);
          if (!ownerDirs.has(dir)) ownerDirs.set(dir, depth);
          const area = PLATE_AREA_RE.exec(mod)?.[1];
          if (area && !ownerAreas.has(area)) ownerAreas.set(area, depth);
        }
        frontier = next;
      }
    }

    const candidates = [...found.entries()]
      .filter(([test]) => !direct.has(test))
      .map(([test, info]) => ({ ...info, test }))
      .sort(
        (a, b) =>
          Number(b.owned) - Number(a.owned) ||
          a.depth - b.depth ||
          a.ownerDepth - b.ownerDepth ||
          a.test.localeCompare(b.test)
      )
      .slice(0, MAX_TRANSITIVE_PER_FILE);

    if (candidates.length > 0) {
      groups.push({ blindSpot: directCount === 0, candidates });
    }
  }

  // Round-robin across files (blind-spot files first) so broad edits never
  // starve zero-direct-coverage modules under the transitive cap.
  const orderedGroups = [
    ...groups.filter((group) => group.blindSpot),
    ...groups.filter((group) => !group.blindSpot),
  ];
  const transitive = new Set();
  for (
    let index = 0;
    index < MAX_TRANSITIVE_PER_FILE && transitive.size < MAX_TRANSITIVE_TOTAL;
    index += 1
  ) {
    for (const group of orderedGroups) {
      if (transitive.size >= MAX_TRANSITIVE_TOTAL) break;
      const item = group.candidates[index];
      if (!item || direct.has(item.test) || transitive.has(item.test)) continue;
      transitive.add(item.test);
    }
  }

  return [...new Set([...direct, ...transitive])].sort((a, b) =>
    a.localeCompare(b)
  );
};
