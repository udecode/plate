import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import type { AgentBehaviorProofs } from './agent-behavior-runner';
import { collectTsFiles, type InvariantCheckFn } from './harness';
import {
  createAgentImportResolver,
  findIsomorphicSeedViolation,
} from './import-graph';

export { startAgentBehaviorProofs } from './agent-behavior-runner';

export const AGENT_APP_SHELL_LAWS = [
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

const BASE_CANDIDATE_RE =
  /CustomEvent|plate-agent-modality-updated|artifact-room-edit|isComposing|\\u00[4-7][0-9a-fA-F]|\\u\{0*[4-7][0-9a-fA-F]\}|\\x[4-7][0-9a-fA-F]/u;
const STORAGE_CANDIDATE_RE = /localStorage|sessionStorage/u;
const GUEST_STORE_CANDIDATE_RE = /guest-store/u;
const CHROME_CANDIDATE_RE =
  /pointer-coarse:(?:min-h|h|min-w|w|size)-|(?:text-(?:muted-foreground|foreground|subtle-foreground)|ring-ring)\/\d+|focus(?:-visible)?:ring-0|no-focus-ring/u;
const ROOM_SEED_CANDIDATE_RE =
  /agent-workspace-presets|agent-live-blocks-client|artifact-sandbox|chat-doc-artifact-presets|live-block-presets/u;

type SourceViolationHits = Readonly<{
  bespokeCoarseSizing: boolean;
  customEventBus: boolean;
  focusRingKill: boolean;
  guestStoreImport: boolean;
  rawImeIsComposing: boolean;
  rawWebStorage: boolean;
  roomSeedDuplicate: boolean;
  semanticAlpha: boolean;
}>;

export const runAgentAppStaticChecks = (
  check: InvariantCheckFn,
  {
    agentSrcDir,
    scanAgentSourceViolations,
  }: Readonly<{
    agentSrcDir: string;
    scanAgentSourceViolations: (
      source: string,
      filename?: string
    ) => SourceViolationHits;
  }>
) => {
  const relFromAgent = (abs: string) =>
    relative(agentSrcDir, abs).replaceAll('\\', '/');
  const resolveAgentImport = createAgentImportResolver(agentSrcDir);

  const guardedFiles = collectTsFiles(agentSrcDir);
  const storageViolations: string[] = [];
  const eventBusViolations: string[] = [];
  const guestStoreViolations: string[] = [];
  const chromeViolations: string[] = [];
  const rawImeViolations: string[] = [];
  const roomSeedViolations: string[] = [];

  for (const abs of guardedFiles) {
    const rel = relFromAgent(abs);
    const source = readFileSync(abs, 'utf-8');

    const allowedWebStorage =
      rel.startsWith('lib/session/') ||
      rel === 'lib/guest-store/import-prune.ts' ||
      rel === 'components/theme-provider.tsx';
    const allowedGuestStore =
      rel.startsWith('lib/session/') ||
      rel.startsWith('lib/transport/') ||
      rel.startsWith('lib/guest-store/');
    const checkChrome = rel.startsWith('components/') || rel.startsWith('app/');
    const checkRoomSeed = rel === 'server/sync/room-seeding.ts';

    const needsAstScan =
      BASE_CANDIDATE_RE.test(source) ||
      (!allowedWebStorage && STORAGE_CANDIDATE_RE.test(source)) ||
      (!allowedGuestStore && GUEST_STORE_CANDIDATE_RE.test(source)) ||
      (checkChrome && CHROME_CANDIDATE_RE.test(source)) ||
      (checkRoomSeed && ROOM_SEED_CANDIDATE_RE.test(source));

    if (!needsAstScan) continue;

    const hits = scanAgentSourceViolations(source, abs);

    if (!allowedWebStorage && hits.rawWebStorage) {
      storageViolations.push(rel);
    }

    if (hits.customEventBus) {
      eventBusViolations.push(rel);
    }

    if (hits.rawImeIsComposing) {
      rawImeViolations.push(rel);
    }

    if (checkRoomSeed && hits.roomSeedDuplicate) {
      roomSeedViolations.push(rel);
    }

    if (!allowedGuestStore && hits.guestStoreImport) {
      guestStoreViolations.push(rel);
    }

    if (checkChrome) {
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
      resolve(agentSrcDir, relEntry),
      resolveAgentImport,
      undefined,
      { forbidAllRuntimeImports, forbidExternalPackages }
    );
    if (leak) {
      isomorphicSeedLeaks.push(
        `${relEntry}: ${leak.map((part) => (part.startsWith(agentSrcDir) ? relFromAgent(part) : part)).join(' -> ')}`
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
    resolve(agentSrcDir, 'app/globals.css'),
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
};

export const recordAgentBehaviorChecks = (
  check: InvariantCheckFn,
  { signoutProof, syncProof }: AgentBehaviorProofs
) => {
  check(
    'agent-shell-atomic-signout',
    'agent-app:behavioral-atomic-signout',
    signoutProof.ok,
    `Behavioral atomic sign-out & session reset suite failed: ${signoutProof.summary}`,
    'Run `cd private-apps/agent && bun test --conditions=production src/components/workspace/workspace-settings-dialog.test.ts src/lib/session/agent-workspace-session.test.ts` and fix failing assertions.'
  );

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
};
