import { isPlainRecord } from '../internal/engine-kit';
import {
  type BlockContext,
  bentoOf,
  childrenOf,
  ctaOf,
  documentFor,
  imageOf,
  listAt,
  paywallOf,
} from './email-blocks';
import {
  renderInlineHtml,
  getHeadingLevel,
  getBentoSurfaceTokens,
  getBentoPaddingPx,
  getBentoRadiusPx,
  computeColumnWidthsPx,
  renderEmailButtonHtml,
  derivePreheader,
  renderRspamdSafePreheaderHtml,
  extractNodePlainText,
  codeTextOf,
} from './email-content';
import {
  type EmailPressJsonNode,
  type EmailPressWarning,
  sanitizeCssColor,
  escapeHtml,
  sanitizeEmailUrl,
  MIN_COLUMN_WIDTH_PX,
  type EmailPressDocument,
  type RenderStaticEmailHtmlOptions,
  type CompiledEmailHtmlResult,
  EMAILPRESS_DEFAULT_CONTAINER_WIDTH_PX,
  EMAILPRESS_DEFAULT_GUTTER_PX,
  sanitizeEmailHeader,
  hasHeaderControlChars,
  sanitizeMailtoUrl,
  type CompiledEmailHeaders,
  utf8ByteLength,
  GMAIL_CLIP_LIMIT_BYTES,
  type BentoCardStyle,
} from './email-model';

type EmailContext = BlockContext &
  Readonly<{
    availableWidthPx: number;
    gutterPx: number;
    insideMsoConditional: boolean;
    textColor: string;
  }>;

const alignOf = ({ align }: EmailPressJsonNode): string =>
  align === 'center' || align === 'right' || align === 'left'
    ? `text-align:${align};`
    : '';
const badgeOf = (
  bento: BentoCardStyle | undefined,
  surface: ReturnType<typeof getBentoSurfaceTokens>
): string => {
  if (!bento?.badge) return '';
  const isTinted = bento.surface === 'accent' || bento.surface === 'dark';
  return `<div style="margin:0 0 8px 0;"><span${isTinted ? '' : ' class="ep-badge-neutral"'} style="display:inline-block;background-color:${surface.badgeBg};color:${surface.badgeColor};font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;padding:3px 8px;border-radius:999px;">${escapeHtml(bento.badge)}</span></div>`;
};

