import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

import ts from '@typescript/typescript6';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import { EDITOR_EXPORT_PADDING } from '../src/registry/components/editor/editor-static';

type MobileLayoutLawId =
  | 'CALLOUT-COMMAND-NARROW-CLAMP'
  | 'DEMO-TOOLBAR-NARROW-FIT'
  | 'DESKTOP-HTML-EXPORT-CENTERING'
  | 'DESKTOP-PAGED-IDENTITY'
  | 'DOCS-PREVIEW-HEIGHT-FIT'
  | 'EFFECTIVE-ZOOM-DOM-PARSE'
  | 'INK-DOCK-MOBILE-BOUNDS'
  | 'KEYBOARD-MENU-MOBILE-FIT'
  | 'KEYBOARD-TOOLBAR-TOUCH-ISOLATION'
  | 'MOBILE-HTML-EXPORT-PADDING'
  | 'MOBILE-PAGED-FIT-OVERFLOW'
  | 'MOBILE-PAGED-ZOOM-MONOTONIC'
  | 'MOBILE-PAGELESS-NO-OVERFLOW'
  | 'PAGED-SURFACE-FIT-REQUIRED'
  | 'PAPER-STATUS-BAR-EFFECTIVE-ZOOM'
  | 'PRINT-UNSCALED'
  | 'ROW-PEEK-BLUR-ON-OPEN'
  | 'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE';

type MobileLayoutViolation = Readonly<{
  caseId: string;
  detail: string;
  file?: string;
  fix: string;
  law: MobileLayoutLawId;
  line?: number;
}>;

type ZoomLayoutInput = Readonly<{
  canvasWidth: number;
  contentHeight: number;
  isPaged: boolean;
  isPrint: boolean;
  pageWidth: number;
  rawZoom: number;
}>;

type ZoomLayoutResult = Readonly<{
  effectiveZoom: number;
  fitZoom: number;
  isZoomed: boolean;
  scaledHeight: number;
  scaledWidth: number;
  unscaledWidth: number;
  userZoom: number;
}>;

type PaperZoomModule = Readonly<{
  resolveEffectiveDomZoom?: (
    rawDomZoom: string | null | undefined,
    fallbackZoom: number
  ) => number;
  resolvePaperEditorZoomLayout: (input: ZoomLayoutInput) => ZoomLayoutResult;
}>;

const FIT_GUTTER_PX = 16;
const DESKTOP_GUTTER_PX = 64;
const INLINE_PREVIEW_MAX_HEIGHT_PX = 780;
const INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS = new Set([
  'apps/www/src/components/demo-hosts/pagination-host.tsx',
  'apps/www/src/registry/examples/agent-skills-tasks-demo.tsx',
  'apps/www/src/registry/examples/document-tabs-demo.tsx',
  'apps/www/src/registry/examples/docx-demo.tsx',
  'apps/www/src/registry/examples/pagination-demo.tsx',
]);
const FULL_VIEWPORTS = [
  320, 360, 375, 390, 411, 430, 640, 768, 832, 1024, 1280, 1440,
] as const;
const LIGHT_VIEWPORTS = [360, 390, 411, 1280] as const;
const FULL_PAGE_WIDTHS = [794, 816, 1056, 1123] as const;
const LIGHT_PAGE_WIDTHS = [794, 816, 1056] as const;
const FULL_ZOOMS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2] as const;
const LIGHT_ZOOMS = [0.5, 1, 1.5, 2] as const;
const PHONE_WIDTHS = [320, 360, 375, 390, 411] as const;

const PURE_PAGINATION_WRAPPER_FILES = new Set([
  'private-apps/paper/src/components/editor/paper-pagination-content.tsx',
]);

const lineOf = (sourceFile: ts.SourceFile, node: ts.Node): number =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

const splitCssArgs = (input: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
};

const splitTopLevelTerms = (
  input: string
): Array<{ op: '+' | '-'; term: string }> => {
  const result: Array<{ op: '+' | '-'; term: string }> = [];
  let depth = 0;
  let op: '+' | '-' = '+';
  let start = 0;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (
      depth === 0 &&
      (ch === '+' || ch === '-') &&
      i > start &&
      input[i - 1] === ' ' &&
      input[i + 1] === ' '
    ) {
      result.push({ op, term: input.slice(start, i).trim() });
      op = ch;
      start = i + 1;
    }
  }
  result.push({ op, term: input.slice(start).trim() });
  return result;
};

const evaluateCssLength = (
  rawExpr: string,
  containerWidthPx: number
): number => {
  const expr = rawExpr.trim();
  if (expr === '0') return 0;

  const pxMatch = /^(-?\d+(?:\.\d+)?)px$/u.exec(expr);
  if (pxMatch) return Number(pxMatch[1]);

  const pctMatch = /^(-?\d+(?:\.\d+)?)%$/u.exec(expr);
  if (pctMatch) return (Number(pctMatch[1]) / 100) * containerWidthPx;

  const fnMatch = /^([a-z]+)\((.*)\)$/u.exec(expr);
  if (fnMatch) {
    const fn = fnMatch[1];
    const body = fnMatch[2];
    if (fn === 'calc') {
      return evaluateCssLength(body, containerWidthPx);
    }
    if (fn === 'max') {
      return Math.max(
        ...splitCssArgs(body).map((arg) =>
          evaluateCssLength(arg, containerWidthPx)
        )
      );
    }
    if (fn === 'min') {
      return Math.min(
        ...splitCssArgs(body).map((arg) =>
          evaluateCssLength(arg, containerWidthPx)
        )
      );
    }
    if (fn === 'clamp') {
      const [lo, pref, hi] = splitCssArgs(body).map((arg) =>
        evaluateCssLength(arg, containerWidthPx)
      );
      return Math.min(hi, Math.max(lo, pref));
    }
  }

  const terms = splitTopLevelTerms(expr);
  if (terms.length > 1) {
    return terms.reduce((sum, item) => {
      const val = evaluateCssLength(item.term, containerWidthPx);
      return item.op === '+' ? sum + val : sum - val;
    }, 0);
  }

  throw new Error(`Unsupported CSS length expression: ${expr}`);
};

