import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  checkEffectiveDomZoomOracle,
  checkPagedZoomObservation,
  checkZoomMonotonicity,
} from './css-and-zoom-oracles';
import {
  FULL_PAGE_WIDTHS,
  FULL_VIEWPORTS,
  FULL_ZOOMS,
  LIGHT_PAGE_WIDTHS,
  LIGHT_VIEWPORTS,
  LIGHT_ZOOMS,
  type MobileLayoutViolation,
  type PaperZoomModule,
  type ZoomLayoutInput,
  type ZoomLayoutResult,
} from './types';

export type PaperZoomSuiteResult = Readonly<{
  casesChecked: number;
  hasPaperZoom: boolean;
  reachedDesktop1280: boolean;
  reachedLandscape1056: boolean;
  reachedNarrow390: boolean;
  reachedPagelessMobile: boolean;
  violations: MobileLayoutViolation[];
}>;

export const runPaperZoomChecks = async ({
  light,
  matchesCase,
  rootDir,
}: {
  light: boolean;
  matchesCase: (id: string) => boolean;
  rootDir: string;
}): Promise<PaperZoomSuiteResult> => {
  const paperZoomRel =
    'private-apps/paper/src/components/editor/plate-editor-zoom.ts';
  const paperZoomAbs = path.join(rootDir, paperZoomRel);
  const violations: MobileLayoutViolation[] = [];
  let casesChecked = 0;
  let reachedNarrow390 = false;
  let reachedLandscape1056 = false;
  let reachedDesktop1280 = false;
  let reachedPagelessMobile = false;

  if (!fs.existsSync(paperZoomAbs)) {
    return {
      casesChecked,
      hasPaperZoom: false,
      reachedDesktop1280,
      reachedLandscape1056,
      reachedNarrow390,
      reachedPagelessMobile,
      violations,
    };
  }

  const mod = (await import(
    pathToFileURL(paperZoomAbs).href
  )) as PaperZoomModule;
  const viewports = light ? LIGHT_VIEWPORTS : FULL_VIEWPORTS;
  const pageWidths = light ? LIGHT_PAGE_WIDTHS : FULL_PAGE_WIDTHS;
  const zooms = light ? LIGHT_ZOOMS : FULL_ZOOMS;

  for (const canvasWidth of viewports) {
    for (const pageWidth of pageWidths) {
      const pagedLevels: Array<{
        rawZoom: number;
        result: ZoomLayoutResult;
      }> = [];

      for (const rawZoom of zooms) {
        const caseId = `paged-zoom:paged:w${canvasWidth}:p${pageWidth}:z${rawZoom}`;
        if (matchesCase(caseId)) {
          const input: ZoomLayoutInput = {
            canvasWidth,
            contentHeight: 1056,
            isPaged: true,
            isPrint: false,
            pageWidth,
            rawZoom,
          };
          const result = mod.resolvePaperEditorZoomLayout(input);
          casesChecked += 1;
          if (canvasWidth === 390 && rawZoom === 1) reachedNarrow390 = true;
          if (pageWidth === 1056 && canvasWidth === 390) {
            reachedLandscape1056 = true;
          }
          if (canvasWidth === 1280 && rawZoom === 1) {
            reachedDesktop1280 = true;
          }
          pagedLevels.push({ rawZoom, result });
          violations.push(
            ...checkPagedZoomObservation(input, result, caseId, paperZoomRel)
          );
        }
      }

      const monoId = `paged-zoom:monotonic:w${canvasWidth}:p${pageWidth}`;
      if (pagedLevels.length >= 2 && matchesCase(monoId)) {
        casesChecked += 1;
        violations.push(
          ...checkZoomMonotonicity(
            canvasWidth,
            pageWidth,
            pagedLevels,
            monoId,
            paperZoomRel
          )
        );
      }
    }

    const pagelessId = `paged-zoom:pageless:w${canvasWidth}`;
    if (matchesCase(pagelessId)) {
      const input: ZoomLayoutInput = {
        canvasWidth,
        contentHeight: 800,
        isPaged: false,
        isPrint: false,
        pageWidth: 816,
        rawZoom: 1,
      };
      const result = mod.resolvePaperEditorZoomLayout(input);
      casesChecked += 1;
      if (canvasWidth === 390) reachedPagelessMobile = true;
      violations.push(
        ...checkPagedZoomObservation(input, result, pagelessId, paperZoomRel)
      );
    }

    const printId = `paged-zoom:print:w${canvasWidth}`;
    if (matchesCase(printId)) {
      const input: ZoomLayoutInput = {
        canvasWidth,
        contentHeight: 1056,
        isPaged: true,
        isPrint: true,
        pageWidth: 816,
        rawZoom: 1.5,
      };
      const result = mod.resolvePaperEditorZoomLayout(input);
      casesChecked += 1;
      violations.push(
        ...checkPagedZoomObservation(input, result, printId, paperZoomRel)
      );
    }
  }

  if (matchesCase('paged-zoom:boundary')) {
    casesChecked += 3;
    const zeroWidth = mod.resolvePaperEditorZoomLayout({
      canvasWidth: 0,
      contentHeight: 0,
      isPaged: true,
      isPrint: false,
      pageWidth: 0,
      rawZoom: 1,
    });
    if (
      zeroWidth.fitZoom !== 1 ||
      zeroWidth.unscaledWidth < 816 ||
      zeroWidth.scaledHeight !== 0
    ) {
      violations.push({
        caseId: 'paged-zoom:boundary:ssr-zero-width',
        detail: `Zero-width SSR fallback produced fitZoom=${zeroWidth.fitZoom}, unscaledWidth=${zeroWidth.unscaledWidth}, scaledHeight=${zeroWidth.scaledHeight}.`,
        file: paperZoomRel,
        fix: 'Keep canvasWidth=0 and pageWidth=0 safe for SSR hydration with default 816px page width.',
        law: 'DESKTOP-PAGED-IDENTITY',
      });
    }

    const pagelessZero = mod.resolvePaperEditorZoomLayout({
      canvasWidth: 0,
      contentHeight: 800,
      isPaged: false,
      isPrint: false,
      pageWidth: 816,
      rawZoom: 1,
    });
    if (pagelessZero.unscaledWidth < 768) {
      violations.push({
        caseId: 'paged-zoom:boundary:pageless-ssr',
        detail: `Pageless SSR fallback collapsed unscaledWidth to ${pagelessZero.unscaledWidth}.`,
        file: paperZoomRel,
        fix: 'Keep Pageless unscaledWidth at 768px minimum when canvasWidth is 0 before layout measurement.',
        law: 'MOBILE-PAGELESS-NO-OVERFLOW',
      });
    }

    const exactRounding = mod.resolvePaperEditorZoomLayout({
      canvasWidth: 391,
      contentHeight: 1056,
      isPaged: true,
      isPrint: false,
      pageWidth: 816,
      rawZoom: 1,
    });
    if (exactRounding.scaledWidth > 391) {
      violations.push({
        caseId: 'paged-zoom:boundary:subpixel-round-391',
        detail: `Subpixel fit rounding at 391px overflowed scaledWidth=${exactRounding.scaledWidth}.`,
        file: paperZoomRel,
        fix: 'Clamp fitted scaledWidth to canvasWidth when userZoom <= 1 so fractional scale never creates a 1px scrollbar.',
        law: 'MOBILE-PAGED-FIT-OVERFLOW',
      });
    }
  }

  if (matchesCase('effective-dom-zoom')) {
    casesChecked += 1;
    if (typeof mod.resolveEffectiveDomZoom !== 'function') {
      violations.push({
        caseId: 'effective-dom-zoom:export',
        detail:
          'resolveEffectiveDomZoom is not exported from plate-editor-zoom.ts.',
        file: paperZoomRel,
        fix: 'Export resolveEffectiveDomZoom from plate-editor-zoom.ts and consume it in DocsStatusBar.',
        law: 'EFFECTIVE-ZOOM-DOM-PARSE',
      });
    } else {
      violations.push(
        ...checkEffectiveDomZoomOracle(
          mod.resolveEffectiveDomZoom,
          paperZoomRel
        )
      );
    }
  }

  return {
    casesChecked,
    hasPaperZoom: true,
    reachedDesktop1280,
    reachedLandscape1056,
    reachedNarrow390,
    reachedPagelessMobile,
    violations,
  };
};
