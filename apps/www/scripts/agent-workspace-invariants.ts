import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import type { EditorDocumentValue } from 'platejs';

import {
  type ArtifactHydrationEvent,
  type ArtifactHydrationMap,
  createInitialHydrationMap,
  createSerializedPersistQueue,
  getConfirmedArtifactVersion,
  isArtifactVersionConfirmed,
  reduceArtifactHydration,
  resolveHydratedWorkspaceDocument,
} from '../src/registry/components/editor/artifact-hydration';

const light = process.argv.includes('--light');
const caseArg = process.argv.find((arg) => arg.startsWith('--case='));
const caseFilter = caseArg ? caseArg.slice('--case='.length) : null;

const EDITOR_DIR = resolve(
  import.meta.dir,
  '../src/registry/components/editor'
);

type Violation = Readonly<{
  caseId: string;
  detail: string;
  fix: string;
  law: string;
}>;

const violations: Violation[] = [];
const lawCounts = new Map<string, number>();

const check = (
  law: string,
  caseId: string,
  condition: boolean,
  detail: string,
  fix: string
) => {
  if (caseFilter && !caseId.includes(caseFilter) && !law.includes(caseFilter)) {
    return;
  }
  lawCounts.set(law, (lawCounts.get(law) ?? 0) + 1);
  if (!condition) {
    violations.push({ caseId, detail, fix, law });
  }
};

const makeDoc = (text: string, id = 'p1'): EditorDocumentValue => ({
  children: [{ children: [{ text }], id, type: 'paragraph' }],
});

const makeRng = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

// Extract runtime (non-type-only) static import/re-export specifiers from TS/TSX source.
const extractRuntimeSpecifiers = (source: string): readonly string[] => {
  const specs: string[] = [];
  const stmtRe =
    /(?:^|\n)\s*(import|export)\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  const sideEffectRe = /(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;

  for (const match of source.matchAll(stmtRe)) {
    const clause = match[2] ?? '';
    const spec = match[3] ?? '';
    if (!spec) continue;
    // Skip `import { type Foo, type Bar } from '...'` where every named binding is type-only.
    const brace = clause.match(/^\{([\s\S]*)\}$/);
    if (brace) {
      const members = brace[1]
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      if (
        members.length > 0 &&
        members.every((part) => /^type\s+/.test(part))
      ) {
        continue;
      }
    }
    specs.push(spec);
  }
  for (const match of source.matchAll(sideEffectRe)) {
    if (match[1]) specs.push(match[1]);
  }
  return specs;
};

const resolveRelativeFile = (fromFile: string, spec: string): string | null => {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, 'index.ts'),
    resolve(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

const findTransitiveRuntimeImport = (
  entryFile: string,
  forbidden: ReadonlySet<string>,
  readSource: (file: string) => string = (file) => readFileSync(file, 'utf-8'),
  resolveRel: (
    fromFile: string,
    spec: string
  ) => string | null = resolveRelativeFile
): readonly string[] | null => {
  const visited = new Set<string>();
  const queue: Array<{ file: string; trail: readonly string[] }> = [
    { file: entryFile, trail: [entryFile] },
  ];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current.file)) continue;
    visited.add(current.file);

    const specs = extractRuntimeSpecifiers(readSource(current.file));
    for (const spec of specs) {
      if (forbidden.has(spec)) {
        return [...current.trail, spec];
      }
      const next = resolveRel(current.file, spec);
      if (next && !visited.has(next)) {
        queue.push({ file: next, trail: [...current.trail, next] });
      }
    }
  }
  return null;
};

const FORBIDDEN_RUNTIME_PACKAGES = new Set([
  'platejs/react',
  'platejs/sync/react',
]);

const LIGHT_CHROME_ENTRIES = [
  'artifact-chrome-tokens.ts',
  'artifact-status-pill.tsx',
  'agent-workspace-shell.tsx',
] as const;

for (const file of LIGHT_CHROME_ENTRIES) {
  const abs = resolve(EDITOR_DIR, file);
  const leak = findTransitiveRuntimeImport(abs, FORBIDDEN_RUNTIME_PACKAGES);
  check(
    'light-chrome-transitive-boundary',
    `import-graph:${file}`,
    leak === null,
    `${file} transitively imports editor runtime: ${leak?.join(' -> ')}`,
    `Keep ${file} and its relative imports free of platejs/react and platejs/sync/react.`
  );
}

