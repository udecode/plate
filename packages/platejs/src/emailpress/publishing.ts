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
  extractNodePlainText,
  derivePreheader,
  codeTextOf,
} from './email-content';
import { renderStaticEmailHtml } from './email-html';
import {
  type EmailPressJsonNode,
  type EmailPressWarning,
  escapeHtml,
  sanitizeEmailUrl,
  type EmailPressDocument,
  type CompileWebHtmlOptions,
  type CompiledWebHtmlResult,
  sanitizeCssColor,
  sanitizeEmailHeader,
  utf8ByteLength,
  type CompileRssHtmlOptions,
  type CompiledRssHtmlResult,
  escapeXml,
  escapeCdata,
  type CompileEmailPressIssueOptions,
  type CompiledEmailPressIssue,
  type BentoCardStyle,
} from './email-model';

const badgeOf = (bento: BentoCardStyle | undefined): string =>
  bento?.badge ? `<div class="ep-badge">${escapeHtml(bento.badge)}</div>` : '';
const buttonOf = ({ label, url }: Readonly<{ label: string; url: string }>) =>
  `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="ep-web-btn">${escapeHtml(label)}</a>`;

function renderSemanticBlocks(
  nodes: readonly EmailPressJsonNode[],
  ctx: BlockContext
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

    const list = listAt(nodes, i);
    if (list) {
      const { items, kind } = list;
      i += items.length;
      const isTask = kind === 'task';
      const tag = kind === 'numbered' ? 'ol' : 'ul';
      const itemsHtml = items.map((item) => {
        const checkbox = item.checked ? '&#9745; ' : '&#9744; ';
        return `<li>${isTask ? checkbox : ''}${renderInlineHtml(childrenOf(item), ctx)}</li>`;
      });
      parts.push(
        isTask
          ? `<${tag} style="list-style:none;padding-left:0;">${itemsHtml.join('')}</${tag}>`
          : `<${tag}>${itemsHtml.join('')}</${tag}>`
      );
      continue;
    }

    i += 1;

    const headingLevel = getHeadingLevel(node);
    if (headingLevel !== null) {
      parts.push(
        `<h${headingLevel}>${renderInlineHtml(children, ctx)}</h${headingLevel}>`
      );
      continue;
    }

    if (type === 'paragraph' || type === 'p') {
      parts.push(`<p>${renderInlineHtml(children, ctx)}</p>`);
      continue;
    }

    if (type === 'horizontalRule' || type === 'hr') {
      parts.push('<hr />');
      continue;
    }

    if (type === 'blockquote') {
      parts.push(
        `<blockquote>${renderSemanticBlocks(children, ctx)}</blockquote>`
      );
      continue;
    }

    if (type === 'callout') {
      const bento = bentoOf(node);
      const surface = bento?.surface ?? 'subtle';
      parts.push(
        `<aside class="ep-web-card ep-web-card-${surface}">${badgeOf(bento)}${renderSemanticBlocks(children, ctx)}</aside>`
      );
      continue;
    }

    if (type === 'columnGroup') {
      const cols = children.filter(
        (child) => isPlainRecord(child) && child.type === 'column'
      );
      if (cols.length === 0) continue;
      const colHtml = cols
        .map((col) => {
          const w =
            typeof col.width === 'number' &&
            Number.isFinite(col.width) &&
            col.width > 0
              ? col.width
              : 1;
          const bento = bentoOf(col);
          const surfaceClass = bento
            ? ` ep-web-card ep-web-card-${bento.surface ?? 'default'}`
            : '';
          return `<div class="ep-web-col${surfaceClass}" style="flex:${w} 1 0%;">${badgeOf(bento)}${renderSemanticBlocks(childrenOf(col), ctx)}</div>`;
        })
        .join('');
      parts.push(`<div class="ep-web-bento">${colHtml}</div>`);
      continue;
    }

    if (type === 'ctaButton') {
      const cta = ctaOf(node, ctx);
      if (!cta) continue;
      const align =
        node.align === 'left' || node.align === 'right' ? node.align : 'center';
      parts.push(
        `<p class="ep-web-cta" style="text-align:${align};">${buttonOf(cta)}</p>`
      );
      continue;
    }

    if (type === 'paywall' && node.locked) {
      const { body, heading, label, url } = paywallOf(node, ctx);
      const ctaHtml = url ? buttonOf({ label, url }) : '';
      parts.push(
        `<section class="ep-web-paywall"><h3>${escapeHtml(heading)}</h3><p>${escapeHtml(body)}</p>${ctaHtml}</section>`
      );
      continue;
    }

    if (type === 'image' || type === 'img') {
      const image = imageOf(node, ctx);
      if (!image) continue;
      parts.push(
        `<figure><img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.alt)}" loading="lazy" /></figure>`
      );
      continue;
    }

    if (type === 'codeBlock' || type === 'code_block') {
      parts.push(`<pre><code>${escapeHtml(codeTextOf(children))}</code></pre>`);
      continue;
    }

    if (type === 'table') {
      const rows = children
        .map((row) => {
          if (!isPlainRecord(row) || !Array.isArray(row.children)) return '';
          const cells = childrenOf(row)
            .map((cell) => {
              if (!isPlainRecord(cell)) return '';
              const tag =
                cell.type === 'tableHeaderCell' || cell.type === 'th'
                  ? 'th'
                  : 'td';
              return `<${tag}>${renderSemanticBlocks(childrenOf(cell), ctx)}</${tag}>`;
            })
            .join('');
          return `<tr>${cells}</tr>`;
        })
        .join('');
      parts.push(`<table>${rows}</table>`);
      continue;
    }

    if (type === 'ul' || type === 'ol') {
      const lis = children
        .map((li) =>
          isPlainRecord(li) && Array.isArray(li.children)
            ? `<li>${renderInlineHtml(li.children, ctx)}</li>`
            : ''
        )
        .join('');
      parts.push(`<${type}>${lis}</${type}>`);
      continue;
    }

    if (type === 'footnoteDefinition') {
      const ref = typeof node.ref === 'string' ? node.ref : '';
      const safeRef = escapeHtml(ref);
      parts.push(
        `<div id="fn-${safeRef}" class="ep-web-footnote"><strong>[${safeRef}]</strong> ${renderSemanticBlocks(children, ctx)}</div>`
      );
      continue;
    }

    if (children.length > 0) {
      parts.push(renderSemanticBlocks(children, ctx));
    }
  }

  return parts.join('');
}

