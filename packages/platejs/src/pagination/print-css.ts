import {
  normalizePageMargins,
  type PageOrientation,
  type PagePreset,
  type PageSectionSettings,
  type PageSettings,
  type PageSizePx,
  resolvePageMetrics,
  resolveSectionPageMetrics,
} from './page-settings';

const CSS_NAMED_PAGE_PRESETS: ReadonlySet<string> = new Set(
  'a3 a4 a5 b4 b5 legal letter'.split(' ')
);
const fmtDims = (w: number, h: number) =>
  `${Math.round(w)}px ${Math.round(h)}px`;

/** Formats CSS `@page` `size` declaration for any `PagePreset`, `orientation`, or custom `size`. */
export function formatCssPageSize(
  page: Readonly<{
    orientation?: PageOrientation;
    preset?: PagePreset;
    size?: PageSizePx;
  }>
): string {
  const { orientation, preset, size } = page;
  if (size || !preset || !CSS_NAMED_PAGE_PRESETS.has(preset)) {
    const m = resolvePageMetrics({
      margins: 0,
      preset: preset ?? 'letter',
      ...(orientation ? { orientation } : {}),
      ...(size ? { size } : {}),
    });
    return fmtDims(m.pageWidth, m.pageHeight);
  }
  return `${preset === 'a4' ? 'A4' : preset} ${orientation === 'landscape' ? 'landscape' : 'portrait'}`;
}

const fmtSectionSize = (s: PageSettings, sec?: PageSectionSettings): string => {
  if (!sec) return formatCssPageSize(s);
  const preset = sec.preset ?? s.preset;
  const orientation = sec.orientation ?? s.orientation;
  const size = sec.size ?? s.size;
  if (size || !preset || !CSS_NAMED_PAGE_PRESETS.has(preset)) {
    const m = resolveSectionPageMetrics(s, sec);
    return fmtDims(m.pageWidth, m.pageHeight);
  }
  return formatCssPageSize({ orientation, preset });
};

const fmtMargins = (m: ReturnType<typeof normalizePageMargins>) =>
  `${m.top}px ${m.right}px ${m.bottom}px ${m.left}px`;

/** Compiles `@media print` `@page` rules matching `settings` (including multi-section overrides). */
export function formatPaginationPrintCss(settings: PageSettings): string {
  const sec0 = settings.sections?.[0];
  const rules = [
    `@page { size: ${fmtSectionSize(settings, sec0)}; margin: ${fmtMargins(normalizePageMargins(sec0?.margins ?? settings.margins))}; }`,
  ];
  if (settings.sections && settings.sections.length > 1) {
    let active = 'editor-sec-0';
    for (let s = 0; s < settings.sections.length; s += 1) {
      const sec = settings.sections[s];
      if (!sec) continue;
      if (s > 0 && sec.breakType === 'continuous') {
        rules.push(`[data-editor-page-section="${s}"] { page: ${active}; }`);
        continue;
      }
      active = `editor-sec-${s}`;
      rules.push(
        `@page ${active} { size: ${fmtSectionSize(settings, sec)}; margin: ${fmtMargins(normalizePageMargins(sec.margins ?? settings.margins))}; }`,
        `[data-editor-page-section="${s}"] { page: ${active}; }`
      );
    }
  }
  return `@media print {\n${rules.map((r) => `  ${r}`).join('\n')}\n}`;
}
