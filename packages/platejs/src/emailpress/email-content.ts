import { isPlainRecord } from '../internal/engine-kit';
import {
  type EmailPressJsonNode,
  sanitizeEmailUrl,
  isBentoCardStyle,
  sanitizeEmailHeader,
  escapeHtml,
  type BentoCardPadding,
  type BentoCardRadius,
  type BentoCardSurface,
  MAX_MSO_FONT_WIDTH_PCT,
  type EmailPressWarning,
  sanitizeCssColor,
  formatUnknownUrlSnippet,
  MIN_COLUMN_WIDTH_PX,
} from './email-model';

const LEGACY_HEADING_RE = /^h([1-6])$/i;

export function getHeadingLevel(node: EmailPressJsonNode): number | null {
  if (node.type === 'heading') {
    const lvl = typeof node.level === 'number' ? Math.round(node.level) : 1;
    return Math.min(6, Math.max(1, lvl));
  }
  if (typeof node.type === 'string') {
    const match = LEGACY_HEADING_RE.exec(node.type);
    if (match) return Number(match[1]);
  }
  return null;
}

export function extractInlinePlainText(
  nodes: readonly unknown[],
  urlOpts?: Readonly<{
    allowHttp?: boolean;
    allowMailto?: boolean;
    allowedHosts?: readonly string[];
  }>
): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (typeof node.text === 'string') {
      parts.push(node.text);
      continue;
    }
    if (node.type === 'footnote' || node.type === 'footnoteReference') {
      if (typeof node.ref === 'string' && node.ref.length > 0) {
        parts.push(`[${node.ref}]`);
      }
      continue;
    }
    if (node.type === 'link' || node.type === 'a') {
      const label = Array.isArray(node.children)
        ? extractInlinePlainText(node.children, urlOpts)
        : '';
      const safeUrl = sanitizeEmailUrl(node.url ?? node.href, {
        allowHttp: urlOpts?.allowHttp ?? true,
        allowMailto: true,
        allowedHosts: urlOpts?.allowedHosts,
      });
      parts.push(safeUrl ? `${label} (${safeUrl})` : label);
      continue;
    }
    if (Array.isArray(node.children)) {
      parts.push(extractInlinePlainText(node.children, urlOpts));
    }
  }
  return parts.join('');
}

