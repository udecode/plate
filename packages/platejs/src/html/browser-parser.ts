import { createHtmlPlugin } from './plugin';
import type { HtmlTreeReader } from './tree';

export const isServerParser = false;

type TrustedTypesFactory = {
  createPolicy?(
    name: string,
    rules: { createHTML(s: string): string }
  ): { createHTML(s: string): unknown };
};

let trustedPolicy: { createHTML(s: string): unknown } | null | undefined;
const toTrusted = (html: string, win: Window | null): string => {
  const tt = win
    ? (Reflect.get(win, 'trustedTypes') as TrustedTypesFactory | undefined)
    : undefined;
  if (!tt?.createPolicy) return html;
  if (trustedPolicy === undefined) {
    try {
      trustedPolicy = tt.createPolicy('editor-html', {
        createHTML: (s: string) => s,
      });
    } catch {
      trustedPolicy = null;
    }
  }
  return (trustedPolicy ? trustedPolicy.createHTML(html) : html) as string;
};

/** Browser-native `DOMParser` / `<template>` HTML tree reader (zero `parse5`, zero DOM-layer import). */
export const readTree: HtmlTreeReader = (source, kind) => {
  const host = typeof document !== 'undefined' ? document : null;
  if (!host) throw new Error('HTML DOM adapter must provide a document.');
  const view = host.defaultView;
  const html = toTrusted(source, view);
  if (kind === 'document' && view) {
    return {
      document: new view.DOMParser().parseFromString(html, 'text/html'),
    };
  }
  const page = host.implementation.createHTMLDocument('');
  const template = page.createElement('template');
  template.innerHTML = html;
  page.body.replaceChildren(template.content);
  return { document: page };
};

export const createDefaultHtmlPlugin = () => createHtmlPlugin(readTree, false);