function renderEmailBlocks(
  nodes: readonly EmailPressJsonNode[],
  ctx: EmailContext
): string {
  const parts: string[] = [];
  let i = 0;

  while (i < nodes.length) {
    const node = nodes[i];
    if (!isPlainRecord(node)) {
      i += 1;
      continue;
    }
    const type = typeof node.type === 'string' ? node.type : '';
    const children = childrenOf(node);

    // Group contiguous Plate v2 list paragraphs (`listType` / `listStyleType`) into real <ul>/<ol>.
    const list = listAt(nodes, i);
    if (list) {
      const { items, kind } = list;
      i += items.length;
      const isTask = kind === 'task';
      const listTag = kind === 'numbered' ? 'ol' : 'ul';
      const itemsHtml = items.map((item) => {
        const indent =
          typeof item.indent === 'number' && item.indent > 1
            ? Math.min(6, Math.floor(item.indent) - 1) * 18
            : 0;
        const checkbox = item.checked ? '&#9745; ' : '&#9744; ';
        return `<li class="ep-text" style="${isTask ? 'list-style-type:none;' : ''}margin:0 0 6px ${indent}px;color:${ctx.textColor};font-size:15px;line-height:1.6;">${isTask ? checkbox : ''}${renderInlineHtml(childrenOf(item), ctx)}</li>`;
      });
      const listStyle = isTask
        ? `margin:0 0 14px 0;padding-left:6px;list-style:none;color:${ctx.textColor};`
        : `margin:0 0 14px 0;padding-left:22px;color:${ctx.textColor};`;
      parts.push(
        `<${listTag} style="${listStyle}">${itemsHtml.join('')}</${listTag}>`
      );
      continue;
    }

    i += 1;

    const headingLevel = getHeadingLevel(node);
    if (headingLevel !== null) {
      const sizes = [28, 22, 18, 16, 15, 14];
      const fontSize = sizes[headingLevel - 1] ?? 16;
      const inner = renderInlineHtml(children, ctx);
      const headingMargin = headingLevel === 2 ? '36px 0 8px 0' : '0 0 12px 0';
      parts.push(
        `<h${headingLevel} class="ep-heading" style="margin:${headingMargin};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:${fontSize}px;font-weight:700;line-height:1.3;color:${ctx.textColor};${alignOf(node)}">${inner}</h${headingLevel}>`
      );
      continue;
    }

    if (type === 'paragraph' || type === 'p') {
      const inner = renderInlineHtml(children, ctx);
      parts.push(
        `<p class="ep-text" style="margin:0 0 14px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${ctx.textColor};${alignOf(node)}">${inner || '&nbsp;'}</p>`
      );
      continue;
    }

    if (type === 'horizontalRule' || type === 'hr') {
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;"><tr><td style="border-top:1px solid #e5e7eb;font-size:1px;line-height:1px;">&nbsp;</td></tr></table>`
      );
      continue;
    }

    if (type === 'blockquote') {
      const inner = renderEmailBlocks(children, {
        ...ctx,
        availableWidthPx: Math.max(160, ctx.availableWidthPx - 20),
      });
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:14px 0;"><tr><td style="border-left:3px solid ${ctx.accentColor};padding:4px 0 4px 16px;color:#4b5563;">${inner}</td></tr></table>`
      );
      continue;
    }

    if (type === 'callout') {
      const bento = bentoOf(node);
      const cardAccent =
        sanitizeCssColor(bento?.accentColor) ?? ctx.accentColor;
      const surface = getBentoSurfaceTokens(
        bento?.surface ?? 'subtle',
        cardAccent
      );
      const customBg = sanitizeCssColor(node.backgroundColor);
      const bg = customBg ?? surface.bg;
      const pad = getBentoPaddingPx(bento?.padding);
      const radius = getBentoRadiusPx(bento?.radius);
      const inner = renderEmailBlocks(children, {
        ...ctx,
        availableWidthPx: Math.max(160, ctx.availableWidthPx - pad * 2),
        textColor: surface.textColor,
      });
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="${surface.className}" bgcolor="${bg}" style="margin:14px 0;background-color:${bg};border:1px solid ${surface.border};border-radius:${radius}px;border-collapse:separate;">` +
          `<tr><td style="padding:${pad}px;color:${surface.textColor};">${badgeOf(bento, surface)}${inner}</td></tr></table>`
      );
      continue;
    }

    if (type === 'columnGroup') {
      const cols = children.filter(
        (child) => isPlainRecord(child) && child.type === 'column'
      );
      if (cols.length === 0) continue;
      if (cols.length > 4) {
        ctx.warnings.push({
          code: 'HIGH_COLUMN_COUNT',
          detail: `Column group has ${cols.length} columns; Classic Outlook renders best with 2 to 4 columns.`,
          severity: 'warning',
        });
      }
      const colWidths = computeColumnWidthsPx(
        cols,
        ctx.availableWidthPx,
        ctx.gutterPx
      );

      if (ctx.insideMsoConditional) {
        ctx.warnings.push({
          code: 'NESTED_MSO_GUARD',
          detail:
            'Nested column group rendered with plain HTML table fallback to avoid nested MSO conditionals.',
          severity: 'warning',
        });
        const tds = cols
          .map((col, idx) => {
            const colWidth = colWidths[idx] ?? 180;
            const inner = renderEmailColumnCard(col, colWidth, ctx, true);
            const padRight = idx < cols.length - 1 ? ctx.gutterPx : 0;
            return `<td valign="top" width="${colWidth}" style="width:${colWidth}px;padding-right:${padRight}px;">${inner}</td>`;
          })
          .join('');
        parts.push(
          `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:14px 0;border-collapse:collapse;"><tr>${tds}</tr></table>`
        );
        continue;
      }

      // MJML-grade fluid-hybrid inline-block columns + MSO ghost table.
      const colBlocks = cols
        .map((col, idx) => {
          const colWidth = colWidths[idx] ?? 280;
          const inner = renderEmailColumnCard(col, colWidth, ctx, true);
          const spacerTd =
            idx < cols.length - 1
              ? `<!--[if mso | IE]><td width="${ctx.gutterPx}" style="width:${ctx.gutterPx}px;font-size:1px;line-height:1px;">&nbsp;</td><![endif]-->`
              : '';
          const marginRight = idx < cols.length - 1 ? ctx.gutterPx : 0;
          return (
            `<!--[if mso | IE]><td valign="top" width="${colWidth}" style="width:${colWidth}px;"><![endif]-->` +
            `<div class="ep-col mj-outlook-group-fix" style="display:inline-block;vertical-align:top;width:100%;max-width:${colWidth}px;margin-right:${marginRight}px;margin-bottom:12px;font-size:15px;text-align:left;">` +
            `${inner}</div>` +
            `<!--[if mso | IE]></td><![endif]-->${spacerTd}`
          );
        })
        .join('');

      parts.push(
        `<div class="ep-bento-row" style="margin:14px 0;font-size:0;text-align:left;">` +
          `<!--[if mso | IE]><table role="presentation" border="0" cellpadding="0" cellspacing="0" width="${ctx.availableWidthPx}" style="width:${ctx.availableWidthPx}px;border-collapse:collapse;"><tr><![endif]-->${
            colBlocks
          }<!--[if mso | IE]></tr></table><![endif]--></div>`
      );
      continue;
    }

    if (type === 'ctaButton') {
      const cta = ctaOf(node, ctx);
      if (!cta) continue;
      const isSecondary =
        node.variant === 'secondary' || node.variant === 'outline';
      const bg =
        sanitizeCssColor(node.backgroundColor) ??
        (isSecondary ? '#f3f4f6' : ctx.accentColor);
      const fg =
        sanitizeCssColor(node.textColor) ??
        (isSecondary ? '#111827' : '#ffffff');
      parts.push(
        renderEmailButtonHtml({
          align: typeof node.align === 'string' ? node.align : 'center',
          backgroundColor: bg,
          textColor: fg,
          ...cta,
        })
      );
      continue;
    }

    if (type === 'paywall' && node.locked) {
      const { body, heading, label, url } = paywallOf(node, ctx);
      const btnHtml = url
        ? renderEmailButtonHtml({
            align: 'center',
            backgroundColor: ctx.accentColor,
            label,
            textColor: '#ffffff',
            url,
          })
        : '';
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="ep-card ep-card-subtle" bgcolor="#f8fafc" style="margin:20px 0;background-color:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;border-collapse:separate;">` +
          `<tr><td align="center" style="padding:24px 20px;text-align:center;">` +
          `<div style="margin:0 0 6px 0;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${ctx.accentColor};">Subscriber Paywall</div>` +
          `<h3 class="ep-heading" style="margin:0 0 8px 0;font-size:18px;font-weight:700;color:#111827;">${escapeHtml(heading)}</h3>` +
          `<p class="ep-text" style="margin:0 0 12px 0;font-size:14px;line-height:1.5;color:#4b5563;">${escapeHtml(body)}</p>` +
          `${btnHtml}</td></tr></table>`
      );
      continue;
    }

    if (type === 'image' || type === 'img') {
      const image = imageOf(node, ctx);
      if (!image) continue;
      const { alt, url } = image;
      if (!alt) {
        ctx.warnings.push({
          code: 'IMAGE_MISSING_ALT',
          detail: `Image ${url.slice(0, 80)} has empty alt text.`,
          severity: 'warning',
        });
      }
      const rawWidth =
        typeof node.width === 'number' && Number.isFinite(node.width)
          ? Math.round(node.width)
          : ctx.availableWidthPx;
      const clampedWidth = Math.min(
        ctx.availableWidthPx,
        Math.max(48, rawWidth)
      );
      parts.push(
        `<div style="margin:14px 0;"><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" width="${clampedWidth}" style="display:block;width:100%;max-width:${clampedWidth}px;height:auto;border:0;border-radius:8px;" /></div>`
      );
      continue;
    }

    if (type === 'codeBlock' || type === 'code_block') {
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="#0f172a" style="margin:14px 0;background-color:#0f172a;border-radius:8px;border-collapse:separate;">` +
          `<tr><td style="padding:14px 16px;"><pre style="margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;line-height:1.5;color:#f8fafc;white-space:pre-wrap;word-break:break-word;">${escapeHtml(codeTextOf(children))}</pre></td></tr></table>`
      );
      continue;
    }

    if (type === 'table') {
      const rowsHtml = children
        .map((row) => {
          if (!isPlainRecord(row) || !Array.isArray(row.children)) return '';
          const cells = childrenOf(row);
          const cellsHtml = cells
            .map((cell) => {
              if (!isPlainRecord(cell)) return '';
              const isHeader =
                cell.type === 'tableHeaderCell' || cell.type === 'th';
              const tag = isHeader ? 'th' : 'td';
              const bg = isHeader ? '#f1f5f9' : '#ffffff';
              const cellInner = renderEmailBlocks(childrenOf(cell), {
                ...ctx,
                availableWidthPx: Math.max(
                  120,
                  Math.floor(ctx.availableWidthPx / cells.length)
                ),
              });
              return `<${tag} valign="top" bgcolor="${bg}" style="border:1px solid #e2e8f0;padding:8px 10px;text-align:left;background-color:${bg};">${cellInner}</${tag}>`;
            })
            .join('');
          return `<tr>${cellsHtml}</tr>`;
        })
        .join('');
      parts.push(
        `<table role="grid" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:14px 0;border-collapse:collapse;border:1px solid #e2e8f0;">${rowsHtml}</table>`
      );
      continue;
    }

    if (type === 'ul' || type === 'ol') {
      const lis = children
        .map((li) => {
          if (!isPlainRecord(li) || !Array.isArray(li.children)) return '';
          const inner = renderInlineHtml(li.children, ctx);
          return `<li class="ep-text" style="margin:0 0 6px 0;color:${ctx.textColor};font-size:15px;line-height:1.6;">${inner}</li>`;
        })
        .join('');
      parts.push(
        `<${type} style="margin:0 0 14px 0;padding-left:22px;color:${ctx.textColor};">${lis}</${type}>`
      );
      continue;
    }

    if (type === 'footnoteDefinition') {
      const ref = typeof node.ref === 'string' ? node.ref : '';
      const safeRef = escapeHtml(ref);
      const inner = renderEmailBlocks(children, ctx);
      parts.push(
        `<div id="fn-${safeRef}" class="ep-muted" style="margin:8px 0;padding-left:10px;border-left:2px solid #cbd5e1;font-size:13px;line-height:1.5;color:#64748b;"><strong>[${safeRef}]</strong> ${inner}</div>`
      );
      continue;
    }

    if (children.length > 0) {
      parts.push(renderEmailBlocks(children, ctx));
    }
  }

  return parts.join('');
}

