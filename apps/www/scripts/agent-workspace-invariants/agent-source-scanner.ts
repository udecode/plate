import ts from '@typescript/typescript6';

import type { InvariantCheckFn } from './harness';
import { findIsomorphicSeedViolation } from './import-graph';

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
const ANY_VIOLATION_CANDIDATE_RE =
  /localStorage|sessionStorage|CustomEvent|plate-agent-modality-updated|artifact-room-edit|isComposing|guest-store|pointer-coarse:|(?:text-(?:muted-foreground|foreground|subtle-foreground)|ring-ring)\/|ring-0|no-focus-ring|agent-workspace-presets|agent-live-blocks-client|artifact-sandbox|chat-doc-artifact-presets|live-block-presets|\\u|\\x/u;

export const createEmptyAgentSourceHits = () => ({
  bespokeCoarseSizing: false,
  customEventBus: false,
  focusRingKill: false,
  guestStoreImport: false,
  rawImeIsComposing: false,
  rawWebStorage: false,
  roomSeedDuplicate: false,
  semanticAlpha: false,
});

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

export const scanAgentSourceViolations = (
  source: string,
  filename = 'input.tsx'
) => {
  const hits = createEmptyAgentSourceHits();
  if (!ANY_VIOLATION_CANDIDATE_RE.test(source)) {
    return hits;
  }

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

  const checkStringText = (text: string) => {
    if (BANNED_EVENT_BUS_RE.test(text)) hits.customEventBus = true;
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

export const runAgentSourceScannerCalibration = (check: InvariantCheckFn) => {
  // Calibration: prove syntax-aware AST detectors catch static/side-effect/dynamic imports and ignore comments & plain strings.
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
  const readIso = (f: string) => syntheticIsoFiles[f] ?? '';
  const isoBad = findIsomorphicSeedViolation(
    '/iso/entry-bad.ts',
    (_from, spec) => (spec === './client-hop' ? '/iso/client-hop.ts' : null),
    readIso
  );
  const isoPkgBad = findIsomorphicSeedViolation(
    '/iso/entry-pkg.ts',
    (_from, spec) => (spec === './pkg-hop' ? '/iso/pkg-hop.ts' : null),
    readIso,
    { forbidExternalPackages: true }
  );
  const isoLocalBad = findIsomorphicSeedViolation(
    '/iso/entry-pkg.ts',
    (_from, spec) => (spec === './pkg-hop' ? '/iso/pkg-hop.ts' : null),
    readIso,
    { forbidAllRuntimeImports: true }
  );
  const isoOk = findIsomorphicSeedViolation(
    '/iso/entry-ok.ts',
    () => null,
    readIso,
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
};