// Calibration: prove the transitive walker catches a 2-hop runtime leak and ignores `import type`.
{
  const virtualFiles: Readonly<Record<string, string>> = {
    '/v/entry.ts':
      "import type { Editor } from 'platejs/react';\nimport { x } from './mid';\nexport const y = x;",
    '/v/mid.ts': "import { useSyncStatus } from 'platejs/sync/react';",
    '/v/type-only.ts':
      "import { type Editor, type Value } from 'platejs/react';\nexport type T = Editor;",
  };
  const readV = (file: string) => virtualFiles[file] ?? '';
  const resolveV = (_from: string, spec: string) =>
    spec === './mid' ? '/v/mid.ts' : null;

  const detected = findTransitiveRuntimeImport(
    '/v/entry.ts',
    FORBIDDEN_RUNTIME_PACKAGES,
    readV,
    resolveV
  );
  const typeOnly = findTransitiveRuntimeImport(
    '/v/type-only.ts',
    FORBIDDEN_RUNTIME_PACKAGES,
    readV,
    resolveV
  );
  check(
    'calibration-transitive-import-walker',
    'calibration:import-walker',
    detected !== null &&
      detected.at(-1) === 'platejs/sync/react' &&
      typeOnly === null,
    `Transitive import calibration failed: detected=${JSON.stringify(detected)}, typeOnly=${JSON.stringify(typeOnly)}`,
    'Fix extractRuntimeSpecifiers or findTransitiveRuntimeImport in agent-workspace-invariants.ts.'
  );
}

// Independent reference oracle for ArtifactHydrationState transitions.
const checkHydrationTransition = (
  prev: ReturnType<typeof createInitialHydrationMap>[string] | undefined,
  next: ReturnType<typeof createInitialHydrationMap>[string] | undefined,
  event: ArtifactHydrationEvent,
  highWaterVersion: number | undefined,
  dirtySeen: boolean,
  caseId: string
) => {
  const nextConfirmed = getConfirmedArtifactVersion(next);
  if (
    !(event.type === 'persist-saved' && event.allowDowngrade) &&
    highWaterVersion !== undefined &&
    nextConfirmed !== undefined
  ) {
    check(
      'monotonic-confirmed-version',
      caseId,
      nextConfirmed >= highWaterVersion,
      `Confirmed version downgraded from ${highWaterVersion} to ${nextConfirmed} on ${event.type}`,
      'Reject lower versions into stale-write in reduceArtifactHydration.'
    );
  }

  if (dirtySeen) {
    check(
      'dirty-flag-monotonic',
      caseId,
      Boolean(next?.dirty),
      `dirty flag cleared unexpectedly after mark-dirty on ${event.type}`,
      'Preserve dirty=true across hydration transitions until scope-reset.'
    );

    const resolved = resolveHydratedWorkspaceDocument(
      { document: makeDoc('Server doc'), version: 99 },
      makeDoc('Initial'),
      makeDoc('Initial'),
      next
    );
    check(
      'dirty-document-never-overwritten',
      caseId,
      resolved === null,
      'resolveHydratedWorkspaceDocument overwrote a dirty local document.',
      'Return null when isArtifactHydrationDirty(hydration) is true.'
    );
  }

  const prevConfirmed = getConfirmedArtifactVersion(prev);
  if (
    prevConfirmed !== undefined &&
    ((event.type === 'load-settled' &&
      event.saved !== null &&
      event.saved.version < prevConfirmed) ||
      (event.type === 'persist-saved' &&
        !event.allowDowngrade &&
        event.saved.version < prevConfirmed))
  ) {
    check(
      'lower-version-triggers-stale-write',
      caseId,
      next?.kind === 'stale-write' && next.version === prevConfirmed,
      `Expected stale-write keeping version ${prevConfirmed}, got ${JSON.stringify(next)}`,
      'Transition lower incoming versions to stale-write in reduceArtifactHydration.'
    );
  }
};

// Calibration: prove a synthetic downgrade violates the hydration oracle.
{
  const buggyNext = {
    dirty: false,
    kind: 'confirmed' as const,
    revision: 1,
    version: 2,
  };
  const confirmed = getConfirmedArtifactVersion(buggyNext);
  check(
    'calibration-hydration-oracle',
    'calibration:hydration-downgrade',
    confirmed !== undefined && confirmed < 5,
    'Hydration downgrade calibration did not detect version 2 < 5.',
    'Check hydration oracle comparator in agent-workspace-invariants.ts.'
  );
}

const seedCount = light ? 24 : 96;
const stepsPerSeed = light ? 20 : 40;

