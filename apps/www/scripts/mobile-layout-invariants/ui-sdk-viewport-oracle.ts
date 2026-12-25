import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

import ts from '@typescript/typescript6';

import { assertCalibration } from '../../../../tooling/scripts/oracle-assertions';
import type {
  MobileLayoutViolation,
  UiSdkPositionModule,
  UiSdkRect,
} from './types';

const extractNamedFunctionSource = (
  sourceText: string,
  fnName: string
): string | null => {
  const sf = ts.createSourceFile(
    'position.js',
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );
  let found: string | null = null;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === fnName) {
      found = node.getText(sf);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
};

const checkUiSdkVisualViewportOracle = (
  visibleViewportSource: string,
  computePlacement: UiSdkPositionModule['computePlacement'],
  file: string
): MobileLayoutViolation[] => {
  const violations: MobileLayoutViolation[] = [];
  const evalVisibleViewport = (
    win: {
      scrollX: number;
      scrollY: number;
      visualViewport: {
        height: number;
        offsetLeft: number;
        offsetTop: number;
        pageLeft: number;
        pageTop: number;
        width: number;
      };
    },
    doc: { documentElement: { clientHeight: number; clientWidth: number } }
  ): UiSdkRect =>
    vm.runInNewContext(`${visibleViewportSource}\nvisibleViewport();`, {
      document: doc,
      window: win,
    }) as UiSdkRect;

  const doc = { documentElement: { clientHeight: 844, clientWidth: 390 } };
  const placement = {
    align: 'start',
    alignOffset: 0,
    collisionPadding: 8,
    inside: false,
    rtl: false,
    side: 'top',
    sideOffset: 4,
  };
  const menuSize = { height: 252, width: 204 };

  // Real iPhone Safari state from plate-private#518: getBoundingClientRect() is in visual-viewport space (0..361) while pageTop === scrollY === offsetTop === 272.
  const iosViewport = evalVisibleViewport(
    {
      scrollX: 0,
      scrollY: 272,
      visualViewport: {
        height: 361,
        offsetLeft: 0,
        offsetTop: 272,
        pageLeft: 0,
        pageTop: 272,
        width: 390,
      },
    },
    doc
  );
  const iosAnchor = { height: 32, width: 100, x: 48, y: 329 };
  const iosPlaced = computePlacement(
    iosAnchor,
    menuSize,
    iosViewport,
    placement
  );
  if (
    iosViewport.y !== 0 ||
    iosPlaced.side !== 'top' ||
    iosPlaced.y < 8 ||
    iosPlaced.y + menuSize.height > iosAnchor.y
  ) {
    violations.push({
      caseId: 'ui-sdk-visual-viewport:ios-safari-panned',
      detail: `iOS Safari panned visualViewport returned y=${iosViewport.y} and placed side="${iosPlaced.side}" at y=${iosPlaced.y} (expected y=0, side="top" above anchor y=${iosAnchor.y}).`,
      file,
      fix: 'Normalize visibleViewport() origin in @ui-sdk/core position.js with Math.min(Math.max(0, visual.pageTop - window.scrollY), Math.max(0, visual.offsetTop)) (and X equivalent) so iOS Safari and Chrome coordinate spaces align (plate-private#518).',
      law: 'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE',
    });
  }

  // Chrome layout-viewport state: getBoundingClientRect() is in layout-viewport space (272..633) while pageTop === offsetTop === 272 and scrollY === 0.
  const chromeViewport = evalVisibleViewport(
    {
      scrollX: 0,
      scrollY: 0,
      visualViewport: {
        height: 361,
        offsetLeft: 0,
        offsetTop: 272,
        pageLeft: 0,
        pageTop: 272,
        width: 390,
      },
    },
    doc
  );
  const chromeAnchor = { height: 32, width: 100, x: 48, y: 601 };
  const chromePlaced = computePlacement(
    chromeAnchor,
    menuSize,
    chromeViewport,
    placement
  );
  if (
    chromeViewport.y !== 272 ||
    chromePlaced.side !== 'top' ||
    chromePlaced.y < 280 ||
    chromePlaced.y + menuSize.height > chromeAnchor.y
  ) {
    violations.push({
      caseId: 'ui-sdk-visual-viewport:chrome-layout-panned',
      detail: `Chrome layout-space visualViewport returned y=${chromeViewport.y} and placed side="${chromePlaced.side}" at y=${chromePlaced.y} (expected y=272, side="top" above anchor y=${chromeAnchor.y}).`,
      file,
      fix: 'Keep Chrome layout-viewport offset preserved via Math.min(Math.max(0, visual.pageTop - window.scrollY), Math.max(0, visual.offsetTop)) in @ui-sdk/core position.js.',
      law: 'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE',
    });
  }

  // Real iOS 26 Safari reproduction from plate-private#661: tall 14-item Turn into menu (599px) with flip=false must never flip to side="bottom" into the soft keyboard even when bottom room looks larger than top room.
  const lockedTopPlaced = computePlacement(
    { height: 40, width: 88, x: 64, y: 309 },
    { height: 599, width: 204 },
    { height: 362, width: 390, x: 0, y: 165 },
    { ...placement, flip: false }
  );
  if (lockedTopPlaced.side !== 'top') {
    violations.push({
      caseId: 'ui-sdk-visual-viewport:no-flip-lock-661',
      detail: `computePlacement(..., { side: "top", flip: false }) flipped to side="${lockedTopPlaced.side}" instead of staying "top".`,
      file,
      fix: 'Respect options.flip !== false and data-no-flip in @ui-sdk/core position.js so KeyboardToolbar upward menus never flip behind the soft keyboard (plate-private#661).',
      law: 'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE',
    });
  }

  return violations;
};