const extractHorizontalExportPaddingExpr = (
  paddingShorthand: string
): string => {
  const trimmed = paddingShorthand.trim();
  const match = /^0\s+(.+)$/u.exec(trimmed);
  if (!match) {
    throw new Error(
      `Expected two-token vertical/horizontal padding shorthand starting with "0 ", got "${paddingShorthand}".`
    );
  }
  return match[1].trim();
};

const checkHtmlExportPaddingFormula = (
  paddingShorthand: string,
  file = 'apps/www/src/registry/components/editor/editor-static.tsx'
): MobileLayoutViolation[] => {
  const violations: MobileLayoutViolation[] = [];
  const horizontalExpr = extractHorizontalExportPaddingExpr(paddingShorthand);

  for (const width of PHONE_WIDTHS) {
    const resolved = Math.max(0, evaluateCssLength(horizontalExpr, width));
    if (resolved < 24 || resolved > width * 0.25) {
      violations.push({
        caseId: `html-export-padding:${width}px`,
        detail: `Horizontal padding "${horizontalExpr}" resolved to ${resolved.toFixed(2)}px at ${width}px (expected 24px..${(width * 0.25).toFixed(1)}px).`,
        file,
        fix: 'Keep EDITOR_EXPORT_PADDING clamped to at least 24px at phone widths using max(clamp(24px, 12.5%, 64px), calc(50% - 350px)).',
        law: 'MOBILE-HTML-EXPORT-PADDING',
      });
    }
  }

  const desktopResolved = Math.max(0, evaluateCssLength(horizontalExpr, 1280));
  if (Math.abs(desktopResolved - 290) > 1) {
    violations.push({
      caseId: 'html-export-padding:1280px',
      detail: `Horizontal padding "${horizontalExpr}" resolved to ${desktopResolved.toFixed(2)}px at 1280px (expected ~290px to center a 700px column).`,
      file,
      fix: 'Preserve calc(50% - 350px) centering at desktop viewports in EDITOR_EXPORT_PADDING.',
      law: 'DESKTOP-HTML-EXPORT-CENTERING',
    });
  }

  return violations;
};

const checkPagedZoomObservation = (
  input: ZoomLayoutInput,
  result: ZoomLayoutResult,
  caseId: string,
  file?: string
): MobileLayoutViolation[] => {
  const violations: MobileLayoutViolation[] = [];

  if (input.isPrint) {
    if (result.effectiveZoom !== 1 || result.isZoomed) {
      violations.push({
        caseId,
        detail: `Print mode scaled to effectiveZoom=${result.effectiveZoom}, isZoomed=${String(result.isZoomed)}.`,
        file,
        fix: 'Keep print layout unscaled (effectiveZoom=1, isZoomed=false).',
        law: 'PRINT-UNSCALED',
      });
    }
    return violations;
  }

  if (!input.isPaged) {
    if (
      input.rawZoom === 1 &&
      (result.fitZoom !== 1 ||
        result.effectiveZoom !== 1 ||
        result.unscaledWidth > input.canvasWidth)
    ) {
      violations.push({
        caseId,
        detail: `Pageless at ${input.canvasWidth}px returned fitZoom=${result.fitZoom}, effectiveZoom=${result.effectiveZoom}, unscaledWidth=${result.unscaledWidth}.`,
        file,
        fix: 'Keep Pageless unscaled and clamp its minimum content width to canvasWidth on phone viewports.',
        law: 'MOBILE-PAGELESS-NO-OVERFLOW',
      });
    }
    return violations;
  }

  if (
    input.rawZoom <= 1 &&
    input.canvasWidth < input.pageWidth + FIT_GUTTER_PX
  ) {
    const renderedWidth = result.unscaledWidth * result.effectiveZoom;
    if (
      !result.isZoomed ||
      !(result.effectiveZoom > 0 && result.effectiveZoom < 1) ||
      result.unscaledWidth < input.pageWidth ||
      renderedWidth > input.canvasWidth + 0.5 ||
      result.scaledWidth > input.canvasWidth
    ) {
      violations.push({
        caseId,
        detail: `Narrow Paged layout (${input.pageWidth}px sheet in ${input.canvasWidth}px viewport, zoom=${input.rawZoom}) overflowed or failed to fit: effectiveZoom=${result.effectiveZoom}, unscaledWidth=${result.unscaledWidth}, renderedWidth=${renderedWidth.toFixed(2)}, scaledWidth=${result.scaledWidth}.`,
        file,
        fix: 'Fit Paged sheets inside narrow viewports so unscaledWidth >= pageWidth and scaledWidth <= canvasWidth.',
        law: 'MOBILE-PAGED-FIT-OVERFLOW',
      });
    }
  }

  if (
    input.rawZoom === 1 &&
    input.canvasWidth >= input.pageWidth + DESKTOP_GUTTER_PX &&
    (result.fitZoom !== 1 || result.effectiveZoom !== 1 || result.isZoomed)
  ) {
    violations.push({
      caseId,
      detail: `Desktop Paged layout (${input.pageWidth}px sheet in ${input.canvasWidth}px viewport) altered 100% scale: fitZoom=${result.fitZoom}, effectiveZoom=${result.effectiveZoom}.`,
      file,
      fix: 'Keep desktop Paged viewports at 100% unscaled zoom when canvasWidth fits the sheet.',
      law: 'DESKTOP-PAGED-IDENTITY',
    });
  }

  return violations;
};