function renderEmailColumnCard(
  col: EmailPressJsonNode,
  colWidthPx: number,
  ctx: EmailContext,
  insideMso: boolean
): string {
  const bento = bentoOf(col);
  const cardAccent = sanitizeCssColor(bento?.accentColor) ?? ctx.accentColor;
  const surface = getBentoSurfaceTokens(bento?.surface, cardAccent);
  const pad = bento ? getBentoPaddingPx(bento.padding) : 8;
  const radius = bento ? getBentoRadiusPx(bento.radius) : 0;
  const innerWidth = Math.max(MIN_COLUMN_WIDTH_PX, colWidthPx - pad * 2);

  const innerHtml = renderEmailBlocks(childrenOf(col), {
    ...ctx,
    availableWidthPx: innerWidth,
    insideMsoConditional: insideMso,
    textColor: bento ? surface.textColor : ctx.textColor,
  });

  if (!bento) {
    return (
      `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">` +
      `<tr><td style="padding:${pad}px;">${innerHtml}</td></tr></table>`
    );
  }

  return (
    `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="${surface.className}" bgcolor="${surface.bg}" style="height:100%;background-color:${surface.bg};border:1px solid ${surface.border};border-radius:${radius}px;border-collapse:separate;">` +
    `<tr><td style="padding:${pad}px;color:${surface.textColor};vertical-align:top;">${badgeOf(bento, surface)}${innerHtml}</td></tr></table>`
  );
}