export const runUiSdkVisualViewportChecks = async (
  rootDir: string
): Promise<{
  casesChecked: number;
  violations: MobileLayoutViolation[];
}> => {
  const violations: MobileLayoutViolation[] = [];
  const req = createRequire(import.meta.url);
  const uiSdkPkgPath = req.resolve('@ui-sdk/core/package.json');
  const positionJsPath = path.join(
    path.dirname(uiSdkPkgPath),
    'dist/foundation/platform/position.js'
  );
  const positionMod = (await import(
    pathToFileURL(positionJsPath).href
  )) as UiSdkPositionModule;

  assertCalibration(
    'ui-sdk-unnormalized-offsetTop-518',
    'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE',
    () => {
      const buggy = checkUiSdkVisualViewportOracle(
        `function visibleViewport() {
            const visual = window.visualViewport;
            return {
              x: visual?.offsetLeft ?? 0,
              y: visual?.offsetTop ?? 0,
              width: visual?.width ?? document.documentElement.clientWidth,
              height: visual?.height ?? document.documentElement.clientHeight
            };
          }`,
        positionMod.computePlacement,
        'calibration/position.js'
      );
      if (buggy.length > 0) {
        throw new Error(buggy.map((v) => v.law).join(','));
      }
    }
  );

  const positionSource = fs.readFileSync(positionJsPath, 'utf-8');
  const visibleViewportSrc = extractNamedFunctionSource(
    positionSource,
    'visibleViewport'
  );
  let casesChecked = 2;

  if (!visibleViewportSrc) {
    violations.push({
      caseId: 'ui-sdk-visual-viewport:missing-fn',
      detail:
        'Could not extract visibleViewport() from @ui-sdk/core position.js.',
      file: path.relative(rootDir, positionJsPath),
      fix: 'Verify @ui-sdk/core dist/foundation/platform/position.js defines visibleViewport().',
      law: 'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE',
    });
  } else {
    violations.push(
      ...checkUiSdkVisualViewportOracle(
        visibleViewportSrc,
        positionMod.computePlacement,
        'patches/@ui-sdk__core@0.1.0-beta.24.patch'
      )
    );
  }

  if (
    !positionSource.includes('data-no-flip') ||
    !positionSource.includes('origin.y < 0')
  ) {
    violations.push({
      caseId: 'ui-sdk-visual-viewport:position-no-flip-and-origin',
      detail:
        '@ui-sdk/core position.js is missing data-no-flip or fixed-origin visualViewport normalization.',
      file: 'patches/@ui-sdk__core@0.1.0-beta.24.patch',
      fix: 'Patch @ui-sdk/core position.js to honor data-no-flip and normalize viewport origin when origin.y < 0 (plate-private#661).',
      law: 'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE',
    });
  }

  const rootPatchRel = 'patches/@ui-sdk__core@0.1.0-beta.24.patch';
  const rootPatchAbs = path.join(rootDir, rootPatchRel);
  const rootPatchText = fs.existsSync(rootPatchAbs)
    ? fs.readFileSync(rootPatchAbs, 'utf-8')
    : '';
  for (const templateDir of [
    'private-apps/space',
    'private-apps/paper',
    'private-apps/agent',
  ]) {
    const pkgAbs = path.join(rootDir, templateDir, 'package.json');
    if (!fs.existsSync(pkgAbs)) continue;
    casesChecked += 1;
    const pkg = JSON.parse(fs.readFileSync(pkgAbs, 'utf-8')) as {
      patchedDependencies?: Record<string, string>;
    };
    const patchEntry = pkg.patchedDependencies?.['@ui-sdk/core@0.1.0-beta.24'];
    const templatePatchAbs = patchEntry
      ? path.join(rootDir, templateDir, patchEntry)
      : '';
    const matchesRoot =
      Boolean(templatePatchAbs) &&
      fs.existsSync(templatePatchAbs) &&
      fs.readFileSync(templatePatchAbs, 'utf-8') === rootPatchText;
    if (!matchesRoot) {
      violations.push({
        caseId: `ui-sdk-visual-viewport:template-patch:${templateDir}`,
        detail: `${templateDir} is missing or out-of-sync on patchedDependencies["@ui-sdk/core@0.1.0-beta.24"] (found=${String(patchEntry ?? 'none')}).`,
        file: `${templateDir}/package.json`,
        fix: `Copy ${rootPatchRel} to ${templateDir}/${rootPatchRel} and declare patchedDependencies["@ui-sdk/core@0.1.0-beta.24"] so iOS visualViewport menu positioning stays synced (plate-private#661).`,
        law: 'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE',
      });
    }
  }

  return { casesChecked, violations };
};