const checkZoomMonotonicity = (
  canvasWidth: number,
  pageWidth: number,
  levels: ReadonlyArray<{ rawZoom: number; result: ZoomLayoutResult }>,
  caseId: string,
  file?: string
): MobileLayoutViolation[] => {
  const violations: MobileLayoutViolation[] = [];

  for (let i = 1; i < levels.length; i += 1) {
    const prev = levels[i - 1];
    const curr = levels[i];
    if (
      curr.rawZoom > prev.rawZoom &&
      prev.result.effectiveZoom < 2 - 1e-4 &&
      curr.result.effectiveZoom <= prev.result.effectiveZoom
    ) {
      violations.push({
        caseId,
        detail: `Manual zoom was not strictly monotonic at ${canvasWidth}px (${pageWidth}px sheet): ${prev.rawZoom} -> ${prev.result.effectiveZoom}, ${curr.rawZoom} -> ${curr.result.effectiveZoom}.`,
        file,
        fix: 'Scale manual zoom monotonically relative to fitZoom on narrow viewports.',
        law: 'MOBILE-PAGED-ZOOM-MONOTONIC',
      });
      break;
    }
  }

  return violations;
};

const checkEffectiveDomZoomOracle = (
  fn: (rawDomZoom: string | null | undefined, fallbackZoom: number) => number,
  file: string
): MobileLayoutViolation[] => {
  const violations: MobileLayoutViolation[] = [];
  const samples = [
    { expected: 0.4583, fallback: 1, label: 'fitted-390px', raw: '0.4583' },
    { expected: 0.3542, fallback: 1, label: 'fitted-landscape', raw: '0.3542' },
    { expected: 1.5, fallback: 1, label: 'manual-150', raw: '1.5' },
    { expected: 0.75, fallback: 0.75, label: 'min-threshold-raw', raw: '0.05' },
    { expected: 1, fallback: 0.05, label: 'min-threshold-fallback', raw: null },
    { expected: 1, fallback: 1, label: 'missing-attr', raw: null },
    { expected: 0.75, fallback: 0.75, label: 'invalid-attr', raw: 'NaN' },
    { expected: 1, fallback: 1, label: 'negative-attr', raw: '-0.5' },
    { expected: 1, fallback: -2, label: 'invalid-fallback', raw: undefined },
  ] as const;

  for (const sample of samples) {
    const actual = fn(sample.raw, sample.fallback);
    if (Math.abs(actual - sample.expected) > 1e-4) {
      violations.push({
        caseId: `effective-dom-zoom:${sample.label}`,
        detail: `resolveEffectiveDomZoom(${JSON.stringify(sample.raw)}, ${sample.fallback}) returned ${actual} (expected ${sample.expected}).`,
        file,
        fix: 'Parse finite positive data-editor-zoom first and fall back to a finite positive fallbackZoom or 1.',
        law: 'EFFECTIVE-ZOOM-DOM-PARSE',
      });
    }
  }

  return violations;
};

type UiSdkRect = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

type UiSdkPlacementResult = Readonly<{
  side: string;
  x: number;
  y: number;
}>;

type UiSdkPositionModule = Readonly<{
  computePlacement: (
    anchor: UiSdkRect,
    size: Readonly<{ height: number; width: number }>,
    visible: UiSdkRect,
    placement: Readonly<{
      align: string;
      alignOffset: number;
      collisionPadding: number;
      flip?: boolean;
      inside: boolean;
      rtl: boolean;
      side: string;
      sideOffset: number;
    }>
  ) => UiSdkPlacementResult;
}>;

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

const collectStringTokens = (sourceFile: ts.SourceFile): string[] => {
  const strings: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      strings.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return strings;
};

const getJsxAttrString = (
  attrs: ts.JsxAttributes,
  attrName: string
): string | null => {
  for (const prop of attrs.properties) {
    if (!ts.isJsxAttribute(prop) || prop.name.getText() !== attrName) continue;
    if (!prop.initializer) return '';
    if (ts.isStringLiteral(prop.initializer)) return prop.initializer.text;
    if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
      const chunks: string[] = [];
      const collect = (node: ts.Node) => {
        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)
        ) {
          chunks.push(node.text);
        }
        ts.forEachChild(node, collect);
      };
      collect(prop.initializer.expression);
      return chunks.join(' ');
    }
  }
  return null;
};

const hasJsxAttr = (attrs: ts.JsxAttributes, attrName: string): boolean =>
  attrs.properties.some(
    (prop) => ts.isJsxAttribute(prop) && prop.name.getText() === attrName
  );

const hasClassToken = (text: string, token: string): boolean =>
  text.split(/\s+/u).includes(token);

