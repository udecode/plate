import { assertCalibration } from '../../../../tooling/scripts/oracle-assertions';
import {
  checkHtmlExportPaddingFormula,
  checkPagedZoomObservation,
  checkZoomMonotonicity,
} from './css-and-zoom-oracles';
import { checkMobileSourceInvariants } from './source-invariants';
import type { ZoomLayoutResult } from './types';

export const runCalibrations = () => {
  assertCalibration(
    'unscaled-816px-sheet-at-390px',
    'MOBILE-PAGED-FIT-OVERFLOW',
    () => {
      const violations = checkPagedZoomObservation(
        {
          canvasWidth: 390,
          contentHeight: 1056,
          isPaged: true,
          isPrint: false,
          pageWidth: 816,
          rawZoom: 1,
        },
        {
          effectiveZoom: 1,
          fitZoom: 1,
          isZoomed: false,
          scaledHeight: 1056,
          scaledWidth: 816,
          unscaledWidth: 816,
          userZoom: 1,
        },
        'calibration:unscaled-390'
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration('non-monotonic-zoom', 'MOBILE-PAGED-ZOOM-MONOTONIC', () => {
    const base: ZoomLayoutResult = {
      effectiveZoom: 0.46,
      fitZoom: 0.46,
      isZoomed: true,
      scaledHeight: 486,
      scaledWidth: 389,
      unscaledWidth: 845,
      userZoom: 1,
    };
    const violations = checkZoomMonotonicity(
      390,
      816,
      [
        { rawZoom: 1, result: base },
        { rawZoom: 1.5, result: base },
      ],
      'calibration:monotonic'
    );
    if (violations.length > 0) {
      throw new Error(violations.map((v) => v.law).join(','));
    }
  });

  assertCalibration(
    'shrunk-desktop-paged-sheet',
    'DESKTOP-PAGED-IDENTITY',
    () => {
      const violations = checkPagedZoomObservation(
        {
          canvasWidth: 1280,
          contentHeight: 1056,
          isPaged: true,
          isPrint: false,
          pageWidth: 816,
          rawZoom: 1,
        },
        {
          effectiveZoom: 0.8,
          fitZoom: 0.8,
          isZoomed: true,
          scaledHeight: 845,
          scaledWidth: 1024,
          unscaledWidth: 1280,
          userZoom: 1,
        },
        'calibration:desktop-identity'
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'pageless-768px-min-width-overflow',
    'MOBILE-PAGELESS-NO-OVERFLOW',
    () => {
      const violations = checkPagedZoomObservation(
        {
          canvasWidth: 390,
          contentHeight: 800,
          isPaged: false,
          isPrint: false,
          pageWidth: 816,
          rawZoom: 1,
        },
        {
          effectiveZoom: 1,
          fitZoom: 1,
          isZoomed: false,
          scaledHeight: 800,
          scaledWidth: 768,
          unscaledWidth: 768,
          userZoom: 1,
        },
        'calibration:pageless-overflow'
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'legacy-html-export-calc-361',
    'MOBILE-HTML-EXPORT-PADDING',
    () => {
      const violations = checkHtmlExportPaddingFormula('0 calc(50% - 350px)');
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'unfitted-paged-template-387',
    'PAGED-SURFACE-FIT-REQUIRED',
    () => {
      const violations = checkMobileSourceInvariants(
        'private-apps/paper/src/components/templates/template-editor.tsx',
        `
        export function TemplateEditor() {
          const plugin = PaginationPlugin.configure({ slots: { wrapContent: TemplatePaginationContent } });
          return <EditorContainer><Editor /></EditorContainer>;
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'unclamped-callout-alert-365',
    'CALLOUT-COMMAND-NARROW-CLAMP',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/components/ui/alert.tsx',
        `
        export function AlertDescription() {
          return <div data-slot="alert-description" className="col-start-2 grid min-w-0 grid-cols-[minmax(0,1fr)] justify-items-start gap-1" />;
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'stale-ink-dock-clearance-347',
    'INK-DOCK-MOBILE-BOUNDS',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/components/editor/ink-dock.tsx',
        `
        export function InkDock() {
          return <div className="max-sm:pe-16"><div data-ink-dock="" className="pointer-events-auto rounded-2xl" /></div>;
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'wide-streaming-demo-p20-367',
    'DEMO-TOOLBAR-NARROW-FIT',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
        `
        export default function MarkdownStreamingDemo() {
          return <div className="grid grid-cols-2 p-20"><div className="flex items-center" /></div>;
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'oversized-pagination-demo-h840',
    'DOCS-PREVIEW-HEIGHT-FIT',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/examples/pagination-demo.tsx',
        `
        export default function PaginationDemo() {
          return (
            <div className="flex h-[840px] w-full min-w-0 flex-col bg-background" data-slot="pagination-demo">
              <div className="flex flex-wrap items-center" />
            </div>
          );
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'paper-status-bar-raw-zoom-387',
    'PAPER-STATUS-BAR-EFFECTIVE-ZOOM',
    () => {
      const violations = checkMobileSourceInvariants(
        'private-apps/paper/src/components/status-bar/docs-status-bar.tsx',
        `
        export function DocsStatusBar() {
          const zoom = 1;
          return <div>{zoom}</div>;
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'keyboard-toolbar-missing-touch-isolation-407',
    'KEYBOARD-TOOLBAR-TOUCH-ISOLATION',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/components/editor/floating-toolbar.tsx',
        `
        export function KeyboardToolbar() {
          return <Toolbar data-slot="keyboard-toolbar" className="fixed inset-x-0 overflow-x-auto" />;
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'turn-into-fixed-204-shortcuts-507',
    'KEYBOARD-MENU-MOBILE-FIT',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/components/editor/turn-into-toolbar-button.tsx',
        `
        export function TurnIntoToolbarButton() {
          return (
            <DropdownMenuContent className="w-[204px] min-w-0">
              <DropdownMenuShortcut>Ctrl+Alt+1</DropdownMenuShortcut>
            </DropdownMenuContent>
          );
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'row-peek-missing-blur-on-open-508',
    'ROW-PEEK-BLUR-ON-OPEN',
    () => {
      const violations = checkMobileSourceInvariants(
        'private-apps/space/apps/web/src/components/row-peek/row-peek.tsx',
        `
        export function RowPeekProvider() {
          const actions = {
            open: (rowId: string) => {
              navigate({ search: { p: rowId } });
            },
          };
          return actions;
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );
};
