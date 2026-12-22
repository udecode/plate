import { evaluateBrowserOp } from './browser-ops';
import { toPlainText } from './clipboard';
import type { SurfaceTarget } from './surface';
import type { EditorRoot, HtmlNormalizationOptions } from './types';

export const getBlockTexts = (root: EditorRoot): Promise<string[]> =>
  evaluateBrowserOp(root, { op: 'blockTexts' });

export const getSelectedText = (root: EditorRoot): Promise<string> =>
  evaluateBrowserOp(root, { op: 'selectedText' });

export const dropHtml = async (
  surface: SurfaceTarget,
  root: EditorRoot,
  html: string,
  plainText?: string
) => {
  const text = plainText ?? (await toPlainText(surface, html));

  await root.evaluate(
    (element: HTMLElement, payload: { html: string; text: string }) => {
      const rect = element.getBoundingClientRect();
      const data = new DataTransfer();

      data.setData('text/html', payload.html);
      data.setData('text/plain', payload.text);

      const event = new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + Math.max(1, Math.min(8, rect.width / 2)),
        clientY: rect.top + Math.max(1, Math.min(8, rect.height / 2)),
        dataTransfer: data,
      });

      element.dispatchEvent(event);
    },
    { html, text }
  );
};

export const normalizeHtml = async (
  root: EditorRoot,
  markup: string,
  {
    ignoreClasses = false,
    ignoreInlineStyles = false,
    ignoreDir = false,
  }: HtmlNormalizationOptions = {}
): Promise<string> =>
  root.evaluate(
    (element: HTMLElement, { nextMarkup, options }) => {
      const container = element.ownerDocument.createElement('div');
      container.innerHTML = nextMarkup;

      for (const innerElement of Array.from(container.querySelectorAll('*'))) {
        if (options.ignoreClasses) {
          innerElement.removeAttribute('class');
        }
        if (options.ignoreInlineStyles) {
          innerElement.removeAttribute('style');
        }
        if (options.ignoreDir) {
          innerElement.removeAttribute('dir');
        }
      }

      return container.innerHTML;
    },
    {
      nextMarkup: markup,
      options: {
        ignoreClasses,
        ignoreInlineStyles,
        ignoreDir,
      },
    }
  );