const checkMobileSourceInvariants = (
  filePath: string,
  sourceText: string
): MobileLayoutViolation[] => {
  const normalized = filePath.replaceAll('\\', '/');
  const sourceFile = ts.createSourceFile(
    normalized,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const violations: MobileLayoutViolation[] = [];
  const stringTokens = collectStringTokens(sourceFile);
  const joinedStrings = stringTokens.join(' ');

  let mountsPagedSurface = false;
  let firstPagedNode: ts.Node | null = null;
  let hasFitWiring = false;

  let alertDescClass = '';
  let alertDescNode: ts.Node | null = null;
  let inkDockClass = '';
  let inkDockNode: ts.Node | null = null;
  let hasWrapOrScrollToolbar = false;
  let hasForbiddenP20 = false;
  let forbiddenP20Node: ts.Node | null = null;
  const oversizedPreviewHeights: Array<{
    node: ts.Node;
    px: number;
    token: string;
  }> = [];
  let callsResolveEffectiveDomZoom = false;
  let keyboardToolbarClass = '';
  let keyboardToolbarNode: ts.Node | null = null;
  let mobileToolbarScrollerClass = '';
  let mobileToolbarScrollerNode: ts.Node | null = null;
  let turnIntoContentClass = '';
  let turnIntoContentNode: ts.Node | null = null;
  let hasTurnIntoKeyboardHook = false;
  let hasTurnIntoShortcutGuard = false;
  let textColorHasKeyboardSide = false;
  let textColorContentNode: ts.Node | null = null;
  let textColorHasMaxHeight = false;
  let moreMenuHasKeyboardShortcutGuard = false;
  let rowPeekBlursActiveEditable = false;
  let rowPeekClearsSelection = false;
  let inRowPeekOpen = false;

  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sourceFile);
      const className = getJsxAttrString(node.attributes, 'className') ?? '';

      if (tag === 'PaginationContent' || tag === 'PaginationSurface') {
        mountsPagedSurface = true;
        if (!firstPagedNode) firstPagedNode = node;
        const fitAttr = node.attributes.properties.find(
          (attr): attr is ts.JsxAttribute =>
            ts.isJsxAttribute(attr) &&
            attr.name.getText(sourceFile) === 'fitToContainer'
        );
        if (fitAttr) {
          const initText = fitAttr.initializer?.getText(sourceFile)?.trim();
          if (initText !== '{false}') {
            hasFitWiring = true;
          }
        }
      }

      if (
        tag === 'PaperPagedCanvas' ||
        hasJsxAttr(node.attributes, 'data-page-zoom') ||
        hasJsxAttr(node.attributes, 'data-editor-zoom')
      ) {
        hasFitWiring = true;
      }

      if (
        getJsxAttrString(node.attributes, 'data-slot') === 'alert-description'
      ) {
        alertDescClass = className;
        alertDescNode = node;
      }

      if (hasJsxAttr(node.attributes, 'data-ink-dock')) {
        inkDockClass = className;
        inkDockNode = node;
      }

      if (
        getJsxAttrString(node.attributes, 'data-slot') === 'keyboard-toolbar'
      ) {
        keyboardToolbarClass = className;
        keyboardToolbarNode = node;
      }

      if (
        normalized.endsWith('/floating-toolbar-buttons.tsx') &&
        tag === 'div' &&
        node.attributes.properties.some(
          (attr) =>
            ts.isJsxAttribute(attr) &&
            attr.name.getText(sourceFile) === 'ref' &&
            attr.initializer?.getText(sourceFile).includes('setScrollElement')
        )
      ) {
        mobileToolbarScrollerClass = className;
        mobileToolbarScrollerNode = node;
      }

      if (
        normalized.endsWith('/turn-into-toolbar-button.tsx') &&
        tag === 'DropdownMenuContent'
      ) {
        turnIntoContentClass = className;
        turnIntoContentNode = node;
      }

      if (
        normalized.endsWith('/font-color-toolbar-button.tsx') &&
        tag === 'DropdownMenuContent' &&
        getJsxAttrString(node.attributes, 'data-slot') === 'text-color-menu'
      ) {
        textColorContentNode = node;
        if (hasJsxAttr(node.attributes, 'side')) {
          textColorHasKeyboardSide = true;
        }
        if (className.includes('--keyboard-toolbar-menu-max-height')) {
          textColorHasMaxHeight = true;
        }
      }

      if (
        hasClassToken(className, 'flex-wrap') ||
        hasClassToken(className, 'overflow-x-auto')
      ) {
        hasWrapOrScrollToolbar = true;
      }

      if (hasClassToken(className, 'p-20')) {
        hasForbiddenP20 = true;
        if (!forbiddenP20Node) forbiddenP20Node = node;
      }

      if (
        INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS.has(normalized) ||
        normalized.startsWith('apps/www/src/registry/examples/')
      ) {
        for (const match of className.matchAll(
          /\b(?:min-)?h-\[(?:min\([^)]*,)?(\d+)px\]/gu
        )) {
          const px = Number(match[1]);
          if (px > INLINE_PREVIEW_MAX_HEIGHT_PX) {
            oversizedPreviewHeights.push({ node, px, token: match[0] });
          }
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const exprText = node.expression.getText(sourceFile);
      if (
        exprText === 'PaginationPlugin.configure' &&
        node.getText(sourceFile).includes('wrapContent')
      ) {
        const callText = node.getText(sourceFile);
        const delegatesToVerifiedFitWrapper =
          /wrapContent:\s*(?:PageChromeContent|DocumentTabPaginationContent)\b/u.test(
            callText
          );
        if (!delegatesToVerifiedFitWrapper) {
          mountsPagedSurface = true;
          if (!firstPagedNode) firstPagedNode = node;
        }
      }
      if (
        exprText === 'resolvePagedFitLayout' ||
        exprText === 'resolveZoomStyles' ||
        exprText === 'resolvePaperEditorZoomLayout'
      ) {
        hasFitWiring = true;
      }
      if (exprText === 'resolveEffectiveDomZoom' || exprText === 'usePageBox') {
        callsResolveEffectiveDomZoom = true;
      }
      if (
        normalized.endsWith('/turn-into-toolbar-button.tsx') &&
        (exprText === 'useIsKeyboardToolbar' || exprText === 'useCoarsePointer')
      ) {
        hasTurnIntoKeyboardHook = true;
      }
      if (
        normalized.endsWith('/row-peek.tsx') &&
        inRowPeekOpen &&
        exprText.endsWith('.blur')
      ) {
        rowPeekBlursActiveEditable = true;
      }
      if (
        normalized.endsWith('/row-peek.tsx') &&
        inRowPeekOpen &&
        exprText.endsWith('.removeAllRanges')
      ) {
        rowPeekClearsSelection = true;
      }
    }

    if (
      normalized.endsWith('/turn-into-toolbar-button.tsx') &&
      ts.isJsxOpeningElement(node) &&
      node.tagName.getText(sourceFile) === 'DropdownMenuShortcut'
    ) {
      let cur: ts.Node | undefined = node.parent;
      while (cur) {
        const text = cur.getText(sourceFile);
        if (
          text.includes('!isKeyboardToolbar') ||
          text.includes('!touch') ||
          text.includes('showShortcuts')
        ) {
          hasTurnIntoShortcutGuard = true;
          break;
        }
        cur = cur.parent;
      }
    }

    if (
      normalized.endsWith('/floating-toolbar-buttons.tsx') &&
      ts.isFunctionDeclaration(node) &&
      node.name?.text === 'FloatingMoreToolbarButton'
    ) {
      const fnText = node.getText(sourceFile);
      if (
        fnText.includes('useIsKeyboardToolbar') &&
        (fnText.includes('!isKeyboardToolbar') ||
          fnText.includes('showShortcuts'))
      ) {
        moreMenuHasKeyboardShortcutGuard = true;
      }
    }

    if (
      normalized.endsWith('/row-peek.tsx') &&
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'open'
    ) {
      const prev = inRowPeekOpen;
      inRowPeekOpen = true;
      ts.forEachChild(node, visit);
      inRowPeekOpen = prev;
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  if (
    mountsPagedSurface &&
    !PURE_PAGINATION_WRAPPER_FILES.has(normalized) &&
    normalized !==
      'private-apps/paper/src/components/editor/plate-provider.tsx' &&
    !hasFitWiring &&
    firstPagedNode
  ) {
    const isDemoOrRegistry =
      normalized.startsWith('apps/www/src/registry/') ||
      normalized.startsWith('private-apps/paper/src/');
    if (isDemoOrRegistry) {
      violations.push({
        caseId: `paged-surface-fit:${normalized}`,
        detail: `Paged surface mounts PaginationPlugin/PaginationContent without narrow-viewport fit-to-width scaling.`,
        file: normalized,
        fix: 'Wrap the Paged editor surface with fit-to-width scaling (PaperPagedCanvas / resolvePagedFitLayout / resolveZoomStyles) exposing data-page-zoom or data-editor-zoom.',
        law: 'PAGED-SURFACE-FIT-REQUIRED',
        line: lineOf(sourceFile, firstPagedNode),
      });
    }
  }

  if (normalized === 'apps/www/src/components/ui/alert.tsx') {
    const required = [
      'min-w-0',
      'grid-cols-[minmax(0,1fr)]',
      '*:max-w-full',
      '[&>div]:justify-self-stretch',
    ];
    const missing = required.filter(
      (token) => !hasClassToken(alertDescClass, token)
    );
    if (!alertDescNode || missing.length > 0) {
      violations.push({
        caseId: 'callout-command-clamp:alert-description',
        detail: `AlertDescription is missing narrow-viewport grid clamp classes: ${missing.join(', ') || 'missing alert-description slot'}.`,
        file: normalized,
        fix: 'Keep min-w-0 grid-cols-[minmax(0,1fr)] *:max-w-full [&>div]:justify-self-stretch on AlertDescription so rehype-pretty-code command blocks stay clamped at 390px.',
        law: 'CALLOUT-COMMAND-NARROW-CLAMP',
        line: alertDescNode ? lineOf(sourceFile, alertDescNode) : 1,
      });
    }
  }

  if (normalized === 'apps/www/src/components/code-block-command.tsx') {
    const hasRightClearance =
      hasClassToken(joinedStrings, 'pr-10') ||
      hasClassToken(joinedStrings, 'pe-10');
    const hasScroll =
      hasClassToken(joinedStrings, 'min-w-0') &&
      hasClassToken(joinedStrings, 'overflow-x-auto');
    if (!hasRightClearance || !hasScroll) {
      violations.push({
        caseId: 'callout-command-clamp:code-block-command',
        detail: `CodeBlockCommand is missing mobile clearance or internal horizontal scroll (rightClearance=${String(hasRightClearance)}, scroll=${String(hasScroll)}).`,
        file: normalized,
        fix: 'Keep pr-10/pe-10 copy-button clearance and min-w-0 overflow-x-auto on CodeBlockCommand tabs and code scroller.',
        law: 'CALLOUT-COMMAND-NARROW-CLAMP',
        line: 1,
      });
    }
  }

  if (normalized === 'apps/www/src/registry/components/editor/ink-dock.tsx') {
    const required = ['max-w-full', 'min-w-0', 'overflow-x-auto'];
    const missing = required.filter(
      (token) => !hasClassToken(inkDockClass, token)
    );
    const hasStaleClearance = hasClassToken(joinedStrings, 'max-sm:pe-16');
    if (!inkDockNode || missing.length > 0 || hasStaleClearance) {
      violations.push({
        caseId: 'ink-dock-mobile-bounds:ink-dock',
        detail: `InkDock violated 390px bounds (missing=[${missing.join(', ')}], staleMaxSmPe16=${String(hasStaleClearance)}).`,
        file: normalized,
        fix: 'Keep max-w-full min-w-0 overflow-x-auto on [data-ink-dock] and omit max-sm:pe-16 clearance.',
        law: 'INK-DOCK-MOBILE-BOUNDS',
        line: inkDockNode ? lineOf(sourceFile, inkDockNode) : 1,
      });
    }
  }

  if (
    (normalized ===
      'apps/www/src/registry/examples/markdown-streaming-demo.tsx' ||
      normalized === 'apps/www/src/registry/examples/pagination-demo.tsx' ||
      normalized ===
        'apps/www/src/components/demo-hosts/pagination-host.tsx') &&
    (!hasWrapOrScrollToolbar || hasForbiddenP20)
  ) {
    violations.push({
      caseId: `demo-toolbar-narrow-fit:${path.basename(normalized)}`,
      detail: `Demo workspace lacks wrapping/scrollable toolbar or uses wide fixed p-20 padding (wrapOrScroll=${String(hasWrapOrScrollToolbar)}, hasP20=${String(hasForbiddenP20)}).`,
      file: normalized,
      fix: 'Keep demo toolbars wrapping (flex-wrap) or internally scrollable (overflow-x-auto) and avoid fixed p-20 outer padding.',
      law: 'DEMO-TOOLBAR-NARROW-FIT',
      line: forbiddenP20Node ? lineOf(sourceFile, forbiddenP20Node) : 1,
    });
  }

  const oversizedPreviewHeight = oversizedPreviewHeights[0];

  if (
    oversizedPreviewHeight &&
    (INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS.has(normalized) || mountsPagedSurface)
  ) {
    violations.push({
      caseId: `docs-preview-height-fit:${path.basename(normalized)}`,
      detail: `Demo declares ${oversizedPreviewHeight.token} (${oversizedPreviewHeight.px}px), exceeding InlineBlockViewerView's ${INLINE_PREVIEW_MAX_HEIGHT_PX}px cap and creating a nested scrollbar that scrolls its toolbar out of view.`,
      file: normalized,
      fix: `Keep workspace demo root height <= h-[${INLINE_PREVIEW_MAX_HEIGHT_PX}px] (with max-h-full for shorter explicit ComponentPreview heights) so the demo toolbar stays pinned.`,
      law: 'DOCS-PREVIEW-HEIGHT-FIT',
      line: lineOf(sourceFile, oversizedPreviewHeight.node),
    });
  }

  if (
    normalized ===
      'private-apps/paper/src/components/status-bar/docs-status-bar.tsx' &&
    !callsResolveEffectiveDomZoom
  ) {
    violations.push({
      caseId: 'paper-status-bar-effective-zoom:docs-status-bar',
      detail:
        'DocsStatusBar computes page offsets from raw app zoom instead of reading fitted DOM page geometry via usePageBox or resolveEffectiveDomZoom.',
      file: normalized,
      fix: 'Read visible page geometry via usePageBox or resolve effective zoom from [data-editor-zoom] with resolveEffectiveDomZoom so 390px fitted Paged sheets report accurate page numbers.',
      law: 'PAPER-STATUS-BAR-EFFECTIVE-ZOOM',
      line: 1,
    });
  }

  if (normalized.endsWith('/floating-toolbar.tsx')) {
    const hasTouchPanX = hasClassToken(keyboardToolbarClass, 'touch-pan-x');
    const hasOverscrollIsolation =
      hasClassToken(keyboardToolbarClass, 'overscroll-none') ||
      hasClassToken(keyboardToolbarClass, 'overscroll-contain');
    if (!keyboardToolbarNode || !hasTouchPanX || !hasOverscrollIsolation) {
      violations.push({
        caseId: `keyboard-toolbar-touch-isolation:${normalized}`,
        detail: `KeyboardToolbar lacks horizontal touch/overscroll isolation (touch-pan-x=${String(hasTouchPanX)}, overscroll=${String(hasOverscrollIsolation)}).`,
        file: normalized,
        fix: 'Add `touch-pan-x overscroll-none` to <Toolbar data-slot="keyboard-toolbar"> so horizontal swipes cannot scroll-chain vertically into the page (plate-private#407).',
        law: 'KEYBOARD-TOOLBAR-TOUCH-ISOLATION',
        line: keyboardToolbarNode ? lineOf(sourceFile, keyboardToolbarNode) : 1,
      });
    }
  }

  if (normalized.endsWith('/floating-toolbar-buttons.tsx')) {
    const hasTouchPanX = hasClassToken(
      mobileToolbarScrollerClass,
      'touch-pan-x'
    );
    const hasOverscrollIsolation =
      hasClassToken(mobileToolbarScrollerClass, 'overscroll-none') ||
      hasClassToken(mobileToolbarScrollerClass, 'overscroll-contain') ||
      hasClassToken(mobileToolbarScrollerClass, 'overscroll-x-contain');
    if (
      !mobileToolbarScrollerNode ||
      !hasTouchPanX ||
      !hasOverscrollIsolation
    ) {
      violations.push({
        caseId: `keyboard-toolbar-touch-isolation:${normalized}`,
        detail: `MobileKeyboardToolbarButtons horizontal scroller lacks touch/overscroll isolation (touch-pan-x=${String(hasTouchPanX)}, overscroll=${String(hasOverscrollIsolation)}).`,
        file: normalized,
        fix: 'Add `touch-pan-x overscroll-none` to the horizontal scroll container in MobileKeyboardToolbarButtons (plate-private#407).',
        law: 'KEYBOARD-TOOLBAR-TOUCH-ISOLATION',
        line: mobileToolbarScrollerNode
          ? lineOf(sourceFile, mobileToolbarScrollerNode)
          : 1,
      });
    }
    if (!moreMenuHasKeyboardShortcutGuard) {
      violations.push({
        caseId: `keyboard-menu-mobile-fit:more-menu:${normalized}`,
        detail:
          'FloatingMoreToolbarButton renders desktop shortcut labels unconditionally inside KeyboardToolbar.',
        file: normalized,
        fix: 'Read useIsKeyboardToolbar() in FloatingMoreToolbarButton and hide desktop DropdownMenuShortcut labels on touch keyboard toolbars (plate-private#507).',
        law: 'KEYBOARD-MENU-MOBILE-FIT',
        line: 1,
      });
    }
  }

  if (normalized.endsWith('/turn-into-toolbar-button.tsx')) {
    const hasNarrowFixedWidth = hasClassToken(
      turnIntoContentClass,
      'w-[204px]'
    );
    const hasNowrap =
      joinedStrings.includes('whitespace-nowrap') ||
      turnIntoContentClass.includes('whitespace-nowrap');
    if (
      !turnIntoContentNode ||
      hasNarrowFixedWidth ||
      !hasNowrap ||
      !hasTurnIntoKeyboardHook ||
      !hasTurnIntoShortcutGuard
    ) {
      violations.push({
        caseId: `keyboard-menu-mobile-fit:turn-into:${normalized}`,
        detail: `TurnIntoToolbarButton violates single-line/mobile shortcut fit (fixed204=${String(hasNarrowFixedWidth)}, nowrap=${String(hasNowrap)}, hook=${String(hasTurnIntoKeyboardHook)}, shortcutGuard=${String(hasTurnIntoShortcutGuard)}).`,
        file: normalized,
        fix: 'Replace fixed w-[204px] with min-w-[204px] w-max max-w-[calc(100vw-16px)], add whitespace-nowrap to items/shortcuts, and hide desktop DropdownMenuShortcut when useIsKeyboardToolbar() is true (plate-private#507).',
        law: 'KEYBOARD-MENU-MOBILE-FIT',
        line: turnIntoContentNode ? lineOf(sourceFile, turnIntoContentNode) : 1,
      });
    }
  }

  if (
    normalized.endsWith('/font-color-toolbar-button.tsx') &&
    (!textColorContentNode ||
      !textColorHasKeyboardSide ||
      !textColorHasMaxHeight)
  ) {
    violations.push({
      caseId: `keyboard-menu-mobile-fit:text-color:${normalized}`,
      detail: `TextColorToolbarButton lacks keyboard-toolbar upward side/max-height clamping (side=${String(textColorHasKeyboardSide)}, maxHeight=${String(textColorHasMaxHeight)}).`,
      file: normalized,
      fix: 'Resolve side="top" when useIsKeyboardToolbar() is true and clamp max-height to --keyboard-toolbar-menu-max-height with overflow-y-auto (plate-private#518).',
      law: 'KEYBOARD-MENU-MOBILE-FIT',
      line: textColorContentNode ? lineOf(sourceFile, textColorContentNode) : 1,
    });
  }

  if (
    normalized.endsWith('/bases/ui-sdk/dropdown-menu.tsx') ||
    normalized.endsWith('/components/editor/dropdown-menu.tsx')
  ) {
    const hasNoFlipAttr =
      joinedStrings.includes('data-no-flip') ||
      sourceFile.getText().includes('data-no-flip');
    const hasKeyboardSide =
      sourceFile.getText().includes('useIsKeyboardToolbar') &&
      sourceFile.getText().includes('useKeyboardToolbarMenuSide');
    if (!hasNoFlipAttr || !hasKeyboardSide) {
      violations.push({
        caseId: `keyboard-menu-mobile-fit:dropdown-no-flip:${normalized}`,
        detail: `Editor DropdownMenuContent lacks KeyboardToolbar upward anti-flip lock (hasNoFlipAttr=${String(hasNoFlipAttr)}, hasKeyboardSide=${String(hasKeyboardSide)}).`,
        file: normalized,
        fix: 'Lock side="top" menus inside KeyboardToolbar with data-no-flip in editor DropdownMenuContent so menus never flip behind the soft keyboard (plate-private#661).',
        law: 'KEYBOARD-MENU-MOBILE-FIT',
        line: 1,
      });
    }
  }

  if (
    normalized.endsWith('/row-peek.tsx') &&
    (!rowPeekBlursActiveEditable || !rowPeekClearsSelection)
  ) {
    violations.push({
      caseId: `row-peek-blur-on-open:${normalized}`,
      detail: `RowPeekProvider.open() does not synchronously blur active editable focus and clear stale selection (blur=${String(rowPeekBlursActiveEditable)}, clearSelection=${String(rowPeekClearsSelection)}).`,
      file: normalized,
      fix: 'Before navigating to ?p=rowId in RowPeekProvider.open(), blur document.activeElement if editable/focused and call window.getSelection()?.removeAllRanges() so mobile row drawers open in a non-editing reading state (plate-private#508).',
      law: 'ROW-PEEK-BLUR-ON-OPEN',
      line: 1,
    });
  }

  return violations;
};

const walkTsxFiles = (rootDir: string, relDir: string, out: string[]): void => {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) return;

  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walkTsxFiles(rootDir, rel, out);
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.tsx') &&
      !entry.name.endsWith('.spec.tsx') &&
      !entry.name.endsWith('.test.tsx')
    ) {
      out.push(rel);
    }
  }
};