for (let seed = 1; seed <= seedCount; seed += 1) {
  const rng = makeRng(seed * 4999 + 13);
  const artifactId = `doc-${seed}`;
  let map: ArtifactHydrationMap = createInitialHydrationMap(
    [{ id: artifactId }],
    { hasLoader: true }
  );

  if (seed % 2 === 0) {
    map = {
      [artifactId]: {
        cachedVersion: 1 + Math.floor(rng() * 5),
        dirty: false,
        kind: 'cached-preview',
        revision: 0,
      },
    };
    check(
      'cached-preview-never-confirmed',
      `hydration-seed-${seed}:init`,
      !isArtifactVersionConfirmed(map[artifactId]) &&
        getConfirmedArtifactVersion(map[artifactId]) === undefined,
      'cached-preview state falsely reported server confirmation.',
      'Keep cached-preview unconfirmed in artifact-hydration.ts.'
    );
  }

  let highWaterVersion: number | undefined;
  let dirtySeen = false;

  for (let step = 0; step < stepsPerSeed; step += 1) {
    const roll = Math.floor(rng() * 6);
    let event: ArtifactHydrationEvent;

    if (roll === 0) {
      event = { artifactId, type: 'start-sync' };
    } else if (roll === 1) {
      event = { artifactId, type: 'mark-dirty' };
      dirtySeen = true;
    } else if (roll === 2) {
      event = { artifactId, type: 'load-failed' };
    } else if (roll === 3) {
      const version = 1 + Math.floor(rng() * 10);
      event = {
        artifactId,
        hydratedDocument: rng() < 0.5,
        saved: rng() < 0.15 ? null : { version },
        type: 'load-settled',
      };
    } else if (roll === 4) {
      const version = 1 + Math.floor(rng() * 10);
      event = {
        artifactId,
        saved: { version },
        type: 'persist-saved',
      };
    } else {
      const version = 1 + Math.floor(rng() * 5);
      event = {
        allowDowngrade: true,
        artifactId,
        saved: { version },
        type: 'persist-saved',
      };
    }

    const prev = map[artifactId];
    const nextMap = reduceArtifactHydration(map, event);
    const next = nextMap[artifactId];
    const caseId = `hydration-seed-${seed}:step-${step}:${event.type}`;

    checkHydrationTransition(
      prev,
      next,
      event,
      highWaterVersion,
      dirtySeen,
      caseId
    );

    if (event.type === 'persist-saved' && event.allowDowngrade) {
      highWaterVersion = event.saved.version;
    } else {
      const nextConfirmed = getConfirmedArtifactVersion(next);
      if (
        nextConfirmed !== undefined &&
        (highWaterVersion === undefined || nextConfirmed > highWaterVersion)
      ) {
        highWaterVersion = nextConfirmed;
      }
    }

    map = nextMap;
  }
}

{
  const queue = createSerializedPersistQueue();
  const order: string[] = [];

  const p1 = queue.enqueue('a', async () => {
    await new Promise<void>((resolveTimer) => {
      setTimeout(resolveTimer, 15);
    });
    order.push('a1');
    return 1;
  });
  const p2 = queue
    .enqueue('a', () => {
      order.push('a2-fail');
      throw new Error('transient');
    })
    .catch(() => 'caught');
  const p3 = queue.enqueue('a', () => {
    order.push('a3');
    return Promise.resolve(3);
  });

  const results = await Promise.all([p1, p2, p3]);
  check(
    'persist-queue-fifo-after-error',
    'persist-queue:fifo',
    order.join(',') === 'a1,a2-fail,a3' &&
      results[0] === 1 &&
      results[1] === 'caught' &&
      results[2] === 3,
    `Persist queue executed out of order or stalled after error: order=${order.join(',')}, results=${JSON.stringify(results)}`,
    'Ensure createSerializedPersistQueue catches predecessor rejections and preserves FIFO ordering.'
  );
}

const REQUIRED_LAWS = [
  'light-chrome-transitive-boundary',
  'calibration-transitive-import-walker',
  'calibration-hydration-oracle',
  'cached-preview-never-confirmed',
  'monotonic-confirmed-version',
  'dirty-flag-monotonic',
  'dirty-document-never-overwritten',
  'lower-version-triggers-stale-write',
  'persist-queue-fifo-after-error',
] as const;

if (!caseFilter) {
  for (const law of REQUIRED_LAWS) {
    if ((lawCounts.get(law) ?? 0) === 0) {
      violations.push({
        caseId: `reachability:${law}`,
        detail: `Invariant law "${law}" executed 0 checks.`,
        fix: 'Ensure every declared law executes at least one witness.',
        law: 'reachability',
      });
    }
  }
}

if (violations.length > 0) {
  for (const v of violations.slice(0, 20)) {
    console.error(
      `[agent-workspace-invariants:${v.law}] (${v.caseId})\n  ${v.detail}\n  Fix: ${v.fix}`
    );
  }
  process.exit(1);
}

const totalChecks = [...lawCounts.values()].reduce((a, b) => a + b, 0);
console.log(
  `agent-workspace-invariants: ok (${totalChecks} checks across ${lawCounts.size} laws${light ? ', light' : ''})`
);
