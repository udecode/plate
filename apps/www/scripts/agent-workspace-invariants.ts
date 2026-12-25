import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

import ts from '@typescript/typescript6';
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
const REPO_ROOT = resolve(import.meta.dir, '../../..');
const AGENT_APP_DIR = resolve(REPO_ROOT, 'private-apps/agent');
const AGENT_SRC_DIR = resolve(AGENT_APP_DIR, 'src');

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

const collectTsFiles = (
  dir: string,
  opts: Readonly<{ includeTests?: boolean }> = {}
): readonly string[] => {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = resolve(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'registry') {
          continue;
        }
        walk(abs);
        continue;
      }
      if (!/\.[cm]?[jt]sx?$/u.test(entry.name)) continue;
      if (
        !opts.includeTests &&
        /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(entry.name)
      ) {
        continue;
      }
      results.push(abs);
    }
  };
  walk(dir);
  return results.sort();
};

const WEB_STORAGE_NAMES = new Set(['localStorage', 'sessionStorage']);
const BANNED_EVENT_BUS_RE =
  /\b(?:plate-agent-modality-updated|artifact-room-edit)\b/u;
const BESPOKE_COARSE_SIZING_RE =
  /(?:^|[\s"'`:])(?:[a-z0-9-:[\]]*?)pointer-coarse:(?:min-h|h|min-w|w|size)-/u;
const SEMANTIC_ALPHA_RE =
  /(?:^|[\s"'`:])(?:[a-z0-9-:[\]]*?)(?:text-(?:muted-foreground|foreground|subtle-foreground)|ring-ring)\/\d+\b/u;
const FOCUS_RING_KILL_RE = /\b(?:focus(?:-visible)?:ring-0|no-focus-ring)\b/u;
const GUEST_STORE_SPEC_RE =
  /^(?:@\/lib\/guest-store(?:\/.*)?|\.\.?\/(?:.*\/)?guest-store(?:\/.*)?)$/u;
const FORBIDDEN_ROOM_SEED_SPEC_RE =
  /(?:^|\/)(?:agent-workspace-presets|agent-live-blocks-client|artifact-sandbox|chat-doc-artifact-presets|live-block-presets)(?:\.[cm]?[jt]sx?)?$/u;
const FORBIDDEN_ISOMORPHIC_PACKAGES = new Set([
  'platejs/react',
  'platejs/sync/react',
  'react',
  'react-dom',
]);
const USE_CLIENT_DIRECTIVE_RE =
  /^\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*['"]use client['"]\s*;?/u;

const resolveAgentImportFile = (
  fromFile: string,
  spec: string
): string | null => {
  if (spec.startsWith('@/')) {
    const base = resolve(AGENT_SRC_DIR, spec.slice(2));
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
  }
  return resolveRelativeFile(fromFile, spec);
};

const findIsomorphicSeedViolation = (
  entryFile: string,
  readSource: (file: string) => string = (file) => readFileSync(file, 'utf-8'),
  resolveLocal: (
    fromFile: string,
    spec: string
  ) => string | null = resolveAgentImportFile,
  opts: Readonly<{
    forbidAllRuntimeImports?: boolean;
    forbidExternalPackages?: boolean;
  }> = {}
): readonly string[] | null => {
  const visited = new Set<string>();
  const queue: Array<{ file: string; trail: readonly string[] }> = [
    { file: entryFile, trail: [entryFile] },
  ];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current.file)) continue;
    visited.add(current.file);

    const source = readSource(current.file);
    if (USE_CLIENT_DIRECTIVE_RE.test(source)) {
      return [...current.trail, "'use client'"];
    }
    for (const spec of extractRuntimeSpecifiers(source)) {
      const isLocal = spec.startsWith('.') || spec.startsWith('@/');
      if (
        opts.forbidAllRuntimeImports ||
        (opts.forbidExternalPackages && !isLocal) ||
        FORBIDDEN_ISOMORPHIC_PACKAGES.has(spec) ||
        spec.startsWith('platejs/react/') ||
        spec.startsWith('platejs/sync/react/') ||
        spec.startsWith('react/') ||
        spec.startsWith('react-dom/')
      ) {
        return [...current.trail, spec];
      }
      const next = resolveLocal(current.file, spec);
      if (next && !visited.has(next)) {
        queue.push({ file: next, trail: [...current.trail, next] });
      }
    }
  }
  return null;
};

const isNonValueStorageIdentifier = (node: ts.Identifier): boolean => {
  const { parent } = node;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return true;
  }
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  if (
    (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  if (
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isTypeReferenceNode(parent)
  ) {
    return true;
  }
  return false;
};

const scanAgentSourceViolations = (source: string, filename = 'input.tsx') => {
  const scriptKind = filename.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filename.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );
  const hits = {
    bespokeCoarseSizing: false,
    customEventBus: false,
    focusRingKill: false,
    guestStoreImport: false,
    rawImeIsComposing: false,
    rawWebStorage: false,
    roomSeedDuplicate: false,
    semanticAlpha: false,
  };

  const checkStringText = (text: string) => {
    if (BANNED_EVENT_BUS_RE.test(text)) {
      hits.customEventBus = true;
    }
    if (BESPOKE_COARSE_SIZING_RE.test(text)) hits.bespokeCoarseSizing = true;
    if (SEMANTIC_ALPHA_RE.test(text)) hits.semanticAlpha = true;
    if (FOCUS_RING_KILL_RE.test(text)) hits.focusRingKill = true;
  };

  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      if (GUEST_STORE_SPEC_RE.test(node.moduleSpecifier.text)) {
        hits.guestStoreImport = true;
      }
      if (FORBIDDEN_ROOM_SEED_SPEC_RE.test(node.moduleSpecifier.text)) {
        hits.roomSeedDuplicate = true;
      }
    }

    if (ts.isCallExpression(node)) {
      const isDynamicImport =
        node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === 'require';
      const firstArg = node.arguments[0];
      if (
        (isDynamicImport || isRequire) &&
        firstArg &&
        (ts.isStringLiteral(firstArg) ||
          ts.isNoSubstitutionTemplateLiteral(firstArg))
      ) {
        if (GUEST_STORE_SPEC_RE.test(firstArg.text)) {
          hits.guestStoreImport = true;
        }
        if (FORBIDDEN_ROOM_SEED_SPEC_RE.test(firstArg.text)) {
          hits.roomSeedDuplicate = true;
        }
      }
    }

    if (ts.isNewExpression(node)) {
      const expr = node.expression;
      const isCustomEvent =
        (ts.isIdentifier(expr) && expr.text === 'CustomEvent') ||
        (ts.isPropertyAccessExpression(expr) &&
          expr.name.text === 'CustomEvent');
      if (isCustomEvent) hits.customEventBus = true;
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'isComposing'
    ) {
      hits.rawImeIsComposing = true;
    } else if (
      ts.isElementAccessExpression(node) &&
      (ts.isStringLiteral(node.argumentExpression) ||
        ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) &&
      node.argumentExpression.text === 'isComposing'
    ) {
      hits.rawImeIsComposing = true;
    } else if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      ((node.propertyName &&
        ts.isIdentifier(node.propertyName) &&
        node.propertyName.text === 'isComposing') ||
        (!node.propertyName &&
          ts.isIdentifier(node.name) &&
          node.name.text === 'isComposing'))
    ) {
      hits.rawImeIsComposing = true;
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      WEB_STORAGE_NAMES.has(node.name.text)
    ) {
      hits.rawWebStorage = true;
    } else if (
      ts.isElementAccessExpression(node) &&
      (ts.isStringLiteral(node.argumentExpression) ||
        ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) &&
      WEB_STORAGE_NAMES.has(node.argumentExpression.text)
    ) {
      hits.rawWebStorage = true;
    } else if (
      ts.isIdentifier(node) &&
      WEB_STORAGE_NAMES.has(node.text) &&
      !isNonValueStorageIdentifier(node)
    ) {
      hits.rawWebStorage = true;
    }

    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      checkStringText(node.text);
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return hits;
};

