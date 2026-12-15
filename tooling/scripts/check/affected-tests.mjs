import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import { packageTestFiles } from '../../entrypoints/entrypoint-turbo.mjs';
import { commonDir } from '../check-steps.mjs';
import { mentionsOutsideComments, storedGraph } from '../import-graph.mjs';
import { trackedFiles } from '../private-files.mjs';
import {
  CODE,
  inTestSuite,
  latin1Text,
  literal,
  reachesProduct,
  root,
  sources,
  TEST,
  toolingReach,
  touches,
} from './affected-reach.mjs';

// ci-workflow.test.mjs lists tooling/scripts to find check scripts that no
// step runs, and plite-browser-shards.test.mjs lists apps/plite/tests/plite-browser
// to verify shard coverage, so both reach those folders without naming each file.
const CHECK_SCRIPT = /^tooling\/scripts\/(?:check-.*|.*-check)\.mjs$/u;
const PLITE_BROWSER_SPEC =
  /^apps\/plite\/tests\/plite-browser\/.*\.(?:spec|test)\.tsx?$/u;

let imports;
const importGraph = () => {
  if (imports) return imports;
  const real = realpathSync(root);
  const { moduleSpecifiers, resolveImport, save } = storedGraph(
    join(commonDir(root), 'plate-imports'),
    real
  );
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
  imports = { edgesOf, real, save };
  return imports;
};
let testImporters;
const fastTestImporters = () => {
  if (testImporters) return testImporters;
  const { edgesOf, real, save } = importGraph();
  testImporters = new Map();
  for (const test of trackedFiles(root, { untracked: true }).filter(
    inTestSuite
  )) {
    const seen = new Set();
    const pending = [join(real, test)];
    while (pending.length > 0) {
      const file = pending.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      pending.push(...edgesOf(file));
    }
    for (const file of seen) {
      const loaded = relative(real, file);
      if (!testImporters.has(loaded)) testImporters.set(loaded, new Set());
      testImporters.get(loaded).add(test);
    }
  }
  save();
  return testImporters;
};
const namingTestsCache = new Map();
const namingTests = (file) => {
  if (namingTestsCache.has(file)) return namingTestsCache.get(file);
  const folder = dirname(file);
  const fileBaseNeedle = Buffer.from(basename(file));
  const folderBaseNeedle = folder.includes('/')
    ? Buffer.from(basename(folder))
    : null;
  const names = (dir) => {
    const folders = folder.includes('/') ? [folder] : [];
    if (dir === '.') return { files: [file], folders };
    const near = folder === dir || folder.startsWith(`${dir}/`);
    return {
      files: [file, relative(dir, file), ...(near ? [basename(file)] : [])],
      folders: [
        ...folders,
        ...(near && folder !== dir ? [folder.slice(dir.length + 1)] : []),
      ],
    };
  };
  const patterns = new Map();
  const patternFor = (dir) => {
    if (!patterns.has(dir)) {
      const { files, folders } = names(dir);
      const parts = [
        `(?:${files.map(literal).join('|')})(?![\\w.-])`,
        ...(folders.length > 0
          ? [`(?:${folders.map(literal).join('|')})(?![\\w.-]|\\/[\\w.-])`]
          : []),
      ];
      patterns.set(dir, new RegExp(`(?<![\\w.-])(?:${parts.join('|')})`, 'u'));
    }
    return patterns.get(dir);
  };
  const found = [
    ...new Set(
      sources().flatMap((script) => {
        if (
          !script.bytes.includes(fileBaseNeedle) &&
          !(
            folderBaseNeedle !== null && script.bytes.includes(folderBaseNeedle)
          )
        ) {
          return [];
        }
        const pattern = patternFor(dirname(script.file));
        return pattern.test(latin1Text(script)) &&
          mentionsOutsideComments(join(root, script.file), pattern)
          ? [...(fastTestImporters().get(script.file) ?? [])]
          : [];
      })
    ),
  ];
  namingTestsCache.set(file, found);
  return found;
};
const SCRIPT_TEST_DIR =
  /^(?:apps\/(?:plite|www)\/scripts|tooling\/(?:device|oxlint))\//u;