/**
 * Compiles a Plate document into a standalone, responsive, dark-mode-aware
 * semantic HTML5 article with audience/paywall pruning and plain-text output.
 */
export function compileWebHtml(
  document: EmailPressDocument,
  options: CompileWebHtmlOptions = {}
): CompiledWebHtmlResult {
  const warnings: EmailPressWarning[] = [];
  const pruned = documentFor('web', document, options);

  const accentColor = sanitizeCssColor(options.accentColor) ?? '#2563eb';
  const allowHttpUrls = options.allowHttpUrls ?? true;
  const bodyHtml = renderSemanticBlocks(pruned.document.children, {
    accentColor,
    allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    warnings,
  });

  const safeCanonical = options.canonicalUrl
    ? sanitizeEmailUrl(options.canonicalUrl, {
        allowHttp: allowHttpUrls,
        allowMailto: false,
        allowedHosts: options.allowedLinkHosts,
      })
    : null;
  const title = sanitizeEmailHeader(options.title ?? 'Newsletter Issue', {
    maxLength: 200,
  });

  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />` +
    `<meta name="viewport" content="width=device-width,initial-scale=1" />` +
    `<title>${escapeHtml(title)}</title>${
      safeCanonical
        ? `<link rel="canonical" href="${escapeHtml(safeCanonical)}" />`
        : ''
    }<style>` +
    `:root{color-scheme:light dark;--ep-accent:${accentColor};--ep-accent-surface:#eff6ff;--ep-accent-border:#93c5fd;--ep-bg:#ffffff;--ep-fg:#0f172a;--ep-muted:#475569;--ep-surface:#f8fafc;--ep-border:#e2e8f0;}` +
    `@media (prefers-color-scheme:dark){:root{--ep-accent-surface:#172554;--ep-accent-border:#3b82f6;--ep-bg:#0b1120;--ep-fg:#f8fafc;--ep-muted:#94a3b8;--ep-surface:#1e293b;--ep-border:#334155;}}` +
    `body{margin:0;padding:32px 16px;background:var(--ep-bg);color:var(--ep-fg);font-family:system-ui,-apple-system,sans-serif;line-height:1.65;}` +
    `.ep-article{max-width:740px;margin:0 auto;}` +
    `.ep-article h2{margin:36px 0 10px;}` +
    `.ep-article h2+p{margin-top:0;}` +
    `.ep-web-bento{display:flex;gap:16px;margin:20px 0;flex-wrap:wrap;}` +
    `.ep-web-col{min-width:220px;box-sizing:border-box;}` +
    `.ep-web-card{padding:18px;border-radius:12px;border:1px solid var(--ep-border);background:var(--ep-surface);}` +
    `.ep-web-card h1,.ep-web-card h2,.ep-web-card h3{margin:8px 0 8px;}` +
    `.ep-web-card>:last-child{margin-bottom:0;}` +
    `.ep-web-card-accent{background:var(--ep-accent-surface);border-color:var(--ep-accent-border);}` +
    `.ep-web-card-accent .ep-badge{background:var(--ep-accent);color:#ffffff;}` +
    `.ep-web-card-dark{background:#0f172a;color:#f8fafc;border-color:#1e293b;}` +
    `.ep-badge{display:inline-block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;padding:2px 8px;border-radius:999px;background:var(--ep-border);margin-bottom:8px;}` +
    `.ep-web-btn{display:inline-block;padding:10px 20px;border-radius:8px;background:var(--ep-accent);color:#ffffff;text-decoration:none;font-weight:600;}` +
    `.ep-web-paywall{margin:24px 0;padding:24px;border-radius:12px;border:1px solid var(--ep-border);background:var(--ep-surface);text-align:center;}` +
    `.ep-web-footnote{display:flex;align-items:baseline;gap:8px;margin-top:8px;font-size:13px;line-height:1.5;color:var(--ep-muted);}` +
    `.ep-web-footnote strong{flex-shrink:0;}` +
    `.ep-web-footnote p{margin:0;}` +
    `:not(.ep-web-footnote)+.ep-web-footnote{margin-top:28px;padding-top:16px;border-top:1px solid var(--ep-border);}` +
    `img{max-width:100%;height:auto;border-radius:8px;}pre{padding:16px;border-radius:8px;background:#0f172a;color:#f8fafc;overflow:auto;}` +
    `table{width:100%;border-collapse:collapse;margin:16px 0;}th,td{border:1px solid var(--ep-border);padding:8px 10px;text-align:left;}` +
    `</style></head><body><article class="ep-article">${bodyHtml}</article></body></html>`;

  return {
    byteLength: utf8ByteLength(html),
    document: pruned.document,
    html,
    stats: pruned.stats,
    text: extractNodePlainText(pruned.document.children, {
      allowHttp: allowHttpUrls,
      allowedLinkHosts: options.allowedLinkHosts,
    }),
    warnings,
  };
}

/**
 * Compiles a Plate document into RSS semantic HTML and a CDATA-escaped
 * `<item>` XML fragment after audience and paywall pruning.
 */
export function compileRssHtml(
  document: EmailPressDocument,
  options: CompileRssHtmlOptions = {}
): CompiledRssHtmlResult {
  const warnings: EmailPressWarning[] = [];
  const pruned = documentFor('rss', document, options);

  const allowHttpUrls = options.allowHttpUrls ?? true;
  const html = renderSemanticBlocks(pruned.document.children, {
    accentColor: '#2563eb',
    allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    warnings,
  });
  const text = extractNodePlainText(pruned.document.children, {
    allowHttp: allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
  });

  const rawTitle = sanitizeEmailHeader(options.title ?? 'Newsletter Issue', {
    maxLength: 200,
  });
  const title = escapeXml(rawTitle);
  const safeLink = options.link
    ? sanitizeEmailUrl(options.link, {
        allowHttp: allowHttpUrls,
        allowMailto: false,
        allowedHosts: options.allowedLinkHosts,
      })
    : null;
  const rawGuid = sanitizeEmailHeader(options.guid ?? safeLink ?? rawTitle, {
    maxLength: 240,
  });
  const guid = escapeXml(rawGuid);
  const pubDate = escapeXml(
    sanitizeEmailHeader(options.pubDate ?? new Date(0).toUTCString(), {
      maxLength: 80,
    })
  );
  const description = escapeXml(
    derivePreheader(pruned.document.children, undefined)
  );
  const itemXml =
    `<item>` +
    `<title>${title}</title>${
      safeLink ? `<link>${escapeXml(safeLink)}</link>` : ''
    }<guid isPermaLink="${safeLink && guid === escapeXml(safeLink) ? 'true' : 'false'}">${guid}</guid>` +
    `<pubDate>${pubDate}</pubDate>` +
    `<description>${description}</description>` +
    `<content:encoded><![CDATA[${escapeCdata(html)}]]></content:encoded>` +
    `</item>`;

  return {
    byteLength: utf8ByteLength(html),
    document: pruned.document,
    html,
    itemXml,
    stats: pruned.stats,
    text,
    warnings,
  };
}

/**
 * Compiles a single Plate newsletter document into web, static email, and RSS
 * outputs for the requested subscriber tier and aggregates all warnings.
 */
export function compileEmailPressIssue(
  document: EmailPressDocument,
  options: CompileEmailPressIssueOptions = {}
): CompiledEmailPressIssue {
  const tier = options.tier ?? 'public';
  const web = compileWebHtml(document, {
    accentColor: options.accentColor,
    allowHttpUrls: options.allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    canonicalUrl: options.canonicalUrl,
    paywallBehavior: options.paywallBehavior,
    publicationName: options.publicationName,
    tier,
    tierOrder: options.tierOrder,
    title: options.title ?? options.subject,
  });

  const email = renderStaticEmailHtml(document, {
    accentColor: options.accentColor,
    allowHttpUrls: options.allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    containerWidthPx: options.containerWidthPx,
    footerAddress: options.footerAddress,
    fromName: options.fromName,
    gutterPx: options.gutterPx,
    lang: options.lang,
    paywallBehavior: options.paywallBehavior,
    preheader: options.preheader,
    publicationName: options.publicationName,
    rejectCrlfHeaders: options.rejectCrlfHeaders,
    replyTo: options.replyTo,
    subject: options.subject ?? options.title,
    tier,
    tierOrder: options.tierOrder,
    unsubscribeMailto: options.unsubscribeMailto,
    unsubscribeUrl: options.unsubscribeUrl,
    viewInBrowserUrl: options.viewInBrowserUrl ?? options.canonicalUrl,
  });

  const rss = compileRssHtml(document, {
    allowHttpUrls: options.allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    guid: options.guid,
    link: options.canonicalUrl,
    paywallBehavior: options.paywallBehavior,
    pubDate: options.pubDate,
    tier,
    tierOrder: options.tierOrder,
    title: options.title ?? options.subject,
  });

  return {
    email,
    rss,
    tier,
    warnings: [...web.warnings, ...email.warnings, ...rss.warnings],
    web,
  };
}
