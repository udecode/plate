import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertReached } from '../../../tooling/scripts/oracle-assertions';
import { EDITOR_EXPORT_PADDING } from '../src/registry/components/editor/editor-shell';
import { runCalibrations } from './mobile-layout-invariants/calibrations';
import { checkHtmlExportPaddingFormula } from './mobile-layout-invariants/css-and-zoom-oracles';
import { runPaperZoomChecks } from './mobile-layout-invariants/paper-zoom-suite';
import {
  checkMobileSourceInvariants,
  collectGuardedMobileFiles,
} from './mobile-layout-invariants/source-invariants';
import {
  MOBILE_OVERFLOW_SPEC_PATH,
  runMobileTestContractParityCheck,
} from './mobile-layout-invariants/test-contract-parity';
import {
  INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS,
  type MobileLayoutViolation,
  PHONE_WIDTHS,
} from './mobile-layout-invariants/types';
import { runUiSdkVisualViewportChecks } from './mobile-layout-invariants/ui-sdk-viewport-oracle';

const parseArgs = () => {
  const args = process.argv.slice(2);
  let light = false;
  let caseFilter: string | null = null;

  for (const arg of args) {
    if (arg === '--light') {
      light = true;
    } else if (arg === '--all') {
      continue;
    } else if (arg.startsWith('--case=')) {
      caseFilter = arg.slice('--case='.length);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }

  return { caseFilter, light };
};

const runMobileLayoutInvariants = async ({
  caseFilter = null,
  light = false,
  rootDir,
}: {
  caseFilter?: string | null;
  light?: boolean;
  rootDir: string;
}): Promise<{
  casesChecked: number;
  filesChecked: number;
  violations: MobileLayoutViolation[];
}> => {
  runCalibrations();

  const matchesCase = (id: string) =>
    caseFilter === null || id.includes(caseFilter);
  const violations: MobileLayoutViolation[] = [];
  let casesChecked = 0;

  let reachedHtmlExport = false;
  let reachedPagedSurfaces = 0;
  let reachedPreviewHeightGuards = 0;
  let reachedUiSdkVisualViewport = false;
  let reachedKeyboardToolbarFiles = 0;
  let reachedTurnIntoFiles = 0;
  let reachedRowPeekFile = false;
  let reachedSwitchFiles = 0;
  let reachedMobileTestContract = false;

  if (matchesCase('ui-sdk-visual-viewport')) {
    const uiSdkResult = await runUiSdkVisualViewportChecks(rootDir);
    casesChecked += uiSdkResult.casesChecked;
    reachedUiSdkVisualViewport = true;
    violations.push(...uiSdkResult.violations);
  }

  if (matchesCase('html-export-padding')) {
    casesChecked += PHONE_WIDTHS.length + 1;
    reachedHtmlExport = true;
    violations.push(...checkHtmlExportPaddingFormula(EDITOR_EXPORT_PADDING));
  }

  const paperZoomResult = await runPaperZoomChecks({
    light,
    matchesCase,
    rootDir,
  });
  casesChecked += paperZoomResult.casesChecked;
  violations.push(...paperZoomResult.violations);

  const guardedFiles = collectGuardedMobileFiles(rootDir);
  for (const rel of guardedFiles) {
    if (!matchesCase(rel) && caseFilter !== null) continue;
    const sourceText = fs.readFileSync(path.join(rootDir, rel), 'utf-8');
    casesChecked += 1;
    if (
      sourceText.includes('PaginationContent') ||
      sourceText.includes('PaginationPlugin.configure')
    ) {
      reachedPagedSurfaces += 1;
    }
    if (INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS.has(rel)) {
      reachedPreviewHeightGuards += 1;
    }
    if (rel.endsWith('/floating-toolbar.tsx')) {
      reachedKeyboardToolbarFiles += 1;
    }
    if (rel.endsWith('/turn-into-toolbar-button.tsx')) {
      reachedTurnIntoFiles += 1;
    }
    if (rel.endsWith('/row-peek.tsx')) {
      reachedRowPeekFile = true;
    }
    if (
      sourceText.includes('role="switch"') ||
      sourceText.includes("role='switch'")
    ) {
      reachedSwitchFiles += 1;
    }
    violations.push(...checkMobileSourceInvariants(rel, sourceText));
  }

  if (matchesCase('mobile-test-contract')) {
    const contractResult = runMobileTestContractParityCheck(rootDir);
    if (contractResult.checked) {
      casesChecked += 1;
      reachedMobileTestContract = true;
      violations.push(...contractResult.violations);
    }
  }

  if (caseFilter === null) {
    assertReached('html-export-css-evaluated', reachedHtmlExport);
    assertReached('ui-sdk-visual-viewport-checked', reachedUiSdkVisualViewport);
    assertReached(
      'keyboard-toolbar-files-checked',
      reachedKeyboardToolbarFiles >= 1
    );
    assertReached('turn-into-files-checked', reachedTurnIntoFiles >= 1);
    if (
      fs.existsSync(
        path.join(
          rootDir,
          'private-apps/space/apps/web/src/components/row-peek/row-peek.tsx'
        )
      )
    ) {
      assertReached('row-peek-file-checked', reachedRowPeekFile);
    }
    if (fs.existsSync(path.join(rootDir, MOBILE_OVERFLOW_SPEC_PATH))) {
      assertReached('mobile-test-contract-checked', reachedMobileTestContract);
    }
    assertReached('paged-surfaces-scanned', reachedPagedSurfaces >= 2);
    assertReached('switch-touch-targets-checked', reachedSwitchFiles >= 5);
    assertReached(
      'docs-preview-height-checked',
      reachedPreviewHeightGuards >= 4
    );
    assertReached('chrome-files-scanned', guardedFiles.length >= 6);
    if (paperZoomResult.hasPaperZoom) {
      assertReached(
        'narrow-390-paged-checked',
        paperZoomResult.reachedNarrow390
      );
      assertReached(
        'landscape-1056-checked',
        paperZoomResult.reachedLandscape1056
      );
      assertReached('desktop-1280-checked', paperZoomResult.reachedDesktop1280);
      assertReached(
        'pageless-mobile-checked',
        paperZoomResult.reachedPagelessMobile
      );
    }
  }

  return {
    casesChecked,
    filesChecked: guardedFiles.length,
    violations,
  };
};

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const { caseFilter, light } = parseArgs();
  const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../..'
  );
  const { casesChecked, filesChecked, violations } =
    await runMobileLayoutInvariants({
      caseFilter,
      light,
      rootDir,
    });

  if (violations.length > 0) {
    for (const v of violations) {
      const loc = v.file ? `${v.file}${v.line ? `:${v.line}` : ''}` : v.caseId;
      console.error(
        `[mobile-layout-invariants:${v.law}] ${loc} (${v.caseId})\n  ${v.detail}\n  Fix: ${v.fix}`
      );
    }
    process.exit(1);
  }

  console.log(
    `mobile-layout-invariants: ok (${casesChecked} checks across ${filesChecked} guarded files${light ? ', light' : ''})`
  );
}
