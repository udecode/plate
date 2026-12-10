import { defaultTreeAdapter, html, type DefaultTreeAdapterTypes } from 'parse5';

import {
  type InlineStyleSheetStats,
  inlineStyleSheetsInTree,
  type TreeWalkerAdapter,
} from './htmlStyleInlineCore.internal';
import type { HtmlParseLimits } from './htmlTypes';

export type { InlineStyleSheetStats };

type HtmlAstElement = DefaultTreeAdapterTypes.Element;
type HtmlAstParentNode = DefaultTreeAdapterTypes.ParentNode;

const HTML_NAMESPACE = html.NS.HTML;

const collectAstStyleText = (node: HtmlAstElement): string => {
  let text = '';

  for (const child of defaultTreeAdapter.getChildNodes(node)) {
    if (defaultTreeAdapter.isTextNode(child)) text += child.value;
  }

  return text;
};

const getAstAttr = (node: HtmlAstElement, name: string): string | undefined => {
  for (const attr of node.attrs) {
    if (attr.name === name) return attr.value;
  }

  return undefined;
};

const createAstWalkerAdapter = (): TreeWalkerAdapter<
  HtmlAstParentNode,
  HtmlAstElement
> => {
  const prevByElement = new Map<HtmlAstElement, HtmlAstElement | null>();

  return {
    forEachChildElement: (parent, visit) => {
      for (const child of defaultTreeAdapter.getChildNodes(parent)) {
        if (defaultTreeAdapter.isElementNode(child)) visit(child);
      }
    },
    getAttr: getAstAttr,
    getParent: (node) =>
      node.parentNode && defaultTreeAdapter.isElementNode(node.parentNode)
        ? node.parentNode
        : null,
    getPreviousElementSibling: (node) => prevByElement.get(node) ?? null,
    getStyleText: collectAstStyleText,
    getTagName: (node) => node.tagName.toLowerCase(),
    isHtmlElement: (node) => node.namespaceURI === HTML_NAMESPACE,
    onElementVisited: (child, previousElement) => {
      // Record sibling order across all elements so `+` and `~` match DOM semantics.
      prevByElement.set(child, previousElement);
    },
    setStyle: (node, value) => {
      for (const attr of node.attrs) {
        if (attr.name === 'style') {
          attr.value = value;

          return;
        }
      }
      node.attrs.push({ name: 'style', value });
    },
  };
};

/**
 * Inline safe CSS rules from HTML `<style>` elements (both `<head>` and in-body
 * `<style>` blocks) onto matching elements in a `parse5` AST before
 * `applySafetyPolicy` strips `<style>`.
 *
 * @internal
 */
export const inlineHtmlAstStyleSheets = (
  tree: HtmlAstParentNode,
  limits?: Partial<HtmlParseLimits>
): InlineStyleSheetStats =>
  inlineStyleSheetsInTree(tree, createAstWalkerAdapter(), limits);
