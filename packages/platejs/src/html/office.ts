import { createWidthSolver } from './lists-tables';
import { inlineHtmlDocumentStyleRules } from './style';
import { prepareNotionClipboardHtml } from './tree';

const office =
  /mso-|MsoList|urn:schemas-microsoft-com|docs-internal-guid|data-sheets-|<style\b|data-editor-html-list-|class=["']?Mso/i;

function sheets(root: Element) {
  for (const cell of root.querySelectorAll(
    'td[data-sheets-value],th[data-sheets-value]'
  )) {
    if (cell.textContent?.trim()) continue;
    try {
      const data = JSON.parse(
        cell.getAttribute('data-sheets-value') ?? ''
      ) as Record<string, unknown>;
      const value = data['2'] ?? data['3'] ?? data['4'];
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        cell.textContent = String(value);
      }
    } catch {
      // The visible HTML remains authoritative for an invalid Sheets payload.
    }
  }
}

export const officeFormat = {
  prepare(root, source, data) {
    if (
      !office.test(source) &&
      !data?.has('text/_notion-blocks-v3-production')
    ) {
      return false;
    }
    if (/<style\b/i.test(source)) {
      inlineHtmlDocumentStyleRules(root.ownerDocument);
    }
    for (const wrapper of root.querySelectorAll(
      'b[id^="docs-internal-guid"]'
    )) {
      wrapper.replaceWith(...wrapper.childNodes);
    }
    if (/data-sheets-value/i.test(source)) sheets(root);
    if (data?.has('text/_notion-blocks-v3-production')) {
      prepareNotionClipboardHtml(root, {
        getData: (k) => data.get(k) ?? '',
        types: Array.from(data.keys()),
      });
    }
    return true;
  },
  widths: createWidthSolver,
} satisfies import('./stream').Enhance;