const collectGuardedMobileFiles = (rootDir: string): string[] => {
  const files = new Set<string>([
    'apps/www/src/components/ui/alert.tsx',
    'apps/www/src/components/code-block-command.tsx',
    'apps/www/src/components/demo-hosts/pagination-host.tsx',
    'apps/www/src/registry/bases/ui-sdk/dropdown-menu.tsx',
    'apps/www/src/registry/components/editor/editor-static.tsx',
    'apps/www/src/registry/components/editor/floating-toolbar.tsx',
    'apps/www/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/ink-dock.tsx',
    'apps/www/src/registry/components/editor/page-chrome.tsx',
    'apps/www/src/registry/components/editor/turn-into-toolbar-button.tsx',
    'apps/www/src/registry/examples/agent-skills-tasks-demo.tsx',
    'apps/www/src/registry/examples/document-tabs-demo.tsx',
    'apps/www/src/registry/examples/docx-demo.tsx',
    'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
    'apps/www/src/registry/examples/pagination-demo.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/dropdown-menu.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/floating-toolbar.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/font-color-toolbar-button.tsx',
    'private-apps/space/apps/web/src/registry/components/editor/turn-into-toolbar-button.tsx',
    'private-apps/space/apps/web/src/components/row-peek/row-peek.tsx',
    'private-apps/paper/src/registry/components/editor/dropdown-menu.tsx',
    'private-apps/paper/src/registry/components/editor/floating-toolbar.tsx',
    'private-apps/paper/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'private-apps/paper/src/registry/components/editor/font-color-toolbar-button.tsx',
    'private-apps/paper/src/registry/components/editor/turn-into-toolbar-button.tsx',
    'private-apps/agent/src/registry/components/editor/dropdown-menu.tsx',
    'private-apps/agent/src/registry/components/editor/floating-toolbar.tsx',
    'private-apps/agent/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'private-apps/agent/src/registry/components/editor/font-color-toolbar-button.tsx',
    'private-apps/agent/src/registry/components/editor/turn-into-toolbar-button.tsx',
  ]);

  const scanned: string[] = [];
  walkTsxFiles(rootDir, 'apps/www/src/registry', scanned);
  walkTsxFiles(rootDir, 'private-apps/paper/src', scanned);

  for (const rel of scanned) {
    if (files.has(rel)) continue;
    const text = fs.readFileSync(path.join(rootDir, rel), 'utf-8');
    if (
      text.includes('PaginationContent') ||
      text.includes('PaginationSurface') ||
      text.includes('PaginationPlugin.configure')
    ) {
      files.add(rel);
    }
  }

  const paperStatusBar =
    'private-apps/paper/src/components/status-bar/docs-status-bar.tsx';
  if (fs.existsSync(path.join(rootDir, paperStatusBar))) {
    files.add(paperStatusBar);
  }

  return [...files]
    .filter((rel) => fs.existsSync(path.join(rootDir, rel)))
    .toSorted((a, b) => a.localeCompare(b));
};

