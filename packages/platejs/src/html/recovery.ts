import { getHtmlDocument, toTrustedHtml } from '#html-platform-source';

import {
  type ContentSlice,
  dataTransferFormatFacet,
  definePlugin,
  EditorHtmlApiPort,
  provide,
} from '../core';
import {
  domDocumentBody,
  domRemove,
  restoreAppleConvertedSpaces,
} from './html-dom.internal';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';

const OFFICE_HTML_RE =
  /urn:schemas-microsoft-com|class\s*=\s*["']?Mso|mso-(?:list|style|spacerun)|ProgId[^>]*Word\.Document/i;
const GOOGLE_DOCS_HTML_RE = /id\s*=\s*["']docs-internal-guid/i;
const OFFICE_CONDITIONAL_COMMENT_RE =
  /<!--\[if\s+[^]]*\]>[\s\S]*?<!\[endif\]-->/gi;
const OFFICE_NAMESPACE_TAG_RE = /<\/?(?:o|w|m|v|st1):[^>]*>/gi;
const GOOGLE_DOCS_WRAPPER_RE =
  /<b\b(?=[^>]*\bid\s*=\s*["']docs-internal-guid[^"']*["'])(?=[^>]*\bfont-weight\s*:\s*normal\b)[^>]*>([\s\S]*?)<\/b>/gi;

/** Returns true when HTML carries Microsoft Office / Word clipboard markers. */
export function isOfficeHtml(html: string): boolean {
  return OFFICE_HTML_RE.test(html);
}

/** Returns true when HTML carries Google Docs clipboard markers. */
export function isGoogleDocsHtml(html: string): boolean {
  return GOOGLE_DOCS_HTML_RE.test(html);
}

/** Returns true when HTML carries Office or Google Docs paste recovery markers. */
export function isOfficeOrDocsHtml(html: string): boolean {
  return isOfficeHtml(html) || isGoogleDocsHtml(html);
}

/**
 * Normalizes Microsoft Office and Google Docs clipboard HTML into clean semantic
 * markup (strips MSO conditional comments, namespace tags, and Google Docs
 * non-bold `docs-internal-guid` wrappers, and restores Apple converted spaces).
 */
export function recoverOfficeOrDocsHtml(html: string): string {
  if (!html) return html;
  let out = html;
  if (isOfficeHtml(out)) {
    out = out
      .replace(OFFICE_CONDITIONAL_COMMENT_RE, '')
      .replace(OFFICE_NAMESPACE_TAG_RE, '');
  }
  if (isGoogleDocsHtml(out)) {
    out = out.replace(GOOGLE_DOCS_WRAPPER_RE, '$1');
  }
  const hostDoc = getHtmlDocument();
  const Parser = hostDoc?.defaultView?.DOMParser;
  if (Parser && (out.includes('Apple-converted-space') || isOfficeHtml(out))) {
    const doc = new Parser().parseFromString(
      toTrustedHtml(out, hostDoc.defaultView),
      'text/html'
    );
    const body = domDocumentBody(doc);
    if (body) {
      restoreAppleConvertedSpaces(body, out);
      for (const el of body.querySelectorAll('meta, link, xml, title')) {
        domRemove(el);
      }
      return body.innerHTML;
    }
  }
  return out;
}

/**
 * Explicit opt-in plugin providing high-fidelity Microsoft Office, Google Docs,
 * and Notion clipboard paste recovery. Plain editors that omit this plugin pay
 * 0 bytes for recovery code.
 */
export const HtmlPasteRecoveryPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(dataTransferFormatFacet, {
        accept: (ctx) =>
          isOfficeOrDocsHtml(ctx.data) ||
          Boolean(
            (
              ctx as {
                readonly snapshot?: { readonly getData: (t: string) => string };
              }
            ).snapshot?.getData('text/_notion-blocks-v3-production')
          ),
        decode: ({ data, editor, snapshot }) => {
          const htmlApi = editor.getPort(EditorHtmlApiPort);
          if (!htmlApi) return null;
          let normalized = recoverOfficeOrDocsHtml(data);
          const hostDoc = getHtmlDocument();
          const Parser = hostDoc?.defaultView?.DOMParser;
          if (Parser && snapshot.getData('text/_notion-blocks-v3-production')) {
            const doc = new Parser().parseFromString(
              toTrustedHtml(normalized, hostDoc.defaultView),
              'text/html'
            );
            const body = domDocumentBody(doc);
            if (body) {
              prepareNotionClipboardHtml(body, snapshot);
              normalized = body.innerHTML;
            }
          }
          const parsed = htmlApi.parseSlice(normalized, {
            lossPolicy: 'allow',
          }) as
            | { readonly ok: boolean; readonly slice?: ContentSlice }
            | undefined;
          return parsed?.ok && parsed.slice ? parsed.slice : null;
        },
        mimeType: 'text/html',
        priority: 80,
        scope: 'document',
      }),
    ],
    key: 'htmlPasteRecovery',
  });
