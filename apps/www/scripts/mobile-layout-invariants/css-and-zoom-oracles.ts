import {
  DESKTOP_GUTTER_PX,
  FIT_GUTTER_PX,
  type MobileLayoutViolation,
  PHONE_WIDTHS,
  type ZoomLayoutInput,
  type ZoomLayoutResult,
} from './types';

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

export const checkHtmlExportPaddingFormula = (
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

export const checkPagedZoomObservation = (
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

export const checkZoomMonotonicity = (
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

export const checkEffectiveDomZoomOracle = (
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
