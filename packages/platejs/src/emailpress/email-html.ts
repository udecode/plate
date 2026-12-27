import { isPlainRecord } from '../internal/engine-kit';
import { pruneForAudience } from './audience';
import {
  renderInlineHtml,
  getHeadingLevel,
  getBentoSurfaceTokens,
  getBentoPaddingPx,
  getBentoRadiusPx,
  computeColumnWidthsPx,
  renderEmailButtonHtml,
  extractInlinePlainText,
  derivePreheader,
  renderRspamdSafePreheaderHtml,
  extractNodePlainText,
} from './email-content';
import {
  type EmailPressJsonNode,
  type EmailPressWarning,
  isBentoCardStyle,
  sanitizeCssColor,
  escapeHtml,
  sanitizeEmailUrl,
  formatUnknownUrlSnippet,
  MIN_COLUMN_WIDTH_PX,
  type EmailPressDocument,
  type RenderStaticEmailHtmlOptions,
  type CompiledEmailHtmlResult,
  DEFAULT_TIER_ORDER,
  type PruneForAudienceResult,
  hasUnprojectedAuthoredMarks,
  EmailPressUnprojectedAuthoredError,
  EMAILPRESS_DEFAULT_CONTAINER_WIDTH_PX,
  EMAILPRESS_DEFAULT_GUTTER_PX,
  sanitizeEmailHeader,
  hasHeaderControlChars,
  sanitizeMailtoUrl,
  type CompiledEmailHeaders,
  utf8ByteLength,
  GMAIL_CLIP_LIMIT_BYTES,
} from './email-model';