/**
 * Compiles a Plate document into Outlook / Gmail / dark-mode-safe XHTML 1.0
 * Transitional table HTML email with fluid-hybrid Bento ghost tables,
 * MSO hair-space buttons, downleveled Level-3 `<style>`, RFC 8058 headers,
 * plain-text fallback, and exact UTF-8 Gmail 102 KB clip telemetry.
 */
export function renderStaticEmailHtml(
  document: EmailPressDocument,
  options: RenderStaticEmailHtmlOptions = {}
): CompiledEmailHtmlResult {
  const warnings: EmailPressWarning[] = [];
  const pruned = documentFor('email', document, options);

  const accentColor = sanitizeCssColor(options.accentColor) ?? '#2563eb';
  const allowHttpUrls = options.allowHttpUrls ?? true;
  const containerWidthPx = Math.min(
    720,
    Math.max(
      320,
      Math.round(
        options.containerWidthPx ?? EMAILPRESS_DEFAULT_CONTAINER_WIDTH_PX
      )
    )
  );
  const gutterPx = Math.min(
    32,
    Math.max(4, Math.round(options.gutterPx ?? EMAILPRESS_DEFAULT_GUTTER_PX))
  );
  const lang =
    options.lang && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(options.lang)
      ? options.lang
      : 'en';

  const rejectCrlf = options.rejectCrlfHeaders ?? false;
  const subject = sanitizeEmailHeader(options.subject ?? 'Newsletter Issue', {
    maxLength: 200,
    rejectCrlf,
  });
  const replyTo = options.replyTo
    ? sanitizeEmailHeader(options.replyTo, { maxLength: 200, rejectCrlf })
    : undefined;
  const publicationName = options.publicationName
    ? sanitizeEmailHeader(options.publicationName, {
        maxLength: 120,
        rejectCrlf,
      })
    : undefined;

  const preheader = derivePreheader(
    pruned.document.children,
    options.preheader
  );

  // Validate RFC 8058 unsubscribe URL + optional mailto
  const safeUnsubscribeUrl = options.unsubscribeUrl
    ? sanitizeEmailUrl(options.unsubscribeUrl, {
        allowHttp: allowHttpUrls,
        allowMailto: false,
        allowedHosts: options.allowedLinkHosts,
      })
    : null;
  if (options.unsubscribeUrl && !safeUnsubscribeUrl) {
    if (rejectCrlf && hasHeaderControlChars(options.unsubscribeUrl)) {
      throw new Error(
        'List-Unsubscribe URL contains disallowed CRLF or control characters.'
      );
    }
    warnings.push({
      code: 'UNSAFE_URL_STRIPPED',
      detail: 'Stripped invalid unsubscribeUrl.',
      severity: 'warning',
    });
  }
  const safeUnsubscribeMailto = options.unsubscribeMailto
    ? sanitizeMailtoUrl(options.unsubscribeMailto)
    : null;
  if (options.unsubscribeMailto && !safeUnsubscribeMailto) {
    if (rejectCrlf && hasHeaderControlChars(options.unsubscribeMailto)) {
      throw new Error(
        'List-Unsubscribe mailto contains disallowed CRLF or control characters.'
      );
    }
    warnings.push({
      code: 'UNSAFE_URL_STRIPPED',
      detail: 'Stripped invalid unsubscribeMailto.',
      severity: 'warning',
    });
  }

  const listUnsubscribeParts: string[] = [];
  if (safeUnsubscribeMailto) {
    listUnsubscribeParts.push(`<${safeUnsubscribeMailto}>`);
  }
  if (safeUnsubscribeUrl) {
    listUnsubscribeParts.push(`<${safeUnsubscribeUrl}>`);
  }

  const headers: CompiledEmailHeaders = {
    ...(listUnsubscribeParts.length > 0
      ? { 'List-Unsubscribe': listUnsubscribeParts.join(', ') }
      : {}),
    ...(safeUnsubscribeUrl
      ? { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' as const }
      : {}),
    ...(replyTo ? { 'Reply-To': replyTo } : {}),
    Subject: subject,
  };

  const safeViewInBrowserUrl = options.viewInBrowserUrl
    ? sanitizeEmailUrl(options.viewInBrowserUrl, {
        allowHttp: allowHttpUrls,
        allowMailto: false,
        allowedHosts: options.allowedLinkHosts,
      })
    : null;

  // Account for 1px sheet border + 24px cell padding on each side (50px total)
  // so fluid-hybrid inline-block columns never overflow and wrap on desktop.
  const contentInnerWidthPx = containerWidthPx - 50;
  const bodyHtml = renderEmailBlocks(pruned.document.children, {
    accentColor,
    allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    availableWidthPx: contentInnerWidthPx,
    gutterPx,
    insideMsoConditional: false,
    textColor: '#111827',
    warnings,
  });

  const topBarHtml =
    publicationName || safeViewInBrowserUrl
      ? `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 20px 0;"><tr>` +
        `<td align="left" style="padding:0 0 12px 0;border-bottom:1px solid #e5e7eb;font-size:13px;font-weight:700;color:#374151;" class="ep-muted ep-masthead-cell">${publicationName ? escapeHtml(publicationName) : ''}</td>` +
        `<td align="right" style="padding:0 0 12px 0;border-bottom:1px solid #e5e7eb;font-size:12px;color:#6b7280;" class="ep-muted ep-masthead-cell">${safeViewInBrowserUrl ? `<a href="${escapeHtml(safeViewInBrowserUrl)}" target="_blank" rel="noopener noreferrer" style="color:#6b7280;text-decoration:underline;">View in browser</a>` : ''}</td>` +
        `</tr></table>`
      : '';

  const footerParts: string[] = [];
  if (options.footerAddress) {
    footerParts.push(
      `<div style="margin:0 0 6px 0;">${escapeHtml(sanitizeEmailHeader(options.footerAddress, { maxLength: 240 }))}</div>`
    );
  }
  if (safeUnsubscribeUrl) {
    footerParts.push(
      `<div><a href="${escapeHtml(safeUnsubscribeUrl)}" target="_blank" rel="noopener noreferrer" style="color:#6b7280;text-decoration:underline;">Unsubscribe</a></div>`
    );
  }
  const footerHtml =
    footerParts.length > 0
      ? `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:24px 0 0 0;border-top:1px solid #e5e7eb;"><tr><td align="center" class="ep-muted" style="padding:16px 0 0 0;font-size:12px;line-height:1.5;color:#6b7280;text-align:center;">${footerParts.join('')}</td></tr></table>`
      : '';

  // Strictly Level-3 CSS with zero nesting so Gmail never drops the <style> block.
  const styleBlock =
    `<style type="text/css">` +
    `body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;}` +
    `table,td{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;}` +
    `img{border:0;height:auto;line-height:100%;outline:none;text-decoration:none;}` +
    `.ep-bento-row{display:flex;align-items:stretch;}` +
    `.ep-col{display:flex;}` +
    `.ep-col>table{height:100%;}` +
    `.ep-card h1,.ep-card h2,.ep-card h3{margin-top:0 !important;margin-bottom:8px !important;}` +
    `.ep-card td>:last-child{margin-bottom:0 !important;}` +
    `@media only screen and (max-width:600px){` +
    `.ep-container{width:100% !important;max-width:100% !important;}` +
    `.ep-bento-row{display:block !important;}` +
    `.ep-col{display:block !important;width:100% !important;max-width:100% !important;margin-right:0 !important;}` +
    `.ep-col>table{height:auto !important;}` +
    `}` +
    `@media (prefers-color-scheme:dark){` +
    `body,.ep-outer{background-color:#0b1120 !important;color:#f1f5f9 !important;}` +
    `.ep-sheet{background-color:#111827 !important;border-color:#334155 !important;}` +
    `.ep-masthead-cell{border-bottom-color:#334155 !important;}` +
    `.ep-heading,.ep-text{color:#f8fafc !important;}` +
    `.ep-muted,.ep-muted a{color:#94a3b8 !important;}` +
    `sup a{color:#60a5fa !important;}` +
    `.ep-badge-neutral{background-color:#334155 !important;color:#e2e8f0 !important;}` +
    `.ep-card-default,.ep-card-subtle,.ep-card-outline{background-color:#1e293b !important;border-color:#334155 !important;color:#f8fafc !important;}` +
    `.ep-card-accent{background-color:#172554 !important;border-color:#3b82f6 !important;color:#f8fafc !important;}` +
    `li::marker{color:#94a3b8 !important;}` +
    `}` +
    `[data-ogsc] .ep-heading,[data-ogsc] .ep-text{color:#f8fafc !important;}` +
    `[data-ogsc] .ep-muted,[data-ogsc] .ep-muted a{color:#94a3b8 !important;}` +
    `[data-ogsc] sup a{color:#60a5fa !important;}` +
    `[data-ogsc] .ep-badge-neutral{background-color:#334155 !important;color:#e2e8f0 !important;}` +
    `[data-ogsb].ep-outer,[data-ogsb] .ep-outer{background-color:#0b1120 !important;}` +
    `[data-ogsb] .ep-sheet{background-color:#111827 !important;border-color:#334155 !important;}` +
    `[data-ogsb] .ep-masthead-cell{border-bottom-color:#334155 !important;}` +
    `[data-ogsb] .ep-card-default,[data-ogsb] .ep-card-subtle,[data-ogsb] .ep-card-outline{background-color:#1e293b !important;border-color:#334155 !important;color:#f8fafc !important;}` +
    `[data-ogsb] .ep-card-accent{background-color:#172554 !important;border-color:#3b82f6 !important;color:#f8fafc !important;}` +
    `</style>`;

  const html =
    `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">` +
    `<html lang="${lang}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">` +
    `<head>` +
    `<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />` +
    `<meta name="viewport" content="width=device-width, initial-scale=1.0" />` +
    `<meta name="color-scheme" content="light dark" />` +
    `<meta name="supported-color-schemes" content="light dark only" />` +
    `<title>${escapeHtml(subject)}</title>` +
    `<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><style type="text/css">.mj-outlook-group-fix{width:100% !important;}</style><![endif]-->${
      styleBlock
    }</head>` +
    `<body class="ep-outer" bgcolor="#f1f5f9" style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">${renderRspamdSafePreheaderHtml(
      preheader
    )}<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="ep-outer" bgcolor="#f1f5f9" style="background-color:#f1f5f9;">` +
    `<tr><td align="center" style="padding:16px 12px;">` +
    `<!--[if mso | IE]><table role="presentation" align="center" border="0" cellpadding="0" cellspacing="0" width="${containerWidthPx}" style="width:${containerWidthPx}px;"><tr><td><![endif]-->` +
    `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="ep-container ep-sheet" bgcolor="#ffffff" style="width:100%;max-width:${containerWidthPx}px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;border-collapse:separate;">` +
    `<tr><td style="padding:24px;">${topBarHtml}${bodyHtml}${footerHtml}</td></tr></table>` +
    `<!--[if mso | IE]></td></tr></table><![endif]-->` +
    `</td></tr></table>` +
    `</body></html>`;

  const byteLength = utf8ByteLength(html);
  const clippedByGmail = byteLength > GMAIL_CLIP_LIMIT_BYTES;
  if (clippedByGmail) {
    warnings.push({
      code: 'GMAIL_CLIP_EXCEEDED',
      detail: `Compiled email HTML is ${byteLength} bytes, exceeding Gmail's ${GMAIL_CLIP_LIMIT_BYTES}-byte clip limit by ${byteLength - GMAIL_CLIP_LIMIT_BYTES} bytes.`,
      severity: 'error',
    });
  }

  const bodyText = extractNodePlainText(pruned.document.children, {
    allowHttp: allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
  });
  const textLines: string[] = [bodyText];
  if (options.footerAddress) {
    textLines.push(
      `---\n${sanitizeEmailHeader(options.footerAddress, { maxLength: 240 })}`
    );
  }
  if (safeUnsubscribeUrl) {
    textLines.push(`Unsubscribe: ${safeUnsubscribeUrl}`);
  }

  return {
    byteLength,
    clippedByGmail,
    document: pruned.document,
    gmailClipLimitBytes: GMAIL_CLIP_LIMIT_BYTES,
    headers,
    headroomBytes: GMAIL_CLIP_LIMIT_BYTES - byteLength,
    html,
    preheader,
    stats: pruned.stats,
    text: textLines.filter(Boolean).join('\n\n'),
    warnings,
  };
}