export function extractNodePlainText(
  nodes: readonly EmailPressJsonNode[],
  urlOpts?: Readonly<{
    allowHttp?: boolean;
    allowedLinkHosts?: readonly string[];
  }>
): string {
  const lines: string[] = [];
  let numberedRunCounter = 0;
  for (const node of nodes) {
    if (!isPlainRecord(node)) {
      numberedRunCounter = 0;
      continue;
    }
    const type = typeof node.type === 'string' ? node.type : '';
    const nodeListType =
      type === 'paragraph' || type === 'p'
        ? typeof node.listType === 'string'
          ? node.listType
          : typeof node.listStyleType === 'string'
            ? node.listStyleType
            : ''
        : '';
    if (nodeListType !== 'numbered' && nodeListType !== 'decimal') {
      numberedRunCounter = 0;
    }
    const children = Array.isArray(node.children)
      ? (node.children as readonly EmailPressJsonNode[])
      : [];

    if (type === 'horizontalRule' || type === 'hr') {
      lines.push('---');
      continue;
    }
    if (type === 'ctaButton') {
      const label =
        typeof node.label === 'string' && node.label.trim().length > 0
          ? node.label.trim()
          : 'Read more';
      const safeUrl = sanitizeEmailUrl(node.url, {
        allowHttp: urlOpts?.allowHttp ?? true,
        allowMailto: true,
        allowedHosts: urlOpts?.allowedLinkHosts,
      });
      lines.push(safeUrl ? `${label}: ${safeUrl}` : label);
      continue;
    }
    if (type === 'paywall') {
      if (node.locked) {
        const heading =
          typeof node.heading === 'string' && node.heading.trim().length > 0
            ? node.heading.trim()
            : 'Subscribers only';
        const body =
          typeof node.body === 'string' && node.body.trim().length > 0
            ? node.body.trim()
            : 'Upgrade your subscription to continue reading.';
        const ctaLabel =
          typeof node.ctaLabel === 'string' && node.ctaLabel.trim().length > 0
            ? node.ctaLabel.trim()
            : 'Upgrade';
        const safeUrl = sanitizeEmailUrl(node.ctaUrl, {
          allowHttp: urlOpts?.allowHttp ?? true,
          allowMailto: true,
          allowedHosts: urlOpts?.allowedLinkHosts,
        });
        lines.push(
          safeUrl
            ? `[${heading}]\n${body}\n${ctaLabel}: ${safeUrl}`
            : `[${heading}]\n${body}`
        );
      }
      continue;
    }
    if (type === 'image' || type === 'img') {
      const alt = typeof node.alt === 'string' ? node.alt.trim() : '';
      if (alt) lines.push(`[Image: ${alt}]`);
      continue;
    }
    if (type === 'columnGroup') {
      for (const col of children) {
        if (!isPlainRecord(col)) continue;
        const badge =
          isBentoCardStyle(col.bentoCard) && col.bentoCard.badge
            ? `[${col.bentoCard.badge}]\n`
            : '';
        const colChildren = Array.isArray(col.children)
          ? (col.children as readonly EmailPressJsonNode[])
          : [];
        const colText = extractNodePlainText(colChildren, urlOpts);
        if (colText) lines.push(`${badge}${colText}`);
      }
      continue;
    }
    if (type === 'callout' || type === 'blockquote') {
      const badge =
        isBentoCardStyle(node.bentoCard) && node.bentoCard.badge
          ? `[${node.bentoCard.badge}] `
          : '';
      const inner = extractNodePlainText(children, urlOpts);
      if (inner) lines.push(`${badge}${inner}`);
      continue;
    }
    if (type === 'footnoteDefinition') {
      const ref = typeof node.ref === 'string' ? node.ref : '';
      const inner = extractNodePlainText(children, urlOpts);
      if (inner) lines.push(`[${ref}] ${inner}`);
      continue;
    }
    if (type === 'table') {
      for (const row of children) {
        if (!isPlainRecord(row) || !Array.isArray(row.children)) continue;
        const cells: string[] = [];
        for (const cell of row.children) {
          if (!isPlainRecord(cell) || !Array.isArray(cell.children)) continue;
          cells.push(
            extractNodePlainText(
              cell.children as readonly EmailPressJsonNode[],
              urlOpts
            ).replace(/\n+/g, ' ')
          );
        }
        if (cells.length > 0) lines.push(cells.join(' | '));
      }
      continue;
    }
    if (type === 'codeBlock' || type === 'code_block') {
      const codeLines = children.map((child) =>
        isPlainRecord(child) && Array.isArray(child.children)
          ? extractInlinePlainText(child.children)
          : isPlainRecord(child) && typeof child.text === 'string'
            ? child.text
            : ''
      );
      lines.push(codeLines.join('\n'));
      continue;
    }
    if (type === 'ul' || type === 'ol') {
      children.forEach((item, idx) => {
        if (!isPlainRecord(item) || !Array.isArray(item.children)) return;
        const prefix = type === 'ol' ? `${idx + 1}. ` : '- ';
        const text = extractNodePlainText(
          item.children as readonly EmailPressJsonNode[],
          urlOpts
        );
        if (text) lines.push(`${prefix}${text}`);
      });
      continue;
    }

    const headingLevel = getHeadingLevel(node);
    if (headingLevel !== null) {
      const text = extractInlinePlainText(children, {
        allowHttp: urlOpts?.allowHttp,
        allowedHosts: urlOpts?.allowedLinkHosts,
      }).trim();
      if (text) lines.push(`${'#'.repeat(headingLevel)} ${text}`);
      continue;
    }

    const text = extractInlinePlainText(children, {
      allowHttp: urlOpts?.allowHttp,
      allowedHosts: urlOpts?.allowedLinkHosts,
    }).trim();
    if (!text) continue;
    const listType =
      typeof node.listType === 'string'
        ? node.listType
        : typeof node.listStyleType === 'string'
          ? node.listStyleType
          : '';
    if (listType === 'task' || listType === 'todo') {
      lines.push(`${node.checked ? '[x]' : '[ ]'} ${text}`);
    } else if (listType === 'numbered' || listType === 'decimal') {
      numberedRunCounter =
        typeof node.listStart === 'number'
          ? node.listStart
          : numberedRunCounter + 1;
      lines.push(`${numberedRunCounter}. ${text}`);
    } else if (listType) {
      lines.push(`- ${text}`);
    } else {
      lines.push(text);
    }
  }
  return lines.join('\n\n').trim();
}

