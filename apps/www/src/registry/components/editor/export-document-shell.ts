const PRINT_READY_TIMEOUT = 2000;
// Safari returns from print() before the dialog closes, so the frame must
// outlive the dialog; afterprint normally removes it much sooner.
const PRINT_CLEANUP_TIMEOUT = 60_000;

const ALWAYS_KEEP_LAYERS = new Set(['base', 'properties', 'theme']);
const ROOT_SELECTOR_RE =
  /^(?::root|:host|html|body|\*|\.dark(?:\s|$)|\[data-theme\b)/i;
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

const stripDynamicPseudos = (selector: string): string => {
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

      if (
        DYNAMIC_PSEUDOS.has(name) ||
        name.startsWith('-webkit-') ||
        name.startsWith('-moz-') ||
        name.startsWith('webkit-') ||
        name.startsWith('moz-')
      ) {
        if (selector[j] === '(') {
          let depth = 1;

          j += 1;
          while (j < selector.length && depth > 0) {
            if (selector[j] === '(') depth += 1;
            else if (selector[j] === ')') depth -= 1;
            j += 1;
          }
        }
        i = j;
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

const styleRuleMatchesDocument = (
  rule: CSSStyleRule,
  probeDoc: Document
): boolean => {
  const selectors = splitSelectorList(rule.selectorText);

  for (const selector of selectors) {
    if (!selector || ROOT_SELECTOR_RE.test(selector)) return true;

    const stripped = stripDynamicPseudos(selector);

    if (!stripped || /[>+~]$/.test(stripped)) return true;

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
  keyframes: CSSKeyframesRule[],
  keepAll: boolean
): string[] => {
  const kept: string[] = [];

  for (const rule of Array.from(rules)) {
    if (isKeyframesRule(rule)) {
      keyframes.push(rule);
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

        if (keepAll || ALWAYS_KEEP_LAYERS.has(layerName)) {
          kept.push(rule.cssText);
        } else {
          const inner = pruneRuleList(
            rule.cssRules,
            probeDoc,
            keyframes,
            false
          );

          if (inner.length > 0) {
            kept.push(
              layerName
                ? `@layer ${layerName} {\n${inner.join('\n')}\n}`
                : `@layer {\n${inner.join('\n')}\n}`
            );
          }
        }
        continue;
      }

      const braceIndex = trimmed.indexOf('{');

      if (braceIndex > 0) {
        const prelude = trimmed.slice(0, braceIndex).trim();
        const inner = pruneRuleList(
          rule.cssRules,
          probeDoc,
          keyframes,
          keepAll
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

  return Array.from(ownerDocument.styleSheets, (sheet) => {
    try {
      let css: string;

      if (probeDoc) {
        const keyframes: CSSKeyframesRule[] = [];
        const kept = pruneRuleList(sheet.cssRules, probeDoc, keyframes, false);
        const baseCss = kept.join('\n');
        const usedKeyframes = keyframes
          .filter(
            (kf) =>
              kf.name &&
              (baseCss.includes(kf.name) || options?.html?.includes(kf.name))
          )
          .map((kf) => kf.cssText);

        css = [...kept, ...usedKeyframes].join('\n');
      } else {
        css = Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n');
      }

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
};

const waitAtMost = (ms: number, ...tasks: Array<Promise<unknown>>) =>
  Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  ]);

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

  const remove = () => {
    clearTimeout(timer);
    frame.remove();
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