const runCalibrations = () => {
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
  let reachedNarrow390 = false;
  let reachedLandscape1056 = false;
  let reachedDesktop1280 = false;
  let reachedPagelessMobile = false;
  let reachedPagedSurfaces = 0;
  let reachedPreviewHeightGuards = 0;
  let reachedUiSdkVisualViewport = false;
  let reachedKeyboardToolbarFiles = 0;
  let reachedTurnIntoFiles = 0;
  let reachedRowPeekFile = false;

  if (matchesCase('ui-sdk-visual-viewport')) {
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
    casesChecked += 2;
    reachedUiSdkVisualViewport = true;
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
      const patchEntry =
        pkg.patchedDependencies?.['@ui-sdk/core@0.1.0-beta.24'];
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
  }

  if (matchesCase('html-export-padding')) {
    casesChecked += PHONE_WIDTHS.length + 1;
    reachedHtmlExport = true;
    violations.push(...checkHtmlExportPaddingFormula(EDITOR_EXPORT_PADDING));
  }

  const paperZoomRel =
    'private-apps/paper/src/components/editor/plate-editor-zoom.ts';
  const paperZoomAbs = path.join(rootDir, paperZoomRel);
  if (fs.existsSync(paperZoomAbs)) {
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
  }

  const guardedFiles = collectGuardedMobileFiles(rootDir);
  for (const rel of guardedFiles) {
    if (!matchesCase(rel) && caseFilter !== null) continue;
    const sourceText = fs.readFileSync(path.join(rootDir, rel), 'utf-8');
    casesChecked += 1;
    if (
      sourceText.includes('PaginationContent') ||
      sourceText.includes('PaginationSurface') ||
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
    violations.push(...checkMobileSourceInvariants(rel, sourceText));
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
    assertReached('paged-surfaces-scanned', reachedPagedSurfaces >= 2);
    assertReached(
      'docs-preview-height-checked',
      reachedPreviewHeightGuards >= 4
    );
    assertReached('chrome-files-scanned', guardedFiles.length >= 6);
    if (fs.existsSync(paperZoomAbs)) {
      assertReached('narrow-390-paged-checked', reachedNarrow390);
      assertReached('landscape-1056-checked', reachedLandscape1056);
      assertReached('desktop-1280-checked', reachedDesktop1280);
      assertReached('pageless-mobile-checked', reachedPagelessMobile);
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