export function derivePreheader(
  prunedChildren: readonly EmailPressJsonNode[],
  explicitPreheader: string | undefined
): string {
  if (explicitPreheader !== undefined && explicitPreheader.trim().length > 0) {
    return sanitizeEmailHeader(explicitPreheader, { maxLength: 180 });
  }
  const nonPaywall = prunedChildren.filter(
    (node) => node.type !== 'paywall' && node.type !== 'footnoteDefinition'
  );
  const raw = extractNodePlainText(nonPaywall)
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return raw.length > 140 ? `${raw.slice(0, 137).trimEnd()}...` : raw;
}

/**
 * React Email Grade A pattern: pad hidden preview text up to 200 chars with
 * invisible whitespace that omits `U+200E`/`U+200F` (flagged by `rspamd`).
 */
export function renderRspamdSafePreheaderHtml(preheader: string): string {
  if (!preheader) return '';
  const padUnit = '\u00A0\u200C\u200B\u200D\uFEFF';
  const remaining = Math.max(0, 150 - preheader.length);
  const padding =
    remaining > 0 ? padUnit.repeat(Math.ceil(remaining / padUnit.length)) : '';
  return `<div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0;" data-skip-in-text="true">${escapeHtml(preheader)}<div>${padding}</div></div>`;
}

export function getBentoPaddingPx(
  padding: BentoCardPadding | undefined
): number {
  if (padding === 'sm') return 12;
  if (padding === 'lg') return 24;
  return 16;
}

export function getBentoRadiusPx(radius: BentoCardRadius | undefined): number {
  if (radius === 'none') return 0;
  if (radius === 'md') return 8;
  return 12;
}

export function getBentoSurfaceTokens(
  surface: BentoCardSurface | undefined,
  accentColor: string
): Readonly<{
  badgeBg: string;
  badgeColor: string;
  bg: string;
  border: string;
  className: string;
  textColor: string;
}> {
  switch (surface) {
    case 'accent': {
      return {
        badgeBg: accentColor,
        badgeColor: '#ffffff',
        bg: '#eff6ff',
        border: accentColor,
        className: 'ep-card ep-card-accent',
        textColor: '#111827',
      };
    }
    case 'dark': {
      return {
        badgeBg: '#374151',
        badgeColor: '#f9fafb',
        bg: '#111827',
        border: '#1f2937',
        className: 'ep-card ep-card-dark',
        textColor: '#f9fafb',
      };
    }
    case 'outline': {
      return {
        badgeBg: '#f3f4f6',
        badgeColor: '#374151',
        bg: '#ffffff',
        border: '#d1d5db',
        className: 'ep-card ep-card-outline',
        textColor: '#111827',
      };
    }
    case 'subtle': {
      return {
        badgeBg: '#e5e7eb',
        badgeColor: '#374151',
        bg: '#f8fafc',
        border: '#e2e8f0',
        className: 'ep-card ep-card-subtle',
        textColor: '#111827',
      };
    }
    default: {
      return {
        badgeBg: '#f3f4f6',
        badgeColor: '#374151',
        bg: '#ffffff',
        border: '#e5e7eb',
        className: 'ep-card ep-card-default',
        textColor: '#111827',
      };
    }
  }
}

/**
 * React Email Grade A MSO-safe button pattern (`mso-padding-alt` +
 * `mso-text-raise` + `&#8202;` hair-space padding shims capped at `500%`).
 */
export function renderEmailButtonHtml(
  params: Readonly<{
    align?: string;
    backgroundColor: string;
    label: string;
    textColor: string;
    url: string;
  }>
): string {
  const align =
    params.align === 'left' || params.align === 'right'
      ? params.align
      : 'center';
  const py = 12;
  const px = 22;
  const textRaisePt = Math.round((py * 2 * 3) / 4);
  const fontWidthPct = Math.min(
    MAX_MSO_FONT_WIDTH_PCT,
    Math.round((px / 10) * 100)
  );
  const safeHref = escapeHtml(params.url);
  const safeLabel = escapeHtml(params.label);

  return (
    `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:separate;mso-table-lspace:0pt;mso-table-rspace:0pt;margin:16px 0;">` +
    `<tr><td align="${align}">` +
    `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="ep-btn" ` +
    `style="display:inline-block;background-color:${params.backgroundColor};color:${params.textColor};` +
    `font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;` +
    `font-size:15px;font-weight:600;line-height:100%;text-decoration:none;border-radius:8px;` +
    `padding:${py}px ${px}px;mso-padding-alt:0px;">` +
    `<!--[if mso]><i style="mso-font-width:${fontWidthPct}%;mso-text-raise:${textRaisePt}pt" hidden>&#8202;&#8202;</i><![endif]-->` +
    `<span style="max-width:100%;display:inline-block;line-height:120%;mso-padding-alt:0px;mso-text-raise:${Math.round(textRaisePt / 2)}pt;">${safeLabel}</span>` +
    `<!--[if mso]><i style="mso-font-width:${fontWidthPct}%" hidden>&#8202;&#8202;</i><![endif]-->` +
    `</a></td></tr></table>`
  );
}

