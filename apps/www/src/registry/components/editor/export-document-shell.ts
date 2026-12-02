const PRINT_READY_TIMEOUT = 2000;
// Safari returns from print() before the dialog closes, so the frame must
// outlive the dialog; afterprint normally removes it much sooner.
const PRINT_CLEANUP_TIMEOUT = 60_000;

const ALWAYS_KEEP_LAYERS = new Set(['base', 'properties', 'theme']);
const ROOT_SELECTOR_RE =
  /^(?::root|:host|:scope|html|body|\*|\.dark(?:\s|$)|\[data-theme\b)/i;
const DYNAMIC_PSEUDOS = new Set([
  'active',
  'after',
  'backdrop',
  'before',
  'checked',
  'disabled',
  'enabled',
  'file-selector-button',
  'first-letter',
  'first-line',
  'focus',
  'focus-visible',
  'focus-within',
  'hover',
  'indeterminate',
  'marker',
  'open',
  'placeholder',
  'placeholder-shown',
  'popover-open',
  'selection',
  'target',
  'visited',
]);

export const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export const stripDarkClass = (className: string) =>
  className
    .split(/\s+/)
    .filter((token) => token && token !== 'dark')
    .join(' ');

export const absoluteCssUrls = (css: string, base: string) =>
  css.replaceAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, quote, raw) => {
    const trimmed = String(raw).trim();

    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://')
    ) {
      return match;
    }

    try {
      return `url(${quote}${new URL(trimmed, base).href}${quote})`;
    } catch {
      return match;
    }
  });

const splitSelectorList = (selectorText: string): string[] => {
  const selectors: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = '';

  for (let i = 0; i < selectorText.length; i += 1) {
    const ch = selectorText[i];

    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      const part = selectorText.slice(start, i).trim();

      if (part) selectors.push(part);
      start = i + 1;
    }
  }

  const tail = selectorText.slice(start).trim();

  if (tail) selectors.push(tail);

  return selectors;
};

const isDynamicPseudoName = (name: string) =>
  DYNAMIC_PSEUDOS.has(name) ||
  name.startsWith('-webkit-') ||
  name.startsWith('-moz-') ||
  name.startsWith('webkit-') ||
  name.startsWith('moz-');

const findMatchingParen = (text: string, openIndex: number): number => {
  let depth = 1;
  let i = openIndex + 1;
  let quote = '';

  while (i < text.length && depth > 0) {
    const ch = text[i];

    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = '';
    } else if (ch === '\\') {
      i += 1;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
    }
    i += 1;
  }

  return depth === 0 ? i - 1 : -1;
};