// Calibration: prove syntax-aware AST detectors catch static/side-effect/dynamic imports and ignore comments & plain strings.
{
  const syntheticBad = scanAgentSourceViolations(`
    import '@/lib/guest-store/threads';
    import { createPricingLiveBlockSpec } from '@/lib/agent-workspace-presets';
    const cls = 'pointer-coarse:min-h-9 text-foreground/75 focus-visible:ring-0';
    window.localStorage.setItem('a', 'b');
    window.dispatchEvent(new CustomEvent('plate-agent-modality-updated'));
    const badIme = event.nativeEvent.isComposing;
  `);
  const syntheticDynamic = scanAgentSourceViolations(`
    export const load = () => import('@/lib/guest-store/modalities');
  `);
  const syntheticRequire = scanAgentSourceViolations(`
    export const load = () => require('./guest-store/storage');
  `);
  const syntheticClean = scanAgentSourceViolations(`
    // localStorage CustomEvent pointer-coarse:min-h-9 text-foreground/75 focus-visible:ring-0 event.isComposing
    /* import '@/lib/guest-store/threads'; */
    import { buildInitialAgentDesignDoc } from '@/lib/artifact-seed-docs';
    import { getAgentWorkspaceSession } from '@/lib/session/agent-workspace-session';
    import { isComposingKeyEvent } from 'platejs/dom';
    type KeyLike = { isComposing?: boolean; key: string };
    const checkIme = (e: KeyLike) => isComposingKeyEvent(e);
    const label = 'Do not use localStorage directly';
    const cls = 'h-(--control-h-default) text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring';
    export { buildInitialAgentDesignDoc, checkIme, getAgentWorkspaceSession, label, cls };
  `);
  const syntheticDestructuredIme = scanAgentSourceViolations(`
    const f = (event: KeyboardEvent) => { const { isComposing } = event; return isComposing; };
    export { f };
  `);
  const syntheticRelativeRoomSeed = scanAgentSourceViolations(`
    import { buildInitialAgentDesignDoc } from '../../lib/agent-live-blocks-client';
    export { buildInitialAgentDesignDoc };
  `);
  const syntheticIsoFiles: Readonly<Record<string, string>> = {
    '/iso/client-hop.ts': "'use client';\nexport const x = 1;",
    '/iso/entry-bad.ts': "import { x } from './client-hop';\nexport { x };",
    '/iso/entry-ok.ts':
      "import type { Editor } from 'platejs';\nexport type T = Editor;",
    '/iso/entry-pkg.ts': "import { z } from './pkg-hop';\nexport { z };",
    '/iso/pkg-hop.ts': "import { z } from 'zod';\nexport { z };",
  };
  const isoBad = findIsomorphicSeedViolation(
    '/iso/entry-bad.ts',
    (f) => syntheticIsoFiles[f] ?? '',
    (_from, spec) => (spec === './client-hop' ? '/iso/client-hop.ts' : null)
  );
  const isoPkgBad = findIsomorphicSeedViolation(
    '/iso/entry-pkg.ts',
    (f) => syntheticIsoFiles[f] ?? '',
    (_from, spec) => (spec === './pkg-hop' ? '/iso/pkg-hop.ts' : null),
    { forbidExternalPackages: true }
  );
  const isoLocalBad = findIsomorphicSeedViolation(
    '/iso/entry-pkg.ts',
    (f) => syntheticIsoFiles[f] ?? '',
    (_from, spec) => (spec === './pkg-hop' ? '/iso/pkg-hop.ts' : null),
    { forbidAllRuntimeImports: true }
  );
  const isoOk = findIsomorphicSeedViolation(
    '/iso/entry-ok.ts',
    (f) => syntheticIsoFiles[f] ?? '',
    () => null,
    { forbidAllRuntimeImports: true, forbidExternalPackages: true }
  );
  check(
    'calibration-agent-app-shell-detectors',
    'calibration:agent-app-shell',
    syntheticBad.rawWebStorage &&
      syntheticBad.customEventBus &&
      syntheticBad.bespokeCoarseSizing &&
      syntheticBad.semanticAlpha &&
      syntheticBad.focusRingKill &&
      syntheticBad.guestStoreImport &&
      syntheticBad.rawImeIsComposing &&
      syntheticBad.roomSeedDuplicate &&
      syntheticDestructuredIme.rawImeIsComposing &&
      syntheticRelativeRoomSeed.roomSeedDuplicate &&
      isoBad !== null &&
      isoBad.at(-1) === "'use client'" &&
      isoPkgBad !== null &&
      isoPkgBad.at(-1) === 'zod' &&
      isoLocalBad !== null &&
      isoLocalBad.at(-1) === './pkg-hop' &&
      isoOk === null &&
      syntheticDynamic.guestStoreImport &&
      syntheticRequire.guestStoreImport &&
      !syntheticClean.rawWebStorage &&
      !syntheticClean.customEventBus &&
      !syntheticClean.bespokeCoarseSizing &&
      !syntheticClean.semanticAlpha &&
      !syntheticClean.focusRingKill &&
      !syntheticClean.guestStoreImport &&
      !syntheticClean.rawImeIsComposing &&
      !syntheticClean.roomSeedDuplicate,
    `Agent app-shell AST detector calibration failed: bad=${JSON.stringify(syntheticBad)}, dynamic=${JSON.stringify(syntheticDynamic)}, require=${JSON.stringify(syntheticRequire)}, clean=${JSON.stringify(syntheticClean)}`,
    'Fix syntax-aware AST detectors in agent-workspace-invariants.ts.'
  );
}

