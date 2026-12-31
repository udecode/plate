import { isObj } from '../core/plugin-utils';
import { resolveTextParseLimits } from '../interchange/conversion-laws';
import {
  getDomPlainText,
  getHtmlByteLength,
  real,
  restoreAppleConvertedSpaces,
  withinDomParseLimits,
} from './engine/dom';
import { sanitizeHtmlDom, unsafeContentDiagnostic } from './policy';
import { inlineHtmlDocumentStyleRules } from './style';
import type * as T from './types';

export type HtmlKind = 'document' | 'slice';
export type HtmlTreeReader = (
  source: string,
  kind: HtmlKind,
  options: Readonly<{ limits: T.HtmlParseLimits; recovery: boolean }>
) => Readonly<{
  document: Document;
  locate?: (element: Element) => T.HtmlSourceLocation | null;
  recovery?: readonly T.HtmlWarningDiagnostic[];
  trustedDom?: boolean;
}>;
type HtmlRoot =
  | Readonly<{
      diagnostics: readonly [T.HtmlErrorDiagnostic, ...T.HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      diagnostics: T.HtmlDiagnostic[];
      ok: true;
      root: Element | null;
      sanitize: () => void;
    }>;

const BARE_TABLE = /^\s*<(?:tr|td|th|thead|tbody|tfoot)\b/i;

export class HtmlLimitError extends Error {
  readonly diagnostic: T.HtmlErrorDiagnostic;
  constructor(limit: keyof T.HtmlParseLimits, maximum: number, actual: number) {
    super(`HTML ${limit} limit ${maximum} was exceeded by ${actual}.`);
    this.name = 'HtmlLimitError';
    this.diagnostic = {
      actual,
      code: 'html-limit-exceeded',
      limit,
      maximum,
      message: this.message,
      severity: 'error',
    };
  }
}

export const sourceLocation = (
  source: string,
  start: number,
  end: number,
  tag?: string
): T.HtmlSourceLocation => ({
  endCodeUnit: end,
  excerpt: source
    .slice(start, Math.min(end, start + 160))
    .replace(/[\uD800-\uDBFF]$/, ''),
  kind: 'source',
  startCodeUnit: start,
  ...(tag && { tag }),
});

const without = (
  lead: string,
  place: T.HtmlSourceLocation
): T.HtmlSourceLocation =>
  place.kind === 'source' && lead
    ? {
        ...place,
        endCodeUnit: Math.max(0, place.endCodeUnit - lead.length),
        startCodeUnit: Math.max(0, place.startCodeUnit - lead.length),
      }
    : place;

const bodyOf = (page: Document): Element => {
  const own = page.body as Element | null;
  if (own?.localName === 'body') {
    return own;
  }
  const made = page.createElement('body');
  if (own) {
    while (own.firstChild) {
      made.append(own.firstChild);
    }
    own.replaceWith(made);
  } else {
    page.documentElement.append(made);
  }
  return made;
};

/** Parses HTML with limit enforcement, lone-surrogate replacement, style inlining, and DOM sanitization. */
export const readHtmlRoot = (
  given: string,
  kind: HtmlKind,
  options: Readonly<{
    admitsMathml: boolean;
    allowUploadBlobs: boolean;
    limits?: Partial<T.HtmlParseLimits>;
    lossPolicy: 'allow' | 'reject';
    plainText?: string;
    read: HtmlTreeReader;
    recovery: boolean;
    skipMaxBytes: boolean;
  }>
): HtmlRoot => {
  const { lossPolicy, read, recovery } = options;
  const limits = resolveTextParseLimits('HTML', options.limits);
  const diagnostics: T.HtmlDiagnostic[] = [];
  const fail = (error: T.HtmlErrorDiagnostic): HtmlRoot => ({
    diagnostics: [error, ...diagnostics],
    ok: false,
  });
  if (!options.skipMaxBytes) {
    const bytes = getHtmlByteLength(given);
    if (bytes > limits.maxBytes) {
      return fail(
        new HtmlLimitError('maxBytes', limits.maxBytes, bytes).diagnostic
      );
    }
  }
  const source = given.toWellFormed();
  if (source !== given) {
    let at = 0;
    while (given[at] === source[at]) {
      at += 1;
    }
    const malformed = {
      code: 'html-malformed-text',
      impact: 'lossy',
      message: 'HTML has a lone UTF-16 surrogate, which U+FFFD replaces.',
      source: sourceLocation(source, at, at + 1),
    } as const;
    if (lossPolicy === 'reject') {
      return fail({ ...malformed, severity: 'error' });
    }
    diagnostics.push({ ...malformed, severity: 'warning' });
  }
  const lead = kind === 'document' && BARE_TABLE.test(source) ? '<table>' : '';
  try {
    const tree = read(lead + source, kind, { limits, recovery });
    const page = real(tree.document);
    const [body, html, isPage] = [
      bodyOf(page),
      page.documentElement,
      kind === 'document',
    ];
    const trustedDom: boolean | 'no-form' =
      tree.trustedDom === true
        ? /<form\b/i.test(source)
          ? true
          : 'no-form'
        : false;
    withinDomParseLimits(
      [isPage ? tree.document : body],
      limits.maxNodes,
      limits.maxDepth,
      (limit, actual) => {
        throw new HtmlLimitError(limit, limits[limit], actual);
      },
      trustedDom
    );
    if (/<style\b/i.test(source)) {
      inlineHtmlDocumentStyleRules(isPage ? tree.document : body, limits, {
        removeStyleNodes: false,
      });
    }
    const sanitize = (root: Element, isTrusted: boolean | 'no-form' = false) =>
      sanitizeHtmlDom(
        root,
        (el, removal, path) => {
          const place = tree.locate?.(el) ?? {
            kind: 'tree',
            path,
            tag: el.localName.toLowerCase(),
          };
          diagnostics.push(
            unsafeContentDiagnostic(
              removal,
              { source: without(lead, place) },
              lossPolicy
            )
          );
        },
        {
          admitsMathml: options.admitsMathml,
          allowUploadBlobs: options.allowUploadBlobs,
          base: body,
          trustedDom: isTrusted,
        }
      );
    sanitize(isPage ? html : body, trustedDom);
    for (const d of tree.recovery ?? []) {
      const { source: place } = d as { source?: T.HtmlSourceLocation };
      diagnostics.push(place ? { ...d, source: without(lead, place) } : d);
    }
    let content = body;
    if (isPage && /data-editor/i.test(source)) {
      const roots = [...html.querySelectorAll('[data-editor="true"]')];
      if (html.getAttribute('data-editor') === 'true') {
        roots.unshift(body);
        const styles = [html, body].flatMap(
          (el) => el.getAttribute('style') ?? []
        );
        if (styles.length) {
          body.setAttribute('style', styles.join('; '));
        }
      }
      if (roots.length > 1) {
        return fail({
          code: 'html-multiple-editor-roots',
          count: roots.length,
          message: `HTML contains ${roots.length} elements marked data-editor="true".`,
          severity: 'error',
        });
      }
      content = roots[0] ?? body;
    }
    if (options.plainText && getDomPlainText(content) === options.plainText) {
      return { diagnostics, ok: true, root: null, sanitize: () => {} };
    }
    const style = content.getAttribute('style');
    if (content !== body) {
      const kids = Array.from(content.childNodes);
      body.replaceChildren(...kids);
    }
    if (body.hasAttributes()) {
      for (const name of body.getAttributeNames()) {
        body.removeAttribute(name);
      }
    }
    if (style) {
      body.setAttribute('style', style);
    }
    if (kind === 'slice') {
      restoreAppleConvertedSpaces(body, source);
    }
    return {
      diagnostics,
      ok: true,
      root: body,
      sanitize: () => sanitize(body),
    };
  } catch (error) {
    if (error instanceof HtmlLimitError) {
      return fail(error.diagnostic);
    }
    return fail({
      code: 'html-invalid-source',
      message: error instanceof Error ? error.message : 'HTML parsing failed.',
      reason: 'parser-failure',
      severity: 'error',
    });
  }
};

const NOTION_BLK = /^(?:BLOCKQUOTE|DETAILS|DIV|H[1-6]|HR|OL|P|PRE|TABLE|UL)$/;

/** Rewrites Notion toggle list items into `<details><summary>` using Notion's clipboard JSON. */
export function prepareNotionClipboardHtml(
  root: Element,
  snapshot: Pick<DataTransfer, 'getData' | 'types'>
) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshot.getData('text/_notion-blocks-v3-production'));
  } catch {
    return;
  }
  if (!isObj(parsed) || !Array.isArray(parsed.blocks)) return;
  const norm = (v: string) => v.replace(/\s+/g, ' ').trim();
  const descs: Array<[string, string]> = [];
  let visited = 0;
  const walk = (
    map: Record<string, unknown>,
    id: string,
    seen: Set<string>
  ) => {
    if (seen.has(id) || (visited += 1) > 10_000) return;
    seen.add(id);
    let cur: unknown = map[id];
    for (
      let d = 0;
      d < 3 && isObj(cur) && typeof cur.type !== 'string';
      d += 1
    ) {
      cur = cur.value;
    }
    if (!isObj(cur) || typeof cur.type !== 'string') return;
    if (/^(?:toggle|to_do|bulleted_list)$/.test(cur.type)) {
      const tp = isObj(cur.properties) ? cur.properties.title : null;
      const title = Array.isArray(tp)
        ? tp
            .map((s) =>
              Array.isArray(s) && typeof s[0] === 'string' ? s[0] : ''
            )
            .join('')
        : '';
      descs.push([cur.type, norm(title)]);
    }
    for (const c of Array.isArray(cur.content) ? cur.content : []) {
      if (typeof c === 'string') walk(map, c, seen);
    }
  };
  for (const e of parsed.blocks) {
    if (
      isObj(e) &&
      typeof e.blockId === 'string' &&
      isObj(e.blockSubtree) &&
      isObj(e.blockSubtree.block)
    ) {
      walk(e.blockSubtree.block, e.blockId, new Set());
    }
  }
  const items = descs.some(([k]) => k === 'toggle')
    ? [...real(root).querySelectorAll('ul > li')]
    : [];
  const doc = items.length ? real(root).ownerDocument : null;
  if (!doc) return;
  const rDoc = real(doc);
  const toggles: Element[] = [];
  for (let i = 0, li = 0; i < descs.length && li < items.length; i += 1) {
    const [kind, title] = descs[i];
    const [s, e] =
      descs.length === items.length
        ? [i, i + 1]
        : [li, Math.min(items.length, li + 4)];
    for (let c = s; c < e; c += 1) {
      const kids = [...real(items[c]).childNodes];
      const first = kids.find(
        (k) => real(k).nodeType !== 3 || real(k).textContent?.trim()
      );
      let t =
        first &&
        real(first).nodeType === 1 &&
        real(first as Element).tagName === 'P'
          ? norm(real(first).textContent ?? '')
          : '';
      if (!t && first) {
        for (const k of kids) {
          if (
            real(k).nodeType === 1 &&
            NOTION_BLK.test(real(k as Element).tagName)
          ) {
            break;
          }
          t += real(k).textContent ?? '';
        }
        t = norm(t);
      }
      if (
        (kind === 'to_do' ? t.replace(/^\[[ xX]\]\s*/, '') : t) === title ||
        /[‣⁍]/.test(title)
      ) {
        if (kind === 'toggle') toggles.push(items[c]);
        li = c + 1;
        break;
      }
    }
  }
  for (const item of toggles.reverse()) {
    const rItem = real(item);
    const ul = rItem.parentElement;
    if (!ul || real(ul).tagName !== 'UL') continue;
    const rUl = real(ul);
    const [det, sum] = [
      rDoc.createElement('details'),
      rDoc.createElement('summary'),
    ];
    const kids = [...rItem.childNodes];
    const first = kids.find(
      (c) => real(c).nodeType !== 3 || real(c).textContent?.trim()
    );
    if (
      first &&
      real(first).nodeType === 1 &&
      real(first as Element).tagName === 'P'
    ) {
      sum.append(...real(first).childNodes);
      real(first as Element).remove();
      det.append(sum, ...rItem.childNodes);
    } else {
      let blk = false;
      for (const c of kids) {
        if (
          !blk &&
          real(c).nodeType === 1 &&
          NOTION_BLK.test(real(c as Element).tagName)
        ) {
          blk = true;
        }
        (blk ? det : sum).append(c);
      }
      if (sum.lastChild && real(sum.lastChild).nodeType === 3) {
        sum.lastChild.textContent = (
          real(sum.lastChild).textContent ?? ''
        ).replace(/[\r\n]+$/, '');
      }
      det.prepend(sum);
    }
    const lis = [...rUl.children].filter((c) => real(c).tagName === 'LI');
    const idx = lis.indexOf(item);
    const after = lis.slice(idx + 1);
    if (!idx && !after.length) rUl.replaceWith(det);
    else {
      rItem.remove();
      if (idx && after.length) {
        const aUl = rUl.cloneNode(false) as Element;
        aUl.removeAttribute('id');
        aUl.append(...after);
        rUl.after(det, aUl);
      } else if (idx) rUl.after(det);
      else rUl.before(det);
    }
  }
}