export function renderInlineHtml(
  nodes: readonly unknown[],
  ctx: Readonly<{
    accentColor: string;
    allowHttpUrls: boolean;
    allowedLinkHosts?: readonly string[];
    mode: 'email' | 'rss' | 'web';
    warnings: EmailPressWarning[];
  }>
): string {
  let out = '';
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (typeof node.text === 'string') {
      let html = escapeHtml(node.text).replaceAll('\n', '<br />');
      const inlineStyles: string[] = [];
      const textColor = sanitizeCssColor(node.color);
      const bgColor = sanitizeCssColor(node.backgroundColor);
      if (textColor) inlineStyles.push(`color:${textColor}`);
      if (bgColor) inlineStyles.push(`background-color:${bgColor}`);

      if (node.code) {
        html = `<code style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:0.9em;background-color:#f3f4f6;color:#111827;padding:2px 5px;border-radius:4px;">${html}</code>`;
      }
      if (node.bold) html = `<strong>${html}</strong>`;
      if (node.italic) html = `<em>${html}</em>`;
      if (node.underline) html = `<u>${html}</u>`;
      if (node.strikethrough) html = `<s>${html}</s>`;
      if (node.superscript) html = `<sup>${html}</sup>`;
      if (node.subscript) html = `<sub>${html}</sub>`;
      if (inlineStyles.length > 0) {
        html = `<span style="${inlineStyles.join(';')}">${html}</span>`;
      }
      out += html;
      continue;
    }

    if (node.type === 'footnote' || node.type === 'footnoteReference') {
      const ref = typeof node.ref === 'string' ? node.ref : '';
      if (ref) {
        const safeRef = escapeHtml(ref);
        out += `<sup style="font-size:11px;line-height:0;"><a href="#fn-${safeRef}" style="color:${ctx.accentColor};text-decoration:none;">[${safeRef}]</a></sup>`;
      }
      continue;
    }

    if (node.type === 'link' || node.type === 'a') {
      const inner = Array.isArray(node.children)
        ? renderInlineHtml(node.children, ctx)
        : '';
      const rawUrl = node.url ?? node.href;
      const safeUrl = sanitizeEmailUrl(rawUrl, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: true,
        allowedHosts: ctx.allowedLinkHosts,
      });
      if (!safeUrl) {
        ctx.warnings.push({
          code: 'UNSAFE_URL_STRIPPED',
          detail: `Stripped disallowed link URL: ${formatUnknownUrlSnippet(rawUrl)}`,
          severity: 'warning',
        });
        out += inner;
      } else {
        out += `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="color:${ctx.accentColor};text-decoration:underline;">${inner}</a>`;
      }
      continue;
    }

    if (Array.isArray(node.children)) {
      out += renderInlineHtml(node.children, ctx);
    }
  }
  return out;
}

export function computeColumnWidthsPx(
  columns: readonly EmailPressJsonNode[],
  availableWidthPx: number,
  gutterPx: number
): number[] {
  const count = columns.length;
  if (count === 0) return [];
  const totalGutter = Math.max(0, count - 1) * gutterPx;
  const usable = Math.max(
    count * MIN_COLUMN_WIDTH_PX,
    availableWidthPx - totalGutter
  );

  const weights = columns.map((col) => {
    const w =
      typeof col.width === 'number' && Number.isFinite(col.width)
        ? col.width
        : 1;
    return Math.min(100, Math.max(0.1, w));
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || count;

  const widths = weights.map((w) =>
    Math.max(MIN_COLUMN_WIDTH_PX, Math.floor((usable * w) / totalWeight))
  );
  // Adjust last column so sum(widths) + totalGutter === availableWidthPx (when space allows).
  if (availableWidthPx - totalGutter >= count * MIN_COLUMN_WIDTH_PX) {
    const sumExceptLast = widths.slice(0, -1).reduce((acc, w) => acc + w, 0);
    widths[widths.length - 1] = Math.max(
      MIN_COLUMN_WIDTH_PX,
      availableWidthPx - totalGutter - sumExceptLast
    );
  }
  return widths;
}