const HAS_AGENT_APP = existsSync(AGENT_SRC_DIR);

const FAILURE_LINE_RE =
  /(?:error:|Error:|FAIL|\(fail\)|AssertionError|Cannot find|Expected:|Received:)/u;

const summarizeCommandFailure = (output: string, errorMessage?: string) => {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const errorLines = lines.filter((line) => FAILURE_LINE_RE.test(line));
  const tailLines = lines.slice(-6);
  const combined = [...new Set([...errorLines.slice(0, 6), ...tailLines])];
  if (errorMessage) combined.unshift(errorMessage);
  return combined.join(' | ');
};

if (HAS_AGENT_APP) {
  const ensureAgentAppSynced = () => {
    const syncScript = resolve(AGENT_APP_DIR, 'tooling/sync-plate.mjs');
    if (!existsSync(syncScript)) return { ok: true, summary: '' };
    const platePrebuilt = (process.env.PLATE_DIST_PREBUILT ?? '')
      .split(',')
      .map((item) => item.trim())
      .includes('platejs');
    const proc = spawnSync(
      'node',
      [
        'tooling/sync-plate.mjs',
        '--local',
        '--packages-only',
        '--allow-unused',
        ...(platePrebuilt ? ['--no-build'] : []),
      ],
      {
        cwd: AGENT_APP_DIR,
        encoding: 'utf-8',
        env: { ...process.env, CI: '1', LEFTHOOK: '0' },
      }
    );
    if (proc.status === 0) return { ok: true, summary: '' };
    const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`.trim();
    return {
      ok: false,
      summary: summarizeCommandFailure(output, proc.error?.message),
    };
  };

  const agentSync = ensureAgentAppSynced();

  const relFromAgent = (abs: string) =>
    relative(AGENT_SRC_DIR, abs).replaceAll('\\', '/');

  const guardedFiles = collectTsFiles(AGENT_SRC_DIR);

  const storageViolations: string[] = [];
  const eventBusViolations: string[] = [];
  const guestStoreViolations: string[] = [];
  const chromeViolations: string[] = [];
  const rawImeViolations: string[] = [];
  const roomSeedViolations: string[] = [];

  for (const abs of guardedFiles) {
    const rel = relFromAgent(abs);
    const hits = scanAgentSourceViolations(readFileSync(abs, 'utf-8'), abs);

    const allowedWebStorage =
      rel.startsWith('lib/session/') ||
      rel === 'lib/guest-store/import-prune.ts' ||
      rel === 'components/theme-provider.tsx';
    if (!allowedWebStorage && hits.rawWebStorage) {
      storageViolations.push(rel);
    }

    if (hits.customEventBus) {
      eventBusViolations.push(rel);
    }

    if (hits.rawImeIsComposing) {
      rawImeViolations.push(rel);
    }

    if (rel === 'server/sync/room-seeding.ts' && hits.roomSeedDuplicate) {
      roomSeedViolations.push(rel);
    }

    const allowedGuestStore =
      rel.startsWith('lib/session/') ||
      rel.startsWith('lib/transport/') ||
      rel.startsWith('lib/guest-store/');
    if (!allowedGuestStore && hits.guestStoreImport) {
      guestStoreViolations.push(rel);
    }

    if (rel.startsWith('components/') || rel.startsWith('app/')) {
      const problems: string[] = [];
      if (hits.bespokeCoarseSizing) problems.push('pointer-coarse sizing');
      if (hits.semanticAlpha) problems.push('semantic alpha dilution');
      if (hits.focusRingKill) problems.push('focus-ring kill');
      if (problems.length > 0) {
        chromeViolations.push(`${rel} (${problems.join(', ')})`);
      }
    }
  }

  check(
    'agent-shell-no-raw-web-storage',
    'agent-app:raw-web-storage',
    storageViolations.length === 0,
    `Raw localStorage/sessionStorage found outside session/theme boundary: ${storageViolations.join(', ')}`,
    'Route all browser storage through AgentWorkspaceSession (or components/theme-provider.tsx for device theme).'
  );

  check(
    'agent-shell-no-custom-event-bus',
    'agent-app:custom-event-bus',
    eventBusViolations.length === 0,
    `Legacy CustomEvent bus found in Agent app: ${eventBusViolations.join(', ')}`,
    'Use typed subscriptions on AgentWorkspaceSession instead of window CustomEvent buses.'
  );

  check(
    'agent-shell-single-guest-store-boundary',
    'agent-app:guest-store-boundary',
    guestStoreViolations.length === 0,
    `Direct guest-store imports outside session/transport boundary: ${guestStoreViolations.join(', ')}`,
    'Import guest persistence only through src/lib/session or src/lib/transport.'
  );

  check(
    'agent-shell-no-raw-ime-iscomposing',
    'agent-app:raw-ime-iscomposing',
    rawImeViolations.length === 0,
    `Raw .isComposing property access found in Agent app: ${rawImeViolations.join(', ')}`,
    "Use isComposingKeyEvent(event) from 'platejs/dom' so Safari/Android keyCode 229 and key === 'Process' IME composition events are guarded."
  );

  const seedBoundaryEntries = [
    {
      forbidAllRuntimeImports: true,
      forbidExternalPackages: true,
      rel: 'lib/modality-seed-docs.ts',
    },
    {
      forbidAllRuntimeImports: false,
      forbidExternalPackages: true,
      rel: 'lib/artifact-seed-docs.ts',
    },
    {
      forbidAllRuntimeImports: false,
      forbidExternalPackages: false,
      rel: 'server/sync/room-seeding.ts',
    },
  ] as const;
  const isomorphicSeedLeaks: string[] = [];
  for (const {
    forbidAllRuntimeImports,
    forbidExternalPackages,
    rel: relEntry,
  } of seedBoundaryEntries) {
    const leak = findIsomorphicSeedViolation(
      resolve(AGENT_SRC_DIR, relEntry),
      undefined,
      undefined,
      { forbidAllRuntimeImports, forbidExternalPackages }
    );
    if (leak) {
      isomorphicSeedLeaks.push(
        `${relEntry}: ${leak.map((part) => (part.startsWith(AGENT_SRC_DIR) ? relFromAgent(part) : part)).join(' -> ')}`
      );
    }
  }

  check(
    'agent-seed-single-source-of-truth',
    'agent-app:seed-single-source-of-truth',
    roomSeedViolations.length === 0 && isomorphicSeedLeaks.length === 0,
    roomSeedViolations.length > 0
      ? `Server room-seeding.ts imports client preset/sandbox modules or duplicates seeded data: ${roomSeedViolations.join(', ')}`
      : `Isomorphic seed boundary leaked runtime dependency: ${isomorphicSeedLeaks.join('; ')}`,
    'Keep src/lib/modality-seed-docs.ts free of all runtime imports, keep src/lib/artifact-seed-docs.ts free of external runtime package imports, and keep server/sync/room-seeding.ts free of client/React imports.'
  );

  const globalsCss = readFileSync(
    resolve(AGENT_SRC_DIR, 'app/globals.css'),
    'utf-8'
  );
  const coarseBlockMatch = globalsCss.match(
    /@media\s*\(pointer:\s*coarse\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/u
  );
  const coarseBlock = coarseBlockMatch?.[1] ?? '';
  const has40pxTokens =
    /--control-h-sm:\s*2\.5rem;/u.test(coarseBlock) &&
    /--control-h-default:\s*2\.5rem;/u.test(coarseBlock) &&
    /--control-h-lg:\s*2\.75rem;/u.test(coarseBlock);

  check(
    'agent-shell-touch-tokens-and-contrast',
    'agent-app:touch-tokens-and-contrast',
    has40pxTokens && chromeViolations.length === 0,
    !has40pxTokens
      ? 'private-apps/agent/src/app/globals.css is missing 40px (2.5rem) --control-h-* coarse pointer tokens.'
      : `Chrome guardrail violations in Agent components: ${chromeViolations.join('; ')}`,
    'Keep --control-h-* coarse tokens at >=2.5rem in globals.css and fix all chrome sizing/alpha/focus violations.'
  );

  const runAgentBehaviorSuite = (files: readonly string[]) => {
    if (!agentSync.ok) {
      return {
        ok: false,
        summary: `sync-plate failed: ${agentSync.summary}`,
      };
    }
    const proc = spawnSync(
      process.execPath,
      ['test', '--conditions=production', ...files],
      {
        cwd: AGENT_APP_DIR,
        encoding: 'utf-8',
      }
    );
    const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`.trim();
    return {
      ok: proc.status === 0,
      summary: summarizeCommandFailure(output, proc.error?.message),
    };
  };

  const signoutProof = runAgentBehaviorSuite([
    'src/components/share/share-redemption-and-cache.test.ts',
    'src/components/workspace/workspace-settings-dialog.test.ts',
    'src/lib/session/agent-workspace-session.test.ts',
  ]);
  check(
    'agent-shell-atomic-signout',
    'agent-app:behavioral-atomic-signout',
    signoutProof.ok,
    `Behavioral atomic sign-out & session reset suite failed: ${signoutProof.summary}`,
    'Run `cd private-apps/agent && bun test --conditions=production src/components/workspace/workspace-settings-dialog.test.ts src/lib/session/agent-workspace-session.test.ts` and fix failing assertions.'
  );

  const syncProof = runAgentBehaviorSuite([
    'src/server/sync/sync-cut1-unification.test.ts',
  ]);
  check(
    'agent-sync-fail-closed-ws-auth',
    'agent-app:behavioral-fail-closed-ws-auth',
    syncProof.ok,
    `Behavioral fail-closed /rooms/* WS auth & sync suite failed: ${syncProof.summary}`,
    'Run `cd private-apps/agent && bun test --conditions=production src/server/sync/sync-cut1-unification.test.ts` and fix failing assertions.'
  );
  check(
    'agent-sync-single-kernel-auth',
    'agent-app:behavioral-single-kernel-auth',
    syncProof.ok,
    `Behavioral single kernel.authorizeWorkspaceTurn() & structured write suite failed: ${syncProof.summary}`,
    'Run `cd private-apps/agent && bun test --conditions=production src/server/sync/sync-cut1-unification.test.ts` and fix failing assertions.'
  );
}

const AGENT_APP_SHELL_LAWS = [
  'agent-shell-no-raw-web-storage',
  'agent-shell-no-custom-event-bus',
  'agent-shell-single-guest-store-boundary',
  'agent-shell-no-raw-ime-iscomposing',
  'agent-seed-single-source-of-truth',
  'agent-shell-touch-tokens-and-contrast',
  'agent-shell-atomic-signout',
  'agent-sync-fail-closed-ws-auth',
  'agent-sync-single-kernel-auth',
] as const;

const REQUIRED_LAWS = [
  'light-chrome-transitive-boundary',
  'calibration-transitive-import-walker',
  'calibration-hydration-oracle',
  'calibration-agent-app-shell-detectors',
  'cached-preview-never-confirmed',
  'monotonic-confirmed-version',
  'dirty-flag-monotonic',
  'dirty-document-never-overwritten',
  'lower-version-triggers-stale-write',
  'persist-queue-fifo-after-error',
  ...(HAS_AGENT_APP ? AGENT_APP_SHELL_LAWS : []),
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
