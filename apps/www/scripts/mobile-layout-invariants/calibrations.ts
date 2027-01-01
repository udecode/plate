import { assertCalibration } from '../../../../tooling/scripts/oracle-assertions';
import {
  checkHtmlExportPaddingFormula,
  checkPagedZoomObservation,
  checkZoomMonotonicity,
} from './css-and-zoom-oracles';
import { checkMobileSourceInvariants } from './source-invariants';
import { checkMobileTestContractParity } from './test-contract-parity';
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

  assertCalibration(
    'ink-dock-done-label-overflow-83c23c3537',
    'INK-DOCK-MOBILE-BOUNDS',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/components/editor/ink-dock.tsx',
        `
        function InkToolPill({ activeKind, hasSendHandler }: { activeKind: string; hasSendHandler: boolean }) {
          const tools = [{ kind: 'pen' }, { kind: 'highlighter' }, { kind: 'eraser' }, { kind: 'lasso' }, { kind: 'laser' }] as const;
          return (
            <Toolbar data-ink-dock="" className="max-w-full min-w-0 overflow-x-auto">
              <div ref={expandedRowRef} className="flex w-max gap-0.5 px-1.5">
                <div className="flex gap-0.5 px-0.5">
                  {tools.map((item) => (
                    <ToolbarButton key={item.kind} className={cn('size-8', item.kind === 'laser' && activeKind !== 'laser' && 'max-sm:hidden')} />
                  ))}
                  <ToolbarButton data-slot="ink-ruler-toggle" className="size-8 max-sm:hidden" />
                </div>
                <div className="h-5 w-px" />
                <ToolbarButton className="size-8" />
                <div className="h-5 w-px" />
                {hasSendHandler && <ToolbarButton data-slot="ink-send-button" className="h-8 gap-1 px-2.5"><PlateAiIcon /><span>Send</span></ToolbarButton>}
                <ToolbarButton className="size-8" tooltip="Collapse ink tools" />
                <ToolbarButton className="h-8 gap-1 rounded-full px-2" tooltip="Done">
                  <CheckIcon />
                  <span className="text-xs font-medium">Done</span>
                </ToolbarButton>
              </div>
            </Toolbar>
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
    'ink-dock-ruler-unhidden-deb99dbf84',
    'INK-DOCK-MOBILE-BOUNDS',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/components/editor/ink-dock.tsx',
        `
        function InkToolPill({ activeKind }: { activeKind: string }) {
          const tools = [{ kind: 'pen' }, { kind: 'highlighter' }, { kind: 'eraser' }, { kind: 'lasso' }, { kind: 'laser' }] as const;
          return (
            <Toolbar data-ink-dock="" className="max-w-full min-w-0 overflow-x-auto">
              <div ref={expandedRowRef} className="flex w-max gap-0.5 px-1.5">
                {tools.map((item) => (
                  <ToolbarButton key={item.kind} className={cn('size-8', item.kind === 'laser' && activeKind !== 'laser' && 'max-sm:hidden')} />
                ))}
                <ToolbarButton data-slot="ink-ruler-toggle" className="size-8" />
                <ToolbarButton className="h-8 max-sm:size-8" tooltip="Done"><span className="max-sm:sr-only">Done</span></ToolbarButton>
              </div>
            </Toolbar>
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
    'pagination-toggle-group-click-56815b788d',
    'MOBILE-TEST-CONTRACT-PARITY',
    () => {
      const violations = checkMobileTestContractParity({
        specSource: `
          await demo.getByTestId('pagination-toggle').click();
          await expect(demo.getByTestId('pagination-page-count')).toHaveText('Pageless');
        `,
        uiFiles: [
          {
            path: 'apps/www/src/registry/examples/pagination-demo.tsx',
            source: `
              export function PageLayoutModeToggle({ testId }: { testId?: string }) {
                return <div role="group" data-testid={testId}><Button>Paged</Button><Button>Pageless</Button></div>;
              }
            `,
          },
          {
            path: 'apps/www/src/components/demo-hosts/pagination-host.tsx',
            source: `
              export function ProposalWorkspace() {
                return (
                  <div>
                    {paged && <output data-testid="pagination-page-count">{\`\${layout.pageCount} pages\`}</output>}
                    <PageLayoutModeToggle testId="pagination-toggle" />
                  </div>
                );
              }
            `,
          },
        ],
      });
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'document-tabs-mobile-hidden-button-7831e12a13',
    'MOBILE-TEST-CONTRACT-PARITY',
    () => {
      const violations = checkMobileTestContractParity({
        specSource: `
          const showTabs = page.getByRole('button', { name: 'Show document tabs' }).filter({ visible: true });
        `,
        uiFiles: [
          {
            path: 'apps/www/src/registry/components/editor/document-tabs.tsx',
            source: `
              export function DocumentTabsWorkspace({ sidebarOpen }: { sidebarOpen: boolean }) {
                return (
                  <Button aria-label={sidebarOpen ? 'Hide document tabs' : 'Show document tabs'} className="hidden md:inline-flex" />
                );
              }
            `,
          },
        ],
      });
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );

  assertCalibration(
    'hand-rolled-switch-missing-touch-halo',
    'SWITCH-TOUCH-TARGET-HALO',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/components/editor/database-autofill.tsx',
        `
        export function AutoUpdateSwitch({ autoUpdate }: { autoUpdate: boolean }) {
          return (
            <button
              aria-checked={autoUpdate}
              className="relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full"
              role="switch"
              type="button"
            />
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
    'hand-rolled-switch-missing-relative-anchor',
    'SWITCH-TOUCH-TARGET-HALO',
    () => {
      const violations = checkMobileSourceInvariants(
        'apps/www/src/registry/components/editor/export-toolbar-button.tsx',
        `
        export function ExportSwitch({ checked }: { checked: boolean }) {
          return (
            <button
              aria-checked={checked}
              className="peer inline-flex h-[18px] w-8 items-center rounded-full after:absolute after:-inset-x-3 after:-inset-y-2"
              role="switch"
              type="button"
            />
          );
        }
        `
      );
      if (violations.length > 0) {
        throw new Error(violations.map((v) => v.law).join(','));
      }
    }
  );
};