let scriptDirImporters;
const scriptDirTests = (file) => {
  if (!scriptDirImporters) {
    const { edgesOf, real, save } = importGraph();
    scriptDirImporters = new Map();
    const scripts = trackedFiles(root, { untracked: true }).filter(
      (candidate) =>
        SCRIPT_TEST_DIR.test(candidate) &&
        CODE.test(candidate) &&
        !TEST.test(candidate)
    );
    for (const script of scripts) {
      const seen = new Set();
      const pending = [join(real, script)];
      while (pending.length > 0) {
        const current = pending.pop();
        if (seen.has(current)) continue;
        seen.add(current);
        pending.push(...edgesOf(current));
      }
      for (const loaded of seen) {
        const rel = relative(real, loaded);
        if (!SCRIPT_TEST_DIR.test(rel)) continue;
        if (!scriptDirImporters.has(rel)) {
          scriptDirImporters.set(rel, new Set());
        }
        scriptDirImporters.get(rel).add(script);
      }
    }
    save();
  }
  const scripts = scriptDirImporters.get(file) ?? new Set([file]);
  return [...new Set([...scripts].flatMap((script) => namingTests(script)))];
};
// A test that loads a file through a computed path is missed here, and Local
// CI's full run catches it on next after landing. Bun ignores the www
// Playwright specs, so editing one cannot change the tests.
// Bun reads nearest package.json and tsconfig.json at test runtime; turbo.json
// and auxiliary tsconfigs (tsconfig.typecheck.json, tsconfig.entrypoints/*)
// do not alter fast-lane test resolution.
const TEST_BUILD_CONFIG = /(?:^|\/)(?:package|tsconfig)\.json$/u;
const PACKAGE_TURBO_CONFIG = /^packages\/[^/]+\/turbo\.json$/u;
const reachesTestsDetailCache = new WeakMap();
export const reachesTestsDetail = (files) => {
  if (reachesTestsDetailCache.has(files)) {
    return reachesTestsDetailCache.get(files);
  }
  const product = files.filter(
    (file) =>
      touches(
        '.agents/rules/',
        '.github/workflows/',
        'apps/',
        'benchmarks/',
        'content/',
        'packages/',
        'tooling/'
      )([file]) &&
      reachesProduct(file) &&
      !file.startsWith('apps/www/tests/browser/')
  );
  const matched = new Set();
  for (const file of product) {
    if (!existsSync(join(root, file))) {
      const detail = { fallback: 'missing-file', tests: null };
      reachesTestsDetailCache.set(files, detail);
      return detail;
    }
    if (TEST_BUILD_CONFIG.test(file)) {
      const detail = { fallback: 'build-config', tests: null };
      reachesTestsDetailCache.set(files, detail);
      return detail;
    }
    const importers = fastTestImporters().get(file);
    if (importers) {
      for (const test of importers) matched.add(test);
    }
    if (SCRIPT_TEST_DIR.test(file)) {
      for (const test of scriptDirTests(file)) matched.add(test);
    } else if (!importers && !CODE.test(file)) {
      for (const test of namingTests(file)) matched.add(test);
    }
  }
  for (const file of files) {
    for (const test of [
      ...(toolingReach(file)?.tests ?? []),
      ...(CHECK_SCRIPT.test(file)
        ? [
            'tooling/scripts/ci-contracts.test.mjs',
            'tooling/scripts/ci-workflow.test.mjs',
          ]
        : []),
      ...(PACKAGE_TURBO_CONFIG.test(file)
        ? ['tooling/scripts/entrypoint-turbo.test.mjs']
        : []),
      ...(PLITE_BROWSER_SPEC.test(file)
        ? ['tooling/scripts/plite-browser-shards.test.mjs']
        : []),
    ].filter(inTestSuite)) {
      matched.add(test);
    }
  }
  const detail = {
    fallback: null,
    tests: [...matched].filter((test) => existsSync(join(root, test))),
  };
  reachesTestsDetailCache.set(files, detail);
  return detail;
};
export const reachesTests = (files) => {
  const detail = reachesTestsDetail(files);
  return detail.fallback ? true : detail.tests;
};

const PACKAGE_ROOT_BARRELS = new Set([
  'packages/platejs/src/core.tsx',
  'packages/platejs/src/facade.ts',
  'packages/platejs/src/index.ts',
  'packages/platejs/src/index.tsx',
  'packages/platejs/src/react/core.tsx',
  'packages/platejs/src/react/index.tsx',
  'packages/plitejs/src/index.ts',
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

const PLITE_AREA_RE = /^packages\/plitejs\/src\/([^/]+)\//u;

const testOwnsModule = (test, mod) => {
  if (dirname(test) === dirname(mod)) return true;
  const pliteArea = PLITE_AREA_RE.exec(mod);
  return Boolean(
    pliteArea && test.startsWith(`packages/plitejs/test/${pliteArea[1]}`)
  );
};

let packageGraphCache;
const packageTestGraph = () => {
  if (packageGraphCache) return packageGraphCache;
  const { edgesOf, real, save } = importGraph();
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
    const currentRel = relative(real, current);
    const isTest = tests.has(currentRel);
    for (const dep of edgesOf(current)) {
      const depRel = relative(real, dep);
      if (!reverseEdges.has(depRel)) reverseEdges.set(depRel, new Set());
      reverseEdges.get(depRel).add(currentRel);
      if (isTest) {
        if (!directTests.has(depRel)) directTests.set(depRel, new Set());
        directTests.get(depRel).add(currentRel);
      }
      if (!seen.has(dep)) pending.push(dep);
    }
  }
  save();
  packageGraphCache = { directTests, reverseEdges, tests };
  return packageGraphCache;
};

export const directPackageImporters = (file) => [
  ...(packageTestGraph().reverseEdges.get(file) ?? []),
];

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
      const fileArea = PLITE_AREA_RE.exec(file)?.[1];
      if (fileArea) ownerAreas.set(fileArea, 0);
      const knownOwnerDepth = (test) => {
        let best = ownerDirs.get(dirname(test)) ?? Infinity;
        for (const [area, areaDepth] of ownerAreas) {
          if (
            areaDepth < best &&
            test.startsWith(`packages/plitejs/test/${area}`)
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
          const area = PLITE_AREA_RE.exec(mod)?.[1];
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
