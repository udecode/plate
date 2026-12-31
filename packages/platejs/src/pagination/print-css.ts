import {
  normalizePageMargins,
  type PageOrientation,
  type PagePreset,
  type PageSectionSettings,
  type PageSettings,
  type PageSizePx,
  resolvePageMetrics,
} from './page-settings';

const CSS_NAMED_PAGE_PRESETS: ReadonlySet<string> = new Set(
  'a3 a4 a5 b4 b5 legal letter'.split(' ')
);
/** Formats CSS `@page` `size` declaration for any `PagePreset`, `orientation`, or custom `size`. */
export function formatCssPageSize({
  orientation,
  preset,
  size,
}: Readonly<{
  orientation?: PageOrientation;
  preset?: PagePreset;
  size?: PageSizePx;
}>): string {
  if (!size && preset && CSS_NAMED_PAGE_PRESETS.has(preset)) {
    return `${preset === 'a4' ? 'A4' : preset} ${orientation === 'landscape' ? 'landscape' : 'portrait'}`;
  }
  const { pageHeight, pageWidth } = resolvePageMetrics({
    margins: 0,
    orientation,
    preset: preset ?? 'letter',
    size,
  });
  return `${Math.round(pageWidth)}px ${Math.round(pageHeight)}px`;
}

/** The `@page` rules of a document and its sections. `boxes` go into the rule of all pages. */
export function pageRules(
  settings: PageSettings,
  boxes: readonly string[] = []
): string[] {
  const { sections = [] } = settings;
  const rule = (section: PageSectionSettings, more: readonly string[]) => {
    const { bottom, left, right, top } = normalizePageMargins(
      section.margins ?? settings.margins
    );
    const size = formatCssPageSize({
      orientation: section.orientation ?? settings.orientation,
      preset: section.preset ?? settings.preset,
      size: section.size ?? (section.preset ? undefined : settings.size),
    });
    return `{ ${[`size: ${size};`, `margin: ${top}px ${right}px ${bottom}px ${left}px;`, ...more].join(' ')} }`;
  };
  const rules = [`@page ${rule(sections[0] ?? {}, boxes)}`];
  if (sections.length < 2) return rules;
  let name = '';
  for (const [s, section] of sections.entries()) {
    if (!s || section.breakType !== 'continuous') {
      name = `editor-sec-${s}`;
      rules.push(`@page ${name} ${rule(section, [])}`);
    }
    rules.push(`[data-editor-page-section="${s}"] { page: ${name}; }`);
  }
  return rules;
}

export const printMedia = (rules: readonly string[]): string =>
  `@media print {\n${rules.map((rule) => `  ${rule}`).join('\n')}\n}`;

/** Compiles `@media print` `@page` rules matching `settings` (including multi-section overrides). */
export const formatPaginationPrintCss = (settings: PageSettings): string =>
  printMedia(pageRules(settings));