// Strips dynamic pseudo-classes/elements without touching escaped Tailwind
// class names (such as `\:hover` or `\:before`). Rewrites forgiving `:is(...)`
// and `:where(...)` lists so removing a standalone pseudo never produces an
// empty argument that silently returns `null` from `querySelector`.
const stripDynamicPseudos = (selector: string): string | null => {
  let out = '';
  let i = 0;
  let quote = '';

  while (i < selector.length) {
    const ch = selector[i];

    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < selector.length) {
        out += selector[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < selector.length) {
      out += ch + selector[i + 1];
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ':') {
      const isDouble = selector[i + 1] === ':';
      let j = i + (isDouble ? 2 : 1);
      const nameStart = j;

      while (j < selector.length && /[a-zA-Z0-9-]/.test(selector[j])) {
        j += 1;
      }

      const name = selector.slice(nameStart, j).toLowerCase();

      if (name === 'scope') return null;

      if (isDynamicPseudoName(name)) {
        if (selector[j] === '(') {
          const close = findMatchingParen(selector, j);

          if (close === -1) return null;
          j = close + 1;
        }
        i = j;
        continue;
      }

      if (
        !isDouble &&
        selector[j] === '(' &&
        (name === 'is' || name === 'where' || name === 'has' || name === 'not')
      ) {
        const close = findMatchingParen(selector, j);

        if (close === -1) return null;

        const innerRaw = selector.slice(j + 1, close);
        const parts = splitSelectorList(innerRaw);
        const rewritten: string[] = [];
        let sawEmpty = false;

        for (const part of parts) {
          const cleaned = stripDynamicPseudos(part);

          if (cleaned === null) return null;
          if (!cleaned || /[>+~]$/.test(cleaned)) {
            sawEmpty = true;
            if (name === 'is' || name === 'where') {
              rewritten.push('*');
            }
          } else {
            rewritten.push(cleaned);
          }
        }

        if (name === 'has' || name === 'not') {
          if (!sawEmpty && rewritten.length > 0) {
            out += `:${name}(${rewritten.join(', ')})`;
          }
        } else if (rewritten.length > 0) {
          out += `:${name}(${rewritten.join(', ')})`;
        }

        i = close + 1;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out.trim();
};

const isStyleRule = (rule: CSSRule): rule is CSSStyleRule =>
  'selectorText' in rule &&
  typeof (rule as { selectorText?: unknown }).selectorText === 'string';

const isGroupingRule = (
  rule: CSSRule
): rule is CSSRule & {
  conditionText?: string;
  cssRules: CSSRuleList;
  name?: string;
} => 'cssRules' in rule && (rule as { cssRules?: unknown }).cssRules != null;

const isKeyframesRule = (rule: CSSRule): rule is CSSKeyframesRule =>
  isGroupingRule(rule) &&
  rule.cssText.trimStart().toLowerCase().startsWith('@keyframes');

type CollectedKeyframe = Readonly<{
  cssText: string;
  name: string;
  wrappers: readonly string[];
}>;

const wrapCss = (cssText: string, wrappers: readonly string[]): string =>
  wrappers.reduceRight(
    (inner, prelude) => `${prelude} {\n${inner}\n}`,
    cssText
  );

const styleRuleMatchesDocument = (
  rule: CSSStyleRule,
  probeDoc: Document
): boolean => {
  const selectors = splitSelectorList(rule.selectorText);

  for (const selector of selectors) {
    if (!selector || ROOT_SELECTOR_RE.test(selector)) return true;

    const stripped = stripDynamicPseudos(selector);

    if (stripped === null || !stripped || /[>+~]$/.test(stripped)) return true;

    try {
      if (probeDoc.querySelector(stripped) !== null) return true;
    } catch {
      // Fail open on complex selectors so valid styling is never stripped.
      return true;
    }
  }

  return false;
};

const pruneRuleList = (
  rules: CSSRuleList,
  probeDoc: Document,
  keyframes: CollectedKeyframe[],
  keepAll: boolean,
  wrappers: readonly string[] = []
): string[] => {
  const kept: string[] = [];

  for (const rule of Array.from(rules)) {
    if (isKeyframesRule(rule)) {
      if (rule.name) {
        keyframes.push({
          cssText: rule.cssText,
          name: rule.name,
          wrappers,
        });
      }
      continue;
    }

    if (isStyleRule(rule)) {
      if (keepAll || styleRuleMatchesDocument(rule, probeDoc)) {
        kept.push(rule.cssText);
      }
      continue;
    }

    if (isGroupingRule(rule)) {
      const trimmed = rule.cssText.trimStart();
      const lower = trimmed.toLowerCase();

      if (lower.startsWith('@layer')) {
        const layerName = (rule.name ?? '').trim();
        const layerPrelude = layerName ? `@layer ${layerName}` : '@layer';

        if (keepAll || ALWAYS_KEEP_LAYERS.has(layerName)) {
          kept.push(rule.cssText);
        } else {
          const inner = pruneRuleList(
            rule.cssRules,
            probeDoc,
            keyframes,
            false,
            [...wrappers, layerPrelude]
          );

          if (inner.length > 0) {
            kept.push(`${layerPrelude} {\n${inner.join('\n')}\n}`);
          }
        }
        continue;
      }

      if (lower.startsWith('@scope')) {
        kept.push(rule.cssText);
        continue;
      }

      const braceIndex = trimmed.indexOf('{');

      if (braceIndex > 0) {
        const prelude = trimmed.slice(0, braceIndex).trim();
        const inner = pruneRuleList(
          rule.cssRules,
          probeDoc,
          keyframes,
          keepAll,
          [...wrappers, prelude]
        );

        if (inner.length > 0) {
          kept.push(`${prelude} {\n${inner.join('\n')}\n}`);
        }
        continue;
      }
    }

    kept.push(rule.cssText);
  }

  return kept;
};

const createProbeDocument = (
  ownerDocument: Document,
  options: Readonly<{ bodyClass?: string; html: string; isDark?: boolean }>
): Document | null => {
  const Parser = ownerDocument.defaultView?.DOMParser ?? globalThis.DOMParser;

  if (typeof Parser !== 'function') return null;

  const htmlClass = options.isDark ? ' class="dark"' : '';
  const bodyClass = options.bodyClass
    ? ` class="${escapeHtml(options.bodyClass)}"`
    : '';

  return new Parser().parseFromString(
    `<!DOCTYPE html><html lang="en"${htmlClass}><body${bodyClass}>${options.html}</body></html>`,
    'text/html'
  );
};

// Inline the app's own CSS so exported HTML and print frames render with the
// same styles without depending on deployment-specific stylesheet URLs. When
// `options.html` is provided, unused host-site style rules are pruned against
// the rendered fragment while preserving theme/base layers and matched rules.
export const readAppStyles = (
  ownerDocument: Document = document,
  options?: Readonly<{
    bodyClass?: string;
    html?: string;
    isDark?: boolean;
  }>
) => {
  const probeDoc =
    options?.html !== undefined
      ? createProbeDocument(ownerDocument, {
          bodyClass: options.bodyClass,
          html: options.html,
          isDark: options.isDark,
        })
      : null;

  if (!probeDoc) {
    return Array.from(ownerDocument.styleSheets, (sheet) => {
      try {
        const css = Array.from(sheet.cssRules, (rule) => rule.cssText).join(
          '\n'
        );

        if (!css.trim()) return '';

        const safeCss = absoluteCssUrls(
          css,
          sheet.href ?? ownerDocument.baseURI
        ).replaceAll(/<\/(style)/gi, '<\\/$1');

        return `<style>${safeCss}</style>`;
      } catch {
        // Cross-origin rules are unreadable; keep the app's link instead.
        return sheet.href
          ? `<link rel="stylesheet" href="${escapeHtml(sheet.href)}" />`
          : '';
      }
    })
      .filter(Boolean)
      .join('\n');
  }

  type SheetEntry =
    | Readonly<{
        base: string;
        kept: string[];
        keyframes: CollectedKeyframe[];
        kind: 'inline';
      }>
    | Readonly<{ href: string; kind: 'link' }>;

  const entries: SheetEntry[] = [];

  for (const sheet of Array.from(ownerDocument.styleSheets)) {
    try {
      const keyframes: CollectedKeyframe[] = [];
      const kept = pruneRuleList(sheet.cssRules, probeDoc, keyframes, false);

      entries.push({
        base: sheet.href ?? ownerDocument.baseURI,
        kept,
        keyframes,
        kind: 'inline',
      });
    } catch {
      if (sheet.href) {
        entries.push({ href: sheet.href, kind: 'link' });
      }
    }
  }

  const allKeptCss = entries
    .flatMap((entry) => (entry.kind === 'inline' ? entry.kept : []))
    .join('\n');
  const htmlHaystack = options?.html ?? '';

  return entries
    .map((entry) => {
      if (entry.kind === 'link') {
        return `<link rel="stylesheet" href="${escapeHtml(entry.href)}" />`;
      }

      const usedKeyframes = entry.keyframes
        .filter(
          (kf) => allKeptCss.includes(kf.name) || htmlHaystack.includes(kf.name)
        )
        .map((kf) => wrapCss(kf.cssText, kf.wrappers));
      const css = [...entry.kept, ...usedKeyframes].join('\n');

      if (!css.trim()) return '';

      const safeCss = absoluteCssUrls(css, entry.base).replaceAll(
        /<\/(style)/gi,
        '<\\/$1'
      );

      return `<style>${safeCss}</style>`;
    })
    .filter(Boolean)
    .join('\n');
};

const waitAtMost = (ms: number, ...tasks: Array<Promise<unknown>>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
};

const waitForPrintResources = (doc: Document, timeoutMs: number) => {
  const fontsReady =
    doc.fonts && typeof doc.fonts.ready?.then === 'function'
      ? doc.fonts.ready.then(() => {}).catch(() => {})
      : Promise.resolve();

  const htmlImages = Array.from(doc.querySelectorAll('img'), (image) => {
    if (typeof image.decode === 'function') {
      return image.decode().catch(() => {});
    }
    if (image.complete) return Promise.resolve();

    return new Promise<void>((resolve) => {
      image.addEventListener('load', () => resolve(), { once: true });
      image.addEventListener('error', () => resolve(), { once: true });
    });
  });

  // Skip inline data: SVG <image> elements (already decoded before load) and
  // wait on external SVG images only via a fresh Image preloader.
  const ImageCtor = doc.defaultView?.Image ?? globalThis.Image;
  const svgImages =
    typeof ImageCtor === 'function'
      ? Array.from(doc.querySelectorAll('svg image')).flatMap((img) => {
          const href =
            img.getAttribute('href') ??
            img.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
            '';

          if (!href || href.startsWith('data:')) return [];

          return [
            new Promise<void>((resolve) => {
              const probe = new ImageCtor();

              probe.addEventListener('load', () => resolve(), { once: true });
              probe.addEventListener('error', () => resolve(), { once: true });
              probe.src = href;
              if (probe.complete) resolve();
            }),
          ];
        })
      : [];

  return waitAtMost(timeoutMs, fontsReady, ...htmlImages, ...svgImages);
};

export async function printHtmlDocument(
  html: string,
  options: Readonly<{
    cleanupTimeoutMs?: number;
    isCancelled?: () => boolean;
    onCleanup?: () => void;
    onFrameReady?: (remove: () => void) => void;
    ownerDocument?: Document;
    readyTimeoutMs?: number;
    strictLoad?: boolean;
  }> = {}
): Promise<boolean> {
  const document = options.ownerDocument ?? globalThis.document;
  const readyTimeoutMs = options.readyTimeoutMs ?? PRINT_READY_TIMEOUT;
  const cleanupTimeoutMs = options.cleanupTimeoutMs ?? PRINT_CLEANUP_TIMEOUT;
  const frame = document.createElement('iframe');

  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.tabIndex = -1;
  frame.style.cssText =
    'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';

  let didLoad = false;
  const loaded = new Promise<void>((resolve) => {
    frame.addEventListener(
      'load',
      () => {
        didLoad = true;
        resolve();
      },
      { once: true }
    );
  });

  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    clearTimeout(timer);
    frame.remove();
    options.onCleanup?.();
  };
  const timer = setTimeout(remove, cleanupTimeoutMs);

  options.onFrameReady?.(remove);
  frame.srcdoc = html;
  document.body.append(frame);

  try {
    await waitAtMost(readyTimeoutMs, loaded);
    if (options.isCancelled?.() || !frame.isConnected) {
      remove();

      return false;
    }
    if (options.strictLoad && !didLoad) {
      throw new Error('The print frame did not finish loading.');
    }

    const frameWindow = frame.contentWindow;
    const frameDocument = frame.contentDocument;

    if (!frameWindow || !frameDocument) {
      if (options.strictLoad) {
        throw new Error('The print frame has no document.');
      }
      remove();

      return false;
    }

    await waitForPrintResources(frameDocument, readyTimeoutMs);
    if (options.isCancelled?.() || !frame.isConnected) {
      remove();

      return false;
    }

    frameWindow.addEventListener('afterprint', remove, { once: true });
    frameWindow.focus();
    frameWindow.print();

    return true;
  } catch (error) {
    remove();
    throw error;
  }
}