function renderEmailBlocks(
  nodes: readonly EmailPressJsonNode[],
  ctx: Readonly<{
    accentColor: string;
    allowHttpUrls: boolean;
    allowedLinkHosts?: readonly string[];
    allowedMediaHosts?: readonly string[];
    availableWidthPx: number;
    gutterPx: number;
    insideMsoConditional: boolean;
    textColor: string;
    warnings: EmailPressWarning[];
  }>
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
    const children = Array.isArray(node.children)
      ? (node.children as readonly EmailPressJsonNode[])
      : [];

    // Group contiguous Plate v2 list paragraphs (`listType` / `listStyleType`) into real <ul>/<ol>.
    const listType =
      type === 'paragraph' || type === 'p'
        ? typeof node.listType === 'string'
          ? node.listType
          : typeof node.listStyleType === 'string'
            ? node.listStyleType
            : ''
        : '';
    if (listType) {
      const isOrdered = listType === 'numbered' || listType === 'decimal';
      const isTask = listType === 'task' || listType === 'todo';
      const listTag = isOrdered ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < nodes.length) {
        const cur = nodes[i];
        if (!isPlainRecord(cur)) break;
        const curType = typeof cur.type === 'string' ? cur.type : '';
        const curList =
          curType === 'paragraph' || curType === 'p'
            ? typeof cur.listType === 'string'
              ? cur.listType
              : typeof cur.listStyleType === 'string'
                ? cur.listStyleType
                : ''
            : '';
        if (!curList) break;
        const curOrdered = curList === 'numbered' || curList === 'decimal';
        const curTask = curList === 'task' || curList === 'todo';
        if (curOrdered !== isOrdered || curTask !== isTask) break;
        const indent =
          typeof cur.indent === 'number' && cur.indent > 1
            ? Math.min(6, Math.floor(cur.indent) - 1) * 18
            : 0;
        const checkboxPrefix = curTask
          ? cur.checked
            ? '&#9745; '
            : '&#9744; '
          : '';
        const itemHtml = renderInlineHtml(
          Array.isArray(cur.children) ? cur.children : [],
          { ...ctx, mode: 'email' }
        );
        const itemStyle = curTask
          ? `list-style-type:none;margin:0 0 6px ${indent}px;color:${ctx.textColor};font-size:15px;line-height:1.6;`
          : `margin:0 0 6px ${indent}px;color:${ctx.textColor};font-size:15px;line-height:1.6;`;
        items.push(
          `<li class="ep-text" style="${itemStyle}">${checkboxPrefix}${itemHtml}</li>`
        );
        i += 1;
      }
      const listStyle = isTask
        ? `margin:0 0 14px 0;padding-left:6px;list-style:none;color:${ctx.textColor};`
        : `margin:0 0 14px 0;padding-left:22px;color:${ctx.textColor};`;
      parts.push(
        `<${listTag} style="${listStyle}">${items.join('')}</${listTag}>`
      );
      continue;
    }

    i += 1;

    const headingLevel = getHeadingLevel(node);
    if (headingLevel !== null) {
      const sizes = [28, 22, 18, 16, 15, 14];
      const fontSize = sizes[headingLevel - 1] ?? 16;
      const align =
        typeof node.align === 'string' &&
        (node.align === 'center' ||
          node.align === 'right' ||
          node.align === 'left')
          ? `text-align:${node.align};`
          : '';
      const inner = renderInlineHtml(children, { ...ctx, mode: 'email' });
      const headingMargin = headingLevel === 2 ? '36px 0 8px 0' : '0 0 12px 0';
      parts.push(
        `<h${headingLevel} class="ep-heading" style="margin:${headingMargin};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:${fontSize}px;font-weight:700;line-height:1.3;color:${ctx.textColor};${align}">${inner}</h${headingLevel}>`
      );
      continue;
    }

    if (type === 'paragraph' || type === 'p') {
      const align =
        typeof node.align === 'string' &&
        (node.align === 'center' ||
          node.align === 'right' ||
          node.align === 'left')
          ? `text-align:${node.align};`
          : '';
      const inner = renderInlineHtml(children, { ...ctx, mode: 'email' });
      parts.push(
        `<p class="ep-text" style="margin:0 0 14px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${ctx.textColor};${align}">${inner || '&nbsp;'}</p>`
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
      const bento = isBentoCardStyle(node.bentoCard)
        ? node.bentoCard
        : undefined;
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
      const badgeClass =
        bento?.surface === 'accent' || bento?.surface === 'dark'
          ? ''
          : ' class="ep-badge-neutral"';
      const badgeHtml = bento?.badge
        ? `<div style="margin:0 0 8px 0;"><span${badgeClass} style="display:inline-block;background-color:${surface.badgeBg};color:${surface.badgeColor};font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;padding:3px 8px;border-radius:999px;">${escapeHtml(bento.badge)}</span></div>`
        : '';
      const inner = renderEmailBlocks(children, {
        ...ctx,
        availableWidthPx: Math.max(160, ctx.availableWidthPx - pad * 2),
        textColor: surface.textColor,
      });
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="${surface.className}" bgcolor="${bg}" style="margin:14px 0;background-color:${bg};border:1px solid ${surface.border};border-radius:${radius}px;border-collapse:separate;">` +
          `<tr><td style="padding:${pad}px;color:${surface.textColor};">${badgeHtml}${inner}</td></tr></table>`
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
      const label =
        typeof node.label === 'string' && node.label.trim().length > 0
          ? node.label.trim()
          : 'Continue reading';
      const safeUrl = sanitizeEmailUrl(node.url, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: true,
        allowedHosts: ctx.allowedLinkHosts,
      });
      if (!safeUrl) {
        ctx.warnings.push({
          code: 'UNSAFE_URL_STRIPPED',
          detail: `Stripped CTA button with disallowed URL: ${formatUnknownUrlSnippet(node.url)}`,
          severity: 'warning',
        });
        continue;
      }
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
          label,
          textColor: fg,
          url: safeUrl,
        })
      );
      continue;
    }

    if (type === 'paywall' && node.locked) {
      const heading =
        typeof node.heading === 'string' && node.heading.trim().length > 0
          ? node.heading.trim()
          : 'Paid subscribers only';
      const body =
        typeof node.body === 'string' && node.body.trim().length > 0
          ? node.body.trim()
          : 'Upgrade your subscription to unlock the rest of this issue.';
      const ctaLabel =
        typeof node.ctaLabel === 'string' && node.ctaLabel.trim().length > 0
          ? node.ctaLabel.trim()
          : 'Upgrade subscription';
      const safeUrl = sanitizeEmailUrl(node.ctaUrl, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: true,
        allowedHosts: ctx.allowedLinkHosts,
      });
      const btnHtml = safeUrl
        ? renderEmailButtonHtml({
            align: 'center',
            backgroundColor: ctx.accentColor,
            label: ctaLabel,
            textColor: '#ffffff',
            url: safeUrl,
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
      const safeSrc = sanitizeEmailUrl(node.url ?? node.src, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: false,
        allowedHosts: ctx.allowedMediaHosts,
      });
      if (!safeSrc) {
        ctx.warnings.push({
          code: 'UNSAFE_URL_STRIPPED',
          detail: `Blocked unsafe or data: image URL: ${formatUnknownUrlSnippet(node.url ?? node.src)}`,
          severity: 'warning',
        });
        continue;
      }
      const alt = typeof node.alt === 'string' ? node.alt.trim() : '';
      if (!alt) {
        ctx.warnings.push({
          code: 'IMAGE_MISSING_ALT',
          detail: `Image ${safeSrc.slice(0, 80)} has empty alt text.`,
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
        `<div style="margin:14px 0;"><img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(alt)}" width="${clampedWidth}" style="display:block;width:100%;max-width:${clampedWidth}px;height:auto;border:0;border-radius:8px;" /></div>`
      );
      continue;
    }

    if (type === 'codeBlock' || type === 'code_block') {
      const codeText = children
        .map((child) =>
          isPlainRecord(child) && Array.isArray(child.children)
            ? extractInlinePlainText(child.children)
            : isPlainRecord(child) && typeof child.text === 'string'
              ? child.text
              : ''
        )
        .join('\n');
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="#0f172a" style="margin:14px 0;background-color:#0f172a;border-radius:8px;border-collapse:separate;">` +
          `<tr><td style="padding:14px 16px;"><pre style="margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;line-height:1.5;color:#f8fafc;white-space:pre-wrap;word-break:break-word;">${escapeHtml(codeText)}</pre></td></tr></table>`
      );
      continue;
    }

    if (type === 'table') {
      const rowsHtml = children
        .map((row) => {
          if (!isPlainRecord(row) || !Array.isArray(row.children)) return '';
          const cellsHtml = (row.children as readonly EmailPressJsonNode[])
            .map((cell) => {
              if (!isPlainRecord(cell)) return '';
              const isHeader =
                cell.type === 'tableHeaderCell' || cell.type === 'th';
              const tag = isHeader ? 'th' : 'td';
              const bg = isHeader ? '#f1f5f9' : '#ffffff';
              const cellInner = renderEmailBlocks(
                Array.isArray(cell.children)
                  ? (cell.children as readonly EmailPressJsonNode[])
                  : [],
                {
                  ...ctx,
                  availableWidthPx: Math.max(
                    120,
                    Math.floor(
                      ctx.availableWidthPx /
                        Math.max(1, (row.children as readonly unknown[]).length)
                    )
                  ),
                }
              );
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
          const inner = renderInlineHtml(li.children, {
            ...ctx,
            mode: 'email',
          });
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
  ctx: Readonly<{
    accentColor: string;
    allowHttpUrls: boolean;
    allowedLinkHosts?: readonly string[];
    allowedMediaHosts?: readonly string[];
    availableWidthPx: number;
    gutterPx: number;
    insideMsoConditional: boolean;
    textColor: string;
    warnings: EmailPressWarning[];
  }>,
  insideMso: boolean
): string {
  const children = Array.isArray(col.children)
    ? (col.children as readonly EmailPressJsonNode[])
    : [];
  const bento = isBentoCardStyle(col.bentoCard) ? col.bentoCard : undefined;
  const cardAccent = sanitizeCssColor(bento?.accentColor) ?? ctx.accentColor;
  const surface = getBentoSurfaceTokens(bento?.surface, cardAccent);
  const pad = bento ? getBentoPaddingPx(bento.padding) : 8;
  const radius = bento ? getBentoRadiusPx(bento.radius) : 0;
  const innerWidth = Math.max(MIN_COLUMN_WIDTH_PX, colWidthPx - pad * 2);

  const innerHtml = renderEmailBlocks(children, {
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

  const badgeClass =
    bento.surface === 'accent' || bento.surface === 'dark'
      ? ''
      : ' class="ep-badge-neutral"';
  const badgeHtml = bento.badge
    ? `<div style="margin:0 0 8px 0;"><span${badgeClass} style="display:inline-block;background-color:${surface.badgeBg};color:${surface.badgeColor};font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;padding:3px 8px;border-radius:999px;">${escapeHtml(bento.badge)}</span></div>`
    : '';

  return (
    `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="${surface.className}" bgcolor="${surface.bg}" style="height:100%;background-color:${surface.bg};border:1px solid ${surface.border};border-radius:${radius}px;border-collapse:separate;">` +
    `<tr><td style="padding:${pad}px;color:${surface.textColor};vertical-align:top;">${badgeHtml}${innerHtml}</td></tr></table>`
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
  const tier = options.tier ?? 'public';
  const tierOrder = options.tierOrder ?? DEFAULT_TIER_ORDER;
  const warnings: EmailPressWarning[] = [];

  const pruned: PruneForAudienceResult = options.prePruned
    ? (() => {
        if (hasUnprojectedAuthoredMarks(document)) {
          throw new EmailPressUnprojectedAuthoredError();
        }
        return {
          document: { children: document.children },
          stats: {
            paywallTruncated: false,
            strippedBlockCount: 0,
            strippedChannelBlockCount: 0,
            strippedFootnoteCount: 0,
            strippedMalformedAudienceCount: 0,
            strippedTierBlockCount: 0,
          },
        };
      })()
    : pruneForAudience(document, {
        channel: 'email',
        paywallBehavior: options.paywallBehavior ?? 'cta',
        tier,
        tierOrder,
      });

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
