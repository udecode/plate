'use client';

import { cn } from 'cn';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  type CodeHighlightLowlight,
  CodeHighlightPlugin,
  type CodeHighlightPluginState,
  componentFacet,
  contributionFacet,
  cutRange,
  decoration,
  definePlugin,
  type DocumentJSON,
  type DOMPart,
  type EditorOptions,
  type ElementNode,
  facet,
  getPluginStore,
  hasPlugin,
  injectFacet,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Plugin,
  provide,
  span as docSpan,
  toHTML,
  valueOf,
  rewriteContent,
} from 'platejs';
import {
  AuthoredPlugin,
  type AuthoredViewMode,
  authoredChanges,
  authoredEditor,
  authoredPropose,
  authoredReject,
  authoredReviewOf,
  authoredView,
  authoredWidget,
  projectAuthoredDocument,
  suggestionAttributes,
} from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import {
  type ComparedChange,
  type Comparison,
  type ComparisonEffect,
  type DiffSchemaInput,
  compare,
} from 'platejs/diff';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import {
  createEditor,
  type Editor,
  EditorElement,
  EditorRoot,
  type NodeViewProps,
  nodeView,
  PlateView,
  usePluginStore,
  type WidgetProps,
  widgetView,
} from 'platejs/react';
import * as React from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { observeResize } from '@/registry/lib/resize-observer';

type DiffPart = readonly [NodeKey, DOMPart];

function topBlockIndex(editor: Editor, key: NodeKey) {
  const hit = editor.doc.node(key);
  const path = hit && editor.doc.path(hit.at)?.path;
  return path?.length === 1 ? path[0] : -1;
}

const TypedCodeHighlightPlugin =
  CodeHighlightPlugin as typeof CodeHighlightPlugin & {
    readonly __store?: CodeHighlightPluginState;
  };

const nodeAt = (
  root: NodeJSON,
  path: readonly number[]
): NodeJSON | undefined => {
  let current: NodeJSON | undefined = root;
  for (const index of path) {
    if (!current || !isElementNode(current)) return undefined;
    current = current.children[index];
  }
  return current;
};

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const urlChangeClassName = [
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:ml-1',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:inline-block',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:rounded-xs',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:bg-muted',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:px-1',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:text-xs',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:font-normal',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:text-muted-foreground',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:no-underline',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:content-[attr(data-editor-authored-url-before)_"_→_"_attr(data-editor-authored-url-after)]',
].join(' ');

// Keep diff-colors token reads inside diff so live-block never depends on diff-colors.
const liveBlockDiffClassName = [
  '[&_[data-editor-node=element][data-editor-void=true][data-diff-live-block=true]]:outline-none!',
  '[&_[data-editor-node=element][data-editor-void=true][data-diff-live-block=true]]:outline-offset-0!',
  '[&_[data-slot=live-block][data-diff-tone=delete]]:border-editor-delete/45',
  '[&_[data-diff-active-hunk=true]_[data-slot=live-block][data-diff-tone=delete]]:border-editor-delete/75',
  '[&_[data-diff-active-hunk=true]_[data-slot=live-block][data-diff-tone=delete]]:ring-1',
  '[&_[data-diff-active-hunk=true]_[data-slot=live-block][data-diff-tone=delete]]:ring-inset',
  '[&_[data-diff-active-hunk=true]_[data-slot=live-block][data-diff-tone=delete]]:ring-editor-delete/35',
  '[&_[data-slot=live-block][data-diff-tone=delete]]:bg-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_3%,var(--card))]',
  '[&_[data-slot=live-block][data-diff-tone=delete]_[data-slot=live-block-diff-bar]]:bg-editor-delete',
  '[&_[data-slot=live-block][data-diff-tone=delete]_[data-slot=live-block-diff-dot]]:bg-editor-delete',
  '[&_[data-slot=live-block][data-diff-tone=delete]_[data-slot=live-block-diff-header]]:border-editor-delete/25',
  '[&_[data-slot=live-block][data-diff-tone=delete]_[data-slot=live-block-diff-header]]:bg-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_8%,transparent)]',
  '[&_[data-slot=live-block][data-diff-tone=insert]]:border-editor-insert/45',
  '[&_[data-diff-active-hunk=true]_[data-slot=live-block][data-diff-tone=insert]]:border-editor-insert/75',
  '[&_[data-diff-active-hunk=true]_[data-slot=live-block][data-diff-tone=insert]]:ring-1',
  '[&_[data-diff-active-hunk=true]_[data-slot=live-block][data-diff-tone=insert]]:ring-inset',
  '[&_[data-diff-active-hunk=true]_[data-slot=live-block][data-diff-tone=insert]]:ring-editor-insert/35',
  '[&_[data-slot=live-block][data-diff-tone=insert]]:bg-[color-mix(in_oklab,var(--editor-insert)_3%,var(--card))]',
  '[&_[data-slot=live-block][data-diff-tone=insert]_[data-slot=live-block-diff-bar]]:bg-editor-insert',
  '[&_[data-slot=live-block][data-diff-tone=insert]_[data-slot=live-block-diff-dot]]:bg-editor-insert',
  '[&_[data-slot=live-block][data-diff-tone=insert]_[data-slot=live-block-diff-header]]:border-editor-insert/25',
  '[&_[data-slot=live-block][data-diff-tone=insert]_[data-slot=live-block-diff-header]]:bg-[color-mix(in_oklab,var(--editor-insert)_8%,transparent)]',
].join(' ');

// Unify code-diff insert/delete fills on a 10% tint over the code-block surface
// and darken/lighten `--syntax-*` tokens on tinted rows so every token stays >=4.5:1 WCAG AA.
const codeDiffInsertTint =
  'bg-[color-mix(in_oklab,var(--editor-insert)_10%,color-mix(in_oklab,var(--muted)_50%,var(--background)))]';
const codeDiffDeleteTint =
  'bg-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_10%,color-mix(in_oklab,var(--muted)_50%,var(--background)))]';

const codeDiffSyntaxClassName = [
  '[--syntax-keyword:#a61d2e]',
  '[--syntax-constant:#0049a3]',
  '[--syntax-built-in:#8a3c00]',
  '[--syntax-bullet:#665008]',
  '[--syntax-comment:#525b64]',
  '[--syntax-tag:#16652c]',
  '[--syntax-string:#032f62]',
  '[--syntax-section:#0049a3]',
  '[--syntax-title:#5c31ab]',
  'dark:[--syntax-keyword:#ff8a80]',
  'dark:[--syntax-constant:#8ec0ff]',
  'dark:[--syntax-built-in:#e3a56b]',
  'dark:[--syntax-bullet:#c9b05a]',
  'dark:[--syntax-comment:#a0abb5]',
  'dark:[--syntax-tag:#62d17a]',
  'dark:[--syntax-string:#7dbbff]',
  'dark:[--syntax-section:#8ec0ff]',
  'dark:[--syntax-title:#c5a6ff]',
].join(' ');

// Split and Unified code rows wrap long lines inside one row each, so the
// `<pre>` drops its own padding, wrap toggle and horizontal scrolling.
const codeRowsClassName = [
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre]:whitespace-pre-wrap!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre]:wrap-break-word!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre]:px-0!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre]:pt-9!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre]:pb-3!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre]:text-xs!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre]:leading-5!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_[data-code-block-header]_pre]:py-3!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre_code]:block!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre_code]:min-w-full!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_pre_code>[data-editor-dom-coverage-boundary]]:block',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_[aria-label="Disable_line_wrap"]]:hidden!',
  '[&_:is([data-diff-code-split],[data-diff-code-unified])_[aria-label="Wrap_lines"]]:hidden!',
].join(' ');

const inlineCodeDiffClassName = [
  codeRowsClassName,
  '[&_pre_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:underline',
  '[&_pre_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:decoration-emerald-800',
  'dark:[&_pre_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:decoration-emerald-300',
  '[&_pre_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:decoration-[1.5px]',
  '[&_pre_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:underline-offset-2',
  '[&_pre_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:bg-[color-mix(in_oklab,var(--editor-insert)_10%,color-mix(in_oklab,var(--muted)_50%,var(--background)))]',
  '[&_pre_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:bg-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_10%,color-mix(in_oklab,var(--muted)_50%,var(--background)))]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-keyword:#a61d2e]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-constant:#0049a3]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-built-in:#8a3c00]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-bullet:#665008]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-comment:#525b64]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-tag:#16652c]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-string:#032f62]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-section:#0049a3]',
  '[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-title:#5c31ab]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-keyword:#ff8a80]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-constant:#8ec0ff]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-built-in:#e3a56b]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-bullet:#c9b05a]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-comment:#a0abb5]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-tag:#62d17a]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-string:#7dbbff]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-section:#8ec0ff]',
  'dark:[&_:is([data-suggestion-kind~=insert],[data-suggestion-kind~=delete])]:[--syntax-title:#c5a6ff]',
].join(' ');

const splitCodeDiffClassName = [
  '[&_pre_[data-diff-side=after][data-diff-kind=insert]]:bg-[color-mix(in_oklab,var(--editor-insert)_10%,color-mix(in_oklab,var(--muted)_50%,var(--background)))]',
  '[&_pre_[data-diff-side=before][data-diff-kind=delete]]:bg-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_10%,color-mix(in_oklab,var(--muted)_50%,var(--background)))]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-keyword:#a61d2e]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-constant:#0049a3]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-built-in:#8a3c00]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-bullet:#665008]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-comment:#525b64]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-tag:#16652c]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-string:#032f62]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-section:#0049a3]',
  '[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-title:#5c31ab]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-keyword:#ff8a80]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-constant:#8ec0ff]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-built-in:#e3a56b]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-bullet:#c9b05a]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-comment:#a0abb5]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-tag:#62d17a]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-string:#7dbbff]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-section:#8ec0ff]',
  'dark:[&_:is([data-diff-kind=insert],[data-diff-kind=delete],[data-diff-block-kind=insert],[data-diff-block-kind=delete])]:[--syntax-title:#c5a6ff]',
].join(' ');

export const inlineDiffClassName = [
  '[&_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:rounded-xs',
  '[&_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:bg-editor-insert/22',
  '[&_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:text-foreground',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:rounded-xs',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:bg-editor-delete/22',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:text-foreground',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:line-through',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])+[data-suggestion-kind~=insert]:not([data-editor-node=element])]:ml-1',
  '[&_[data-suggestion-kind~=insert]:not([data-editor-node=element])+[data-suggestion-kind~=delete]:not([data-editor-node=element])]:ml-1',
  '[&_[data-suggestion-kind~=format]:not([data-editor-node=element])]:underline',
  '[&_[data-suggestion-kind~=format]:not([data-editor-node=element])]:decoration-dotted',
  '[&_[data-suggestion-kind~=format]:not([data-editor-node=element])]:decoration-editor-insert',
  '[&_[data-suggestion-kind~=format]:not([data-editor-node=element])]:underline-offset-4',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=insert]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=insert]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=delete]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=delete]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=delete]]:line-through',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=wrap]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=wrap]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=wrap]]:px-0.5',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=wrap]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=wrap]]:decoration-editor-insert',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=unwrap]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=unwrap]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=unwrap]]:px-0.5',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=unwrap]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=unwrap]]:decoration-editor-delete',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=unwrap]]:decoration-dashed',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=format]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=format]]:bg-editor-insert/12!',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=format]]:underline',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=format]]:decoration-dotted',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=format]]:decoration-editor-insert',
  '[&_[data-editor-node=element][data-editor-inline][data-suggestion-kind~=format]]:underline-offset-4',
  // Inserted/deleted text blocks match the active-hunk band geometry
  // (-10px left, +6px right, rounded-md) so text stays on the shared left edge.
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=insert]]:rounded-md',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=insert]]:-ml-[10px]',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=insert]]:-mr-[6px]',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=insert]]:border-l-2',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=insert]]:border-l-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=insert]]:bg-editor-insert/8',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=insert]]:pl-[8px]',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=insert]]:pr-[6px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true][data-suggestion-kind~=insert]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true][data-suggestion-kind~=insert]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true][data-suggestion-kind~=insert]]:outline-editor-insert',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=insert]_[data-suggestion-kind~=insert]:not([data-editor-node=element])]:bg-transparent',
  '[&_a[data-editor-node=element][data-suggestion-kind~=insert]]:ml-0!',
  '[&_a[data-editor-node=element][data-suggestion-kind~=insert]]:mr-0!',
  '[&_a[data-editor-node=element][data-suggestion-kind~=insert]]:border-l-0!',
  '[&_a[data-editor-node=element][data-suggestion-kind~=insert]]:px-0!',
  '[&_a[data-editor-node=element][data-suggestion-kind~=insert]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=insert]_a[data-editor-node=element][data-suggestion-kind~=insert]]:bg-transparent!',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=delete]]:rounded-md',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=delete]]:-ml-[10px]',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=delete]]:-mr-[6px]',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=delete]]:border-l-2',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=delete]]:border-l-editor-delete/70',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=delete]]:bg-editor-delete/8',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=delete]]:pl-[8px]',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-suggestion-kind~=delete]]:pr-[6px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=delete]]:opacity-70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true][data-suggestion-kind~=delete]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true][data-suggestion-kind~=delete]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true][data-suggestion-kind~=delete]]:outline-editor-delete',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=delete]_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:bg-transparent',
  '[&_a[data-editor-node=element][data-suggestion-kind~=delete]]:ml-0!',
  '[&_a[data-editor-node=element][data-suggestion-kind~=delete]]:mr-0!',
  '[&_a[data-editor-node=element][data-suggestion-kind~=delete]]:border-l-0!',
  '[&_a[data-editor-node=element][data-suggestion-kind~=delete]]:px-0!',
  '[&_a[data-editor-node=element][data-suggestion-kind~=delete]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=delete]_a[data-editor-node=element][data-suggestion-kind~=delete]]:bg-transparent!',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=format]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=format]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=format]]:outline-dotted',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=format]]:outline-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=wrap]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=wrap]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=wrap]]:outline-dashed',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=wrap]]:outline-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=unwrap]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=unwrap]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=unwrap]]:outline-dashed',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-suggestion-kind~=unwrap]]:outline-editor-delete/70',
  '[&_[data-editor-node=element][data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind]]:outline-offset-2',
  // Void blocks keep a semantic left bar, subtle fill, and summary pill even
  // under the active-hunk ring; LiveBlockElement renders its own card chrome.
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=format]]:outline-amber-500/60',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=insert]]:border-l-[3px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=insert]]:border-l-editor-insert',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=insert]]:bg-editor-insert/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=delete]]:border-l-[3px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=delete]]:border-l-editor-delete',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=delete]]:bg-editor-delete/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=format]]:border-l-[3px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=format]]:border-l-amber-500',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-suggestion-kind~=format]]:bg-amber-500/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:mb-1.5',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:inline-flex',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:max-w-full',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:items-center',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:rounded-full',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:border',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:px-2',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:py-0.5',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:text-[11px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:leading-4',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:font-medium',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-badge]]:before:content-[attr(data-diff-change-badge)]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=insert]]:before:border-emerald-600/35',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=insert]]:before:bg-emerald-50/90',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=insert]]:before:text-emerald-900',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=insert]]:before:bg-emerald-950/70',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=insert]]:before:text-emerald-200',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=delete]]:before:border-rose-600/35',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=delete]]:before:bg-rose-50/90',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=delete]]:before:text-rose-900',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=delete]]:before:bg-rose-950/70',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=delete]]:before:text-rose-200',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=edit]]:before:border-amber-600/35',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=edit]]:before:bg-amber-50/90',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=edit]]:before:text-amber-900',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=edit]]:before:bg-amber-950/70',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not([data-diff-live-block=true])[data-diff-change-kind=edit]]:before:text-amber-200',
  inlineCodeDiffClassName,
  liveBlockDiffClassName,
  urlChangeClassName,
].join(' ');

// Split panes are accepted and proposed previews, so neither holds review
// marks. `SplitDiffHighlight` paints each pane's side of every change instead:
// red on the original, green on the modified document.
const splitDiffClassName = [
  '[&_[data-diff-kind]]:rounded-xs',
  '[&_[data-diff-kind]]:text-foreground',
  '[&_[data-diff-side=before][data-diff-kind=delete]]:bg-editor-delete/22',
  '[&_[data-diff-side=before][data-diff-kind=structure]]:bg-editor-delete/12',
  '[&_[data-diff-side=after][data-diff-kind=insert]]:bg-editor-insert/22',
  '[&_[data-diff-side=after][data-diff-kind=structure]]:bg-editor-insert/12',
  '[&_[data-diff-kind=format]]:underline',
  '[&_[data-diff-kind=format]]:decoration-dotted',
  '[&_[data-diff-kind=format]]:underline-offset-4',
  '[&_[data-diff-side=before][data-diff-kind=format]]:decoration-editor-delete',
  '[&_[data-diff-side=after][data-diff-kind=format]]:decoration-editor-insert',
  // Outlines instead of rings or borders: no layout shift, and they leave the
  // active hunk's ring (box-shadow) intact on empty and void blocks.
  '[&_[data-diff-block-kind]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  // The negative margin cancels the padding, so marked text stays in line.
  '[&_[data-diff-block-kind]:not([data-editor-void=true])]:-mx-1.5',
  '[&_[data-diff-block-kind]:not([data-editor-void=true])]:px-1.5',
  '[&_[data-diff-block-kind]]:outline-1',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-diff-live-block=true])]:outline-offset-2',
  '[&_[data-diff-block-kind=format]]:outline-dotted',
  '[&_[data-diff-block-kind=structure]]:outline-dashed',
  '[&_[data-diff-side=before][data-diff-block-kind]]:outline-editor-delete',
  '[&_[data-diff-side=before][data-diff-block-kind=delete]:not([data-editor-void=true])]:bg-editor-delete/10',
  '[&_[data-diff-side=after][data-diff-block-kind]]:outline-editor-insert',
  '[&_[data-diff-side=after][data-diff-block-kind=insert]:not([data-editor-void=true])]:bg-editor-insert/10',
  codeRowsClassName,
  splitCodeDiffClassName,
].join(' ');

const splitDiffVoidClassName = [
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:border-l-[3px]',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:border-l-editor-delete',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:bg-editor-delete/10',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:border-l-[3px]',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:border-l-editor-insert',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:bg-editor-insert/10',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:mb-1.5',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:inline-flex',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:max-w-full',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:items-center',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:rounded-full',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:border',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:px-2',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:py-0.5',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:text-[11px]',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:leading-4',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:font-medium',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])[data-diff-change-badge]]:before:content-[attr(data-diff-change-badge)]',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:border-rose-600/35',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:bg-rose-50/90',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:text-rose-900',
  'dark:[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:bg-rose-950/70',
  'dark:[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:text-rose-200',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:border-emerald-600/35',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:bg-emerald-50/90',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:text-emerald-900',
  'dark:[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:bg-emerald-950/70',
  'dark:[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not([data-diff-live-block=true])]:before:text-emerald-200',
  liveBlockDiffClassName,
].join(' ');

const activeHunkClassName = [
  '[&_[data-diff-active-hunk=true]:not([data-diff-active-overlay=true]):not([data-editor-void=true])]:rounded-[var(--editor-block-radius,var(--radius-sm))]',
  '[&_[data-diff-active-hunk=true]:not([data-diff-active-overlay=true]):not([data-editor-void=true])]:ring-1',
  '[&_[data-diff-active-hunk=true]:not([data-diff-active-overlay=true]):not([data-editor-void=true])]:ring-ring/40',
  '[&_[data-editor-node=element][data-editor-void=true]:not([data-diff-live-block=true])[data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:ring-2',
  '[&_[data-editor-node=element][data-editor-void=true]:not([data-diff-live-block=true])[data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:ring-ring/45',
  '[&_[data-editor-node=element][data-editor-void=true]:not([data-diff-live-block=true])[data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:ring-offset-2',
  '[&_[data-editor-node=element][data-editor-void=true]:not([data-diff-live-block=true])[data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:ring-offset-background',
  '[&_[data-editor-node=element][data-editor-void=true]:not([data-diff-live-block=true])[data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:outline-transparent',
].join(' ');

const noLigaturesClassName =
  '[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none] [&_code]:[font-feature-settings:"liga"_0,"calt"_0] [&_code]:[font-variant-ligatures:none] [&_pre]:[font-feature-settings:"liga"_0,"calt"_0] [&_pre]:[font-variant-ligatures:none]';

const diffEditorBaseClassName = `min-h-28 p-3 text-sm outline-none ${noLigaturesClassName} [&>*:first-child]:mt-0 [&>:first-child_h1]:mt-0 [&>:first-child_h2]:mt-0 [&>:first-child_h3]:mt-0 [&>:first-child_h4]:mt-0 [&>:first-child_h5]:mt-0 [&>:first-child_h6]:mt-0`;

const diffEditorFramelessClassName = `min-h-full outline-none ${noLigaturesClassName} [&>*:first-child]:mt-0 [&>:first-child_h1]:mt-0 [&>:first-child_h2]:mt-0 [&>:first-child_h3]:mt-0 [&>:first-child_h4]:mt-0 [&>:first-child_h5]:mt-0 [&>:first-child_h6]:mt-0`;

const diffContentClassName = `rounded-md border ${diffEditorBaseClassName}`;

const effectLabels: Record<ComparisonEffect['kind'], string> = {
  delete: 'Deletion',
  insert: 'Insertion',
  join: 'Join',
  move: 'Move',
  'node-type': 'Type change',
  property: 'Formatting',
  'root-create': 'Root created',
  'root-delete': 'Root deleted',
  split: 'Split',
  structure: 'Structure',
  text: 'Text',
  wrapper: 'Wrapper',
};

const closeOverRequired = (
  changesById: ReadonlyMap<string, ComparedChange>,
  picks: Iterable<string>
): ReadonlySet<string> => {
  const selected = new Set(picks);

  for (const id of selected) {
    for (const required of changesById.get(id)?.requiredChangeIds ?? []) {
      selected.add(required);
    }
  }

  return selected;
};

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const scrollToElement = (
  element: Element | null | undefined,
  behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth'
) => {
  element?.scrollIntoView({
    behavior,
    block: 'center',
    inline: 'nearest',
  });
};

const findScrollParent = (element: Element): HTMLElement | null => {
  let current = element.parentElement;

  while (
    current &&
    current !== document.body &&
    current !== document.documentElement
  ) {
    const { overflowY } = getComputedStyle(current);

    if (
      (overflowY === 'auto' ||
        overflowY === 'scroll' ||
        overflowY === 'overlay') &&
      current.scrollHeight > current.clientHeight + 1
    ) {
      return current;
    }
    current = current.parentElement;
  }

  return null;
};

const isVisibleWithin = (element: Element, container: HTMLElement) => {
  const containerRect = container.getBoundingClientRect();
  const targetRect = element.getBoundingClientRect();

  if (targetRect.height <= 0) return false;
  if (targetRect.height >= containerRect.height) {
    return (
      targetRect.top <= containerRect.top + 48 &&
      targetRect.bottom >= containerRect.bottom - 48
    );
  }

  return (
    targetRect.top >= containerRect.top &&
    targetRect.bottom <= containerRect.bottom
  );
};

const scrollElementInContainer = (
  element: Element,
  container: HTMLElement,
  behavior: ScrollBehavior
) => {
  const containerRect = container.getBoundingClientRect();
  const targetRect = element.getBoundingClientRect();
  const relativeTop = targetRect.top - containerRect.top + container.scrollTop;
  const offset =
    targetRect.height < container.clientHeight
      ? (container.clientHeight - targetRect.height) / 2
      : Math.min(relativeTop, 48);
  const maxScroll = Math.max(
    0,
    container.scrollHeight - container.clientHeight
  );
  let nextTop = Math.min(maxScroll, Math.max(0, relativeTop - offset));

  // Snap code-diff scrolling to a full row boundary so the first visible line
  // under the toolbar never starts sliced in half.
  if (element.closest('[data-slot="diff-code-row"]')) {
    const rows = container.querySelectorAll('[data-slot="diff-code-row"]');
    for (const row of rows) {
      const rowTop =
        row.getBoundingClientRect().top -
        containerRect.top +
        container.scrollTop;
      if (rowTop >= nextTop - 1) {
        nextTop = Math.min(maxScroll, Math.max(0, Math.ceil(rowTop)));
        break;
      }
    }
  }

  if (behavior === 'smooth' && typeof container.scrollTo === 'function') {
    container.scrollTo({ behavior: 'smooth', top: nextTop });
  } else {
    container.scrollTop = nextTop;
  }
};

const scrollHunkGroups = (
  groups: ReadonlyArray<readonly HTMLElement[]>,
  {
    behavior,
    containOnly,
    onlyIfHidden = false,
  }: Readonly<{
    behavior: ScrollBehavior;
    containOnly: boolean;
    onlyIfHidden?: boolean;
  }>
) => {
  const scrolledContainers = new Set<HTMLElement>();

  for (const group of groups) {
    const target =
      group.find(
        (element) =>
          element.getBoundingClientRect().height > 0 &&
          (element.textContent?.trim().length ?? 0) > 0
      ) ??
      group.find((element) => element.getBoundingClientRect().height > 0) ??
      group[0];

    if (!target) continue;

    const scrollParent = findScrollParent(target);

    if (scrollParent) {
      if (!scrolledContainers.has(scrollParent)) {
        scrolledContainers.add(scrollParent);
        if (!onlyIfHidden || !isVisibleWithin(target, scrollParent)) {
          scrollElementInContainer(target, scrollParent, behavior);
        }
      }
    } else if (!containOnly) {
      scrollToElement(target, behavior);
    }
  }
};

const textSides = {
  after: {
    label: 'After',
    mark: 'bg-editor-insert/22',
    panel: 'border-editor-insert/25 bg-editor-insert/10',
    text: 'text-foreground',
    title:
      'text-[color-mix(in_oklab,var(--editor-insert)_85%,var(--foreground))]',
  },
  before: {
    label: 'Before',
    mark: 'bg-editor-delete/22',
    panel: 'border-editor-delete/25 bg-editor-delete/10',
    text: 'text-foreground',
    title:
      'text-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_85%,var(--foreground))]',
  },
};

function TextSide({
  side,
  text,
}: {
  side: keyof typeof textSides;
  text: string;
}) {
  const style = textSides[side];

  return (
    <div className={cn('rounded-md border p-2 text-sm', style.panel)}>
      <div className={cn('mb-1 text-xs font-medium', style.title)}>
        {style.label}
      </div>
      <div
        className={cn('whitespace-pre-wrap', noLigaturesClassName, style.text)}
      >
        <mark className={cn('text-inherit', style.mark)}>{text}</mark>
      </div>
    </div>
  );
}

const canonicalJson = (value: unknown): string => {
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) {
    return `[${value
      .map((item) => (item === undefined ? 'null' : canonicalJson(item)))
      .join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    return `{${entries
      .map(
        ([key, entryValue]) =>
          `${JSON.stringify(key)}:${canonicalJson(entryValue)}`
      )
      .join(',')}}`;
  }

  return JSON.stringify(value) ?? 'undefined';
};

const formatPropertyValue = (value: unknown) => {
  if (value === undefined) return 'unset';
  if (typeof value === 'string') return value;

  return canonicalJson(value);
};

const diffPropertyRecord = (
  beforeRecord: Readonly<Record<string, unknown>>,
  afterRecord: Readonly<Record<string, unknown>>
) =>
  [...new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)])]
    .filter(
      (key) =>
        canonicalJson(beforeRecord[key]) !== canonicalJson(afterRecord[key])
    )
    .sort();

const cancelMatchingRecords = (
  beforeRecords: ReadonlyArray<Readonly<Record<string, unknown>>>,
  afterRecords: ReadonlyArray<Readonly<Record<string, unknown>>>
) => {
  const afterCounts = new Map<string, number>();

  for (const record of afterRecords) {
    const signature = canonicalJson(record);

    afterCounts.set(signature, (afterCounts.get(signature) ?? 0) + 1);
  }

  const unmatchedBefore: Array<Readonly<Record<string, unknown>>> = [];
  const cancelledAfter = new Map<string, number>();

  for (const record of beforeRecords) {
    const signature = canonicalJson(record);
    const remaining = afterCounts.get(signature) ?? 0;

    if (remaining > 0) {
      afterCounts.set(signature, remaining - 1);
      cancelledAfter.set(signature, (cancelledAfter.get(signature) ?? 0) + 1);
    } else {
      unmatchedBefore.push(record);
    }
  }

  const unmatchedAfter: Array<Readonly<Record<string, unknown>>> = [];

  for (const record of afterRecords) {
    const signature = canonicalJson(record);
    const toSkip = cancelledAfter.get(signature) ?? 0;

    if (toSkip > 0) {
      cancelledAfter.set(signature, toSkip - 1);
    } else {
      unmatchedAfter.push(record);
    }
  }

  return { unmatchedAfter, unmatchedBefore };
};

// `before` and `after` store `[...elementProps, ...textRunProps]`, with the
// leading `beforeElementCount` / `afterElementCount` entries belonging to the
// matched or split/joined elements. Cancelling identical records avoids false
// positives when a split shifts unchanged runs.
const formatMarkClassName: Readonly<Record<string, string>> = {
  bold: 'font-semibold',
  code: 'font-mono text-[0.9em]',
  italic: 'italic',
  strikethrough: 'line-through',
  underline: 'underline',
};

const formatMarkLabels: Readonly<Record<string, string>> = {
  bold: 'bold',
  code: 'code',
  italic: 'italic',
  strikethrough: 'strikethrough',
  underline: 'underline',
};

const extractSpanPreview = (
  snapshot: Comparison['after'],
  spans: ReadonlyArray<
    Readonly<{ from: number; root: string | null; to: number }>
  >,
  changedKeys?: readonly string[],
  targetRecord?: Readonly<Record<string, unknown>>
) => {
  const matched: string[] = [];
  const fallback: string[] = [];

  for (const span of spans) {
    const children =
      span.root === null
        ? snapshot.document.children
        : snapshot.document.roots &&
            Object.hasOwn(snapshot.document.roots, span.root)
          ? snapshot.document.roots[span.root]
          : undefined;

    if (!children) continue;

    let position = 0;
    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      const record = node as Record<string, unknown>;
      position += 1;

      if (typeof record.text === 'string') {
        const start = position;
        const end = start + record.text.length;
        position = end;

        const sliceStart = Math.max(span.from, start) - start;
        const sliceEnd = Math.min(span.to, end) - start;
        if (sliceStart < sliceEnd) {
          const text = record.text.slice(sliceStart, sliceEnd);
          fallback.push(text);
          if (
            changedKeys &&
            changedKeys.length > 0 &&
            targetRecord &&
            changedKeys.every(
              (key) =>
                canonicalJson(record[key]) === canonicalJson(targetRecord[key])
            )
          ) {
            matched.push(text);
          }
        }
      } else if (Array.isArray(record.children)) {
        for (const child of record.children) {
          visit(child);
        }
      }

      position += 1;
    };

    for (const child of children) {
      visit(child);
    }
  }

  const raw = (matched.length > 0 ? matched : fallback)
    .join('')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const characters = Array.from(raw);

  return characters.length > 120
    ? `${characters.slice(0, 119).join('').trimEnd()}…`
    : characters.join('');
};

const resolvePropertyAffectedText = (
  comparison: Comparison,
  afterSpans: ReadonlyArray<
    Readonly<{ from: number; root: string | null; to: number }>
  >,
  beforeSpans: ReadonlyArray<
    Readonly<{ from: number; root: string | null; to: number }>
  >,
  isRun: boolean,
  keys: readonly string[],
  afterRecord: Readonly<Record<string, unknown>>,
  beforeRecord: Readonly<Record<string, unknown>>
) => {
  const filterKeys = isRun ? keys : undefined;
  const afterMatch = isRun ? afterRecord : undefined;
  const beforeMatch = isRun ? beforeRecord : undefined;
  const fromAfter = extractSpanPreview(
    comparison.after,
    afterSpans,
    filterKeys,
    afterMatch
  );

  if (fromAfter) return fromAfter;

  return extractSpanPreview(
    comparison.before,
    beforeSpans,
    filterKeys,
    beforeMatch
  );
};

function PropertyChanges({
  after,
  afterElementCount,
  afterSpans,
  before,
  beforeElementCount,
  beforeSpans,
  comparison,
}: {
  after: ReadonlyArray<Readonly<Record<string, unknown>>>;
  afterElementCount: number;
  afterSpans: ReadonlyArray<
    Readonly<{ from: number; root: string | null; to: number }>
  >;
  before: ReadonlyArray<Readonly<Record<string, unknown>>>;
  beforeElementCount: number;
  beforeSpans: ReadonlyArray<
    Readonly<{ from: number; root: string | null; to: number }>
  >;
  comparison: Comparison;
}) {
  const sections: Array<{
    afterRecord: Readonly<Record<string, unknown>>;
    beforeRecord: Readonly<Record<string, unknown>>;
    isRun: boolean;
    keys: string[];
    label: string;
  }> = [];

  const beforeElements = before.slice(0, beforeElementCount);
  const afterElements = after.slice(0, afterElementCount);
  const elementDiff = cancelMatchingRecords(beforeElements, afterElements);
  const elementCount = Math.max(
    elementDiff.unmatchedBefore.length,
    elementDiff.unmatchedAfter.length
  );

  for (let index = 0; index < elementCount; index += 1) {
    const beforeElement =
      elementDiff.unmatchedBefore[index] ?? beforeElements[0] ?? {};
    const afterElement =
      elementDiff.unmatchedAfter[index] ?? afterElements[0] ?? {};
    const keys = diffPropertyRecord(beforeElement, afterElement);

    if (keys.length > 0) {
      sections.push({
        afterRecord: afterElement,
        beforeRecord: beforeElement,
        isRun: false,
        keys,
        label: elementCount > 1 ? `Element ${index + 1}` : 'Element',
      });
    }
  }

  const beforeRuns = before.slice(beforeElementCount);
  const afterRuns = after.slice(afterElementCount);
  const runDiff = cancelMatchingRecords(beforeRuns, afterRuns);
  const runCount = Math.max(
    runDiff.unmatchedBefore.length,
    runDiff.unmatchedAfter.length
  );

  for (let index = 0; index < runCount; index += 1) {
    const beforeRun = runDiff.unmatchedBefore[index] ?? {};
    const afterRun = runDiff.unmatchedAfter[index] ?? {};
    const keys = diffPropertyRecord(beforeRun, afterRun);

    if (keys.length > 0) {
      sections.push({
        afterRecord: afterRun,
        beforeRecord: beforeRun,
        isRun: true,
        keys,
        label:
          runCount > 1 ? `Text formatting ${index + 1}` : 'Text formatting',
      });
    }
  }

  if (sections.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Formatting boundaries changed across text runs.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {sections.map(({ afterRecord, beforeRecord, isRun, keys, label }) => {
        const affectedText = resolvePropertyAffectedText(
          comparison,
          afterSpans,
          beforeSpans,
          isRun,
          keys,
          afterRecord,
          beforeRecord
        );
        const isVisualMarkChange =
          isRun &&
          Boolean(affectedText) &&
          keys.every(
            (key) =>
              key in formatMarkClassName &&
              (beforeRecord[key] === undefined ||
                typeof beforeRecord[key] === 'boolean') &&
              (afterRecord[key] === undefined ||
                typeof afterRecord[key] === 'boolean')
          );

        return (
          <div key={label} className="space-y-1.5">
            {sections.length > 1 && (
              <p className="text-xs font-medium text-muted-foreground">
                {label}
              </p>
            )}
            {isVisualMarkChange ? (
              <div className="space-y-1">
                <div
                  className={cn(
                    'flex flex-wrap items-center gap-1.5 text-sm text-foreground',
                    noLigaturesClassName
                  )}
                >
                  <span
                    className={cn(
                      'rounded-xs bg-editor-delete/22 px-1',
                      keys.map((key) =>
                        beforeRecord[key] === true
                          ? formatMarkClassName[key]
                          : ''
                      )
                    )}
                  >
                    {affectedText}
                  </span>
                  <span aria-hidden="true" className="text-muted-foreground">
                    →
                  </span>
                  <span
                    className={cn(
                      'rounded-xs bg-editor-insert/22 px-1',
                      keys.map((key) =>
                        afterRecord[key] === true
                          ? formatMarkClassName[key]
                          : ''
                      )
                    )}
                  >
                    {affectedText}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {keys
                    .map((key) => {
                      const mark = formatMarkLabels[key] ?? key;

                      return afterRecord[key] === true
                        ? `Added ${mark}`
                        : `Removed ${mark}`;
                    })
                    .join(', ')}
                </p>
              </div>
            ) : (
              <>
                {affectedText && (
                  <p
                    className="truncate text-sm text-foreground"
                    title={affectedText}
                  >
                    {affectedText}
                  </p>
                )}
                <dl
                  className={cn(
                    'grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs',
                    noLigaturesClassName
                  )}
                >
                  {keys.map((key) => (
                    <React.Fragment key={key}>
                      <dt className="font-mono text-muted-foreground">{key}</dt>
                      <dd className="flex min-w-0 flex-wrap items-center gap-1 text-foreground">
                        <span className="rounded-xs bg-editor-delete/22 px-1 break-all line-through">
                          {formatPropertyValue(beforeRecord[key])}
                        </span>
                        <span aria-hidden="true">→</span>
                        <span className="rounded-xs bg-editor-insert/22 px-1 break-all">
                          {formatPropertyValue(afterRecord[key])}
                        </span>
                      </dd>
                    </React.Fragment>
                  ))}
                </dl>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

const nodePreviewText = (node: unknown): string => {
  if (!node || typeof node !== 'object') return '';
  if ('text' in node && typeof node.text === 'string') return node.text;
  if (!('children' in node) || !Array.isArray(node.children)) return '';

  const hasTextChild = node.children.some(
    (child) => child && typeof child === 'object' && 'text' in child
  );
  const parts = node.children.map(nodePreviewText);

  return hasTextChild
    ? parts.join('')
    : parts.filter((part) => part.trim().length > 0).join(' ');
};

const movedNodePreview = (
  { document }: Comparison['after'],
  root: string | null,
  path: readonly number[]
) => {
  const { roots } = document;
  const children =
    root === null
      ? document.children
      : roots && Object.hasOwn(roots, root)
        ? roots[root]
        : undefined;
  const [index, ...rest] = path;
  const block = index === undefined ? undefined : children?.[index];
  const node = block && nodeAt(block, rest);

  if (!node) return '';

  const characters = Array.from(
    nodePreviewText(node).replaceAll(/\s+/g, ' ').trim()
  );

  return characters.length > 120
    ? `${characters.slice(0, 119).join('').trimEnd()}…`
    : characters.join('');
};

function EffectDetails({
  comparison,
  effect,
}: {
  comparison: Comparison;
  effect: ComparisonEffect;
}) {
  if (effect.kind === 'text') {
    if (effect.beforeText.length === 0) {
      return <TextSide side="after" text={effect.afterText} />;
    }
    if (effect.afterText.length === 0) {
      return <TextSide side="before" text={effect.beforeText} />;
    }

    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <TextSide side="before" text={effect.beforeText} />
        <TextSide side="after" text={effect.afterText} />
      </div>
    );
  }
  if (effect.kind === 'insert') {
    return <TextSide side="after" text={effect.afterText} />;
  }
  if (effect.kind === 'delete') {
    return <TextSide side="before" text={effect.beforeText} />;
  }
  if (effect.kind === 'move') {
    if (effect.unit === 'text') {
      return (
        <div className="min-w-0 space-y-1">
          <p
            className="truncate text-sm text-foreground"
            title={effect.afterText}
          >
            {effect.afterText}
          </p>
          <p className="font-mono text-xs text-muted-foreground">Moved text</p>
        </div>
      );
    }
    if (effect.unit === 'column') {
      return (
        <p className="font-mono text-xs text-muted-foreground">
          {effect.sourceRoot ?? 'document'}:{effect.tablePath.join('.')} col{' '}
          {effect.fromIndex + 1} → col {effect.toIndex + 1}
        </p>
      );
    }
    const preview =
      movedNodePreview(
        comparison.after,
        effect.targetRoot,
        effect.targetPath
      ) ||
      movedNodePreview(comparison.before, effect.sourceRoot, effect.sourcePath);

    return (
      <div className="min-w-0 space-y-1">
        {preview && (
          <p className="truncate text-sm text-foreground" title={preview}>
            {preview}
          </p>
        )}
        <p className="font-mono text-xs text-muted-foreground">
          {effect.sourceRoot ?? 'document'}:{effect.sourcePath.join('.')} →{' '}
          {effect.targetRoot ?? 'document'}:{effect.targetPath.join('.')}
        </p>
      </div>
    );
  }
  if (effect.kind === 'property') {
    return (
      <PropertyChanges
        after={effect.afterProperties}
        afterElementCount={effect.after.length}
        afterSpans={effect.after}
        before={effect.beforeProperties}
        beforeElementCount={effect.before.length}
        beforeSpans={effect.before}
        comparison={comparison}
      />
    );
  }
  if (effect.kind === 'split' || effect.kind === 'join') {
    return (
      <p className="text-sm text-muted-foreground">
        {effect.parts} {effect.parts === 1 ? 'part' : 'parts'}
      </p>
    );
  }
  if (effect.kind === 'node-type') {
    return (
      <p className="text-sm text-muted-foreground">
        {effect.beforeType ?? 'none'} → {effect.afterType ?? 'none'}
      </p>
    );
  }
  if (effect.kind === 'wrapper') {
    return (
      <p className="text-sm text-muted-foreground">
        {effect.action === 'add' ? 'Add' : 'Remove'} {effect.type ?? 'wrapper'}
      </p>
    );
  }
  if (effect.kind === 'root-create' || effect.kind === 'root-delete') {
    return <p className="text-sm text-muted-foreground">Root: {effect.root}</p>;
  }

  return (
    <p className="text-sm text-muted-foreground">
      Document structure or child order changed.
    </p>
  );
}

export function Diff({
  activeChangeId: controlledActiveChangeId,
  className,
  comparison,
  onSelectChange,
  onSelectionChange,
}: {
  /** Highlighted group; pair it with `onSelectChange` to follow another view. */
  activeChangeId?: string | null;
  className?: string;
  comparison: Comparison;
  /** Called when the user activates a group by clicking or stepping. */
  onSelectChange?: (
    changeId: string,
    options?: Readonly<{ scroll?: boolean }>
  ) => void;
  onSelectionChange?: (changeIds: readonly string[]) => void;
}) {
  const sectionRef = React.useRef<HTMLElement>(null);
  const [filterDraft, setFilterDraft] = React.useState<{
    comparisonId: string;
    kind: 'all' | ComparisonEffect['kind'];
  }>(() => ({ comparisonId: comparison.id, kind: 'all' }));

  if (filterDraft.comparisonId !== comparison.id) {
    setFilterDraft({ comparisonId: comparison.id, kind: 'all' });
  }

  const filter =
    filterDraft.comparisonId === comparison.id ? filterDraft.kind : 'all';
  const [selectionDraft, setSelectionDraft] = React.useState<{
    comparisonId: string;
    picks: ReadonlySet<string>;
  }>(() => ({ comparisonId: comparison.id, picks: new Set() }));
  const picks =
    selectionDraft.comparisonId === comparison.id
      ? selectionDraft.picks
      : new Set<string>();
  const effectKinds = React.useMemo(
    () =>
      Array.from(
        new Set(
          comparison.changes.flatMap(({ effects }) =>
            effects.map(({ kind }) => kind)
          )
        )
      ).sort(),
    [comparison]
  );
  const activeFilter =
    filter === 'all' || effectKinds.includes(filter) ? filter : 'all';
  const visibleChanges = React.useMemo(
    () =>
      comparison.changes.filter(
        ({ effects }) =>
          activeFilter === 'all' ||
          effects.some(({ kind }) => kind === activeFilter)
      ),
    [activeFilter, comparison]
  );
  const [selectedChangeId, setSelectedChangeId] = React.useState<string | null>(
    null
  );
  const requestedChangeId =
    controlledActiveChangeId === undefined
      ? selectedChangeId
      : controlledActiveChangeId;
  const activeChangeId = visibleChanges.some(
    ({ id }) => id === requestedChangeId
  )
    ? requestedChangeId
    : (visibleChanges[0]?.id ?? null);
  const selectChange = (
    changeId: string,
    options?: Readonly<{ scroll?: boolean }>
  ) => {
    setSelectedChangeId(changeId);
    onSelectChange?.(changeId, options);
  };
  const activeIndex = Math.max(
    0,
    visibleChanges.findIndex(({ id }) => id === activeChangeId)
  );
  const totalEffects = comparison.changes.reduce(
    (total, { effects }) => total + effects.length,
    0
  );
  const visibleEffects = visibleChanges.reduce(
    (total, { effects }) =>
      total +
      (activeFilter === 'all'
        ? effects.length
        : effects.filter(({ kind }) => kind === activeFilter).length),
    0
  );
  const { changesById, requiredBy } = React.useMemo(() => {
    const dependents = new Map<string, string[]>();

    for (const change of comparison.changes) {
      for (const required of change.requiredChangeIds) {
        const list = dependents.get(required);

        if (list) {
          list.push(change.id);
        } else {
          dependents.set(required, [change.id]);
        }
      }
    }

    return {
      changesById: new Map(
        comparison.changes.map((change) => [change.id, change])
      ),
      requiredBy: dependents,
    };
  }, [comparison]);
  const selectedChangeIds = closeOverRequired(changesById, picks);

  const publishPicks = (nextPicks: ReadonlySet<string>) => {
    const selected = closeOverRequired(changesById, nextPicks);

    setSelectionDraft({ comparisonId: comparison.id, picks: nextPicks });
    onSelectionChange?.(
      comparison.changes
        .filter(({ id }) => selected.has(id))
        .map(({ id }) => id)
    );
  };

  // A pick that requires the unchecked group, directly or through a chain,
  // cannot stay selected without it.
  const uncheck = (changeId: string) => {
    const released = new Set([changeId]);
    const queue = [changeId];

    for (const id of queue) {
      for (const dependent of requiredBy.get(id) ?? []) {
        if (!released.has(dependent)) {
          released.add(dependent);
          queue.push(dependent);
        }
      }
    }

    publishPicks(new Set([...picks].filter((pick) => !released.has(pick))));
  };

  const navigate = (direction: -1 | 1) => {
    if (visibleChanges.length === 0) return;
    const nextIndex =
      (activeIndex + direction + visibleChanges.length) % visibleChanges.length;
    const next = visibleChanges[nextIndex];

    selectChange(next.id, { scroll: false });
    scrollToElement(
      Array.from(
        sectionRef.current?.querySelectorAll('[data-comparison-change]') ?? []
      ).find(
        (element) => element.getAttribute('data-comparison-change') === next.id
      ),
      prefersReducedMotion() ? 'auto' : 'smooth'
    );
  };

  const selectable = onSelectionChange !== undefined;

  return (
    <section
      ref={sectionRef}
      aria-label="Document comparison"
      className={cn('space-y-3 rounded-md border p-3', className)}
      data-comparison-id={comparison.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div aria-live="polite" className="text-sm font-medium">
          {activeFilter === 'all'
            ? `${totalEffects} ${totalEffects === 1 ? 'change' : 'changes'}`
            : `${visibleEffects} of ${totalEffects} ${totalEffects === 1 ? 'change' : 'changes'}`}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            onValueChange={(next) => {
              setFilterDraft({
                comparisonId: comparison.id,
                kind: effectKinds.find((kind) => kind === next) ?? 'all',
              });
            }}
            value={activeFilter}
          >
            <SelectTrigger aria-label="Filter comparison effects" size="sm">
              <SelectValue>
                {activeFilter === 'all'
                  ? 'All changes'
                  : effectLabels[activeFilter]}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="all">All changes</SelectItem>
              {effectKinds.map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {effectLabels[kind]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            aria-label="Previous comparison group"
            disabled={visibleChanges.length === 0}
            onClick={() => navigate(-1)}
            size="sm"
            variant="outline"
          >
            Previous
          </Button>
          <Button
            aria-label="Next comparison group"
            disabled={visibleChanges.length === 0}
            onClick={() => navigate(1)}
            size="sm"
            variant="outline"
          >
            Next
          </Button>
          {selectable && (
            <>
              <Button
                aria-label="Select filtered comparison groups"
                disabled={visibleChanges.length === 0}
                onClick={() =>
                  publishPicks(
                    new Set([...picks, ...visibleChanges.map(({ id }) => id)])
                  )
                }
                size="sm"
                variant="outline"
              >
                {activeFilter === 'all' ? 'Select all' : 'Select matching'}
              </Button>
              <Button
                aria-label="Clear comparison group selection"
                disabled={selectedChangeIds.size === 0}
                onClick={() => publishPicks(new Set())}
                size="sm"
                variant="outline"
              >
                Clear
              </Button>
            </>
          )}
        </div>
      </div>

      {comparison.diagnostics.length > 0 && (
        <div aria-label="Comparison diagnostics" className="space-y-1">
          {comparison.diagnostics.map((diagnostic, index) => (
            <p
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Diagnostics are immutable and ordered within one comparison result.
              key={index}
              className={cn(
                'rounded-md border px-2 py-1 text-xs',
                diagnostic.severity === 'warning'
                  ? 'border-amber-500/40 bg-amber-500/12 text-foreground'
                  : 'bg-muted text-muted-foreground'
              )}
              data-diagnostic={diagnostic.code}
            >
              {diagnostic.message}
            </p>
          ))}
        </div>
      )}

      {visibleChanges.length === 0 ? (
        <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
          {comparison.changes.length === 0
            ? 'No visible changes.'
            : 'No changes match this filter.'}
        </p>
      ) : (
        <ol className="space-y-3">
          {visibleChanges.map((change, index) => {
            const visibleChangeEffects =
              activeFilter === 'all'
                ? change.effects
                : change.effects.filter(({ kind }) => kind === activeFilter);

            return (
              <li
                key={change.id}
                className={cn(
                  'scroll-m-3 rounded-md border p-3',
                  change.id === activeChangeId &&
                    'border-primary ring-1 ring-primary'
                )}
                data-comparison-change={change.id}
              >
                <div className="mb-2 flex items-center gap-2 font-medium">
                  {selectable && (
                    <input
                      aria-label={`Select change ${index + 1}`}
                      checked={selectedChangeIds.has(change.id)}
                      onChange={(event) =>
                        event.target.checked
                          ? publishPicks(new Set([...picks, change.id]))
                          : uncheck(change.id)
                      }
                      type="checkbox"
                    />
                  )}
                  <button
                    aria-current={change.id === activeChangeId || undefined}
                    className="cursor-pointer hover:underline"
                    onClick={() => selectChange(change.id)}
                    type="button"
                  >
                    Change {index + 1}
                    {visibleChangeEffects.length > 1
                      ? ` (${visibleChangeEffects.length} edits)`
                      : ''}
                  </button>
                </div>
                <div className="space-y-3">
                  {visibleChangeEffects.map((effect) => (
                    <article
                      key={effect.id}
                      aria-label={effectLabels[effect.kind]}
                      className="space-y-2 rounded-md bg-muted/40 p-2"
                      data-comparison-effect={effect.id}
                      data-effect-kind={effect.kind}
                    >
                      <h3 className="text-sm font-medium">
                        {effectLabels[effect.kind]}
                      </h3>
                      <EffectDetails comparison={comparison} effect={effect} />
                    </article>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

const isInlineZeroWidth = (node: Node) =>
  (node.nodeType === Node.TEXT_NODE ||
    (node instanceof HTMLElement &&
      node.getAttribute('data-editor-node') === 'text')) &&
  (node.textContent ?? '').replaceAll('\uFEFF', '').length === 0;

const inlineSiblings = (left: HTMLElement, right: HTMLElement) => {
  const isInlineWrapper = (el: HTMLElement) =>
    el.matches('[data-editor-node="text"]') ||
    (el.tagName === 'SPAN' && el.getAttribute('contenteditable') === 'false');
  const nextSignificant = (node: Node | null) => {
    let cur = node;
    while (cur && isInlineZeroWidth(cur)) cur = cur.nextSibling;
    return cur;
  };
  const prevSignificant = (node: Node | null) => {
    let cur = node;
    while (cur && isInlineZeroWidth(cur)) cur = cur.previousSibling;
    return cur;
  };
  let cur: Node = left;
  while (
    cur.parentElement &&
    isInlineWrapper(cur.parentElement) &&
    !nextSignificant(cur.nextSibling)
  ) {
    cur = cur.parentElement;
  }
  let target: Node = right;
  while (
    target.parentElement &&
    isInlineWrapper(target.parentElement) &&
    !prevSignificant(target.previousSibling)
  ) {
    target = target.parentElement;
  }
  return nextSignificant(cur.nextSibling) === target;
};

// Change IDs are joined with spaces in `data-suggestion`, and a
// caller-supplied `userId` may itself contain spaces.
const hasChangeId = (attr: string | null, changeIds: ReadonlySet<string>) => {
  if (!attr) return false;

  for (const id of changeIds) {
    if (!id) continue;
    if (attr === id) return true;

    let offset = attr.indexOf(id);

    while (offset !== -1) {
      const beforeOk = offset === 0 || attr[offset - 1] === ' ';
      const end = offset + id.length;
      const afterOk = end === attr.length || attr[end] === ' ';

      if (beforeOk && afterOk) return true;
      offset = attr.indexOf(id, offset + 1);
    }
  }

  return false;
};

// Inline hunks are the outermost marked inline or leaf-block nodes of one
// proposal, with directly adjacent marked siblings (such as a deleted word
// followed by its replacement) merged into one stop.
const INLINE_SUGGESTION_TAGS = new Set(['A', 'DEL', 'INS', 'MARK', 'SPAN']);

const collectInlineHunks = (
  container: HTMLElement,
  changeIds: ReadonlySet<string>
) => {
  const marked = Array.from(
    container.querySelectorAll<HTMLElement>(
      '[data-suggestion-kind], [data-suggestion-kind]'
    )
  ).filter((element) =>
    hasChangeId(
      element.getAttribute('data-suggestion') ??
        element.getAttribute('data-suggestion'),
      changeIds
    )
  );
  const markedSet = new Set(marked);
  const hasMarkedDescendant = new Set<HTMLElement>();
  const hasMarkedBlockDescendant = new Set<HTMLElement>();
  const isBlockElement = (element: HTMLElement) => {
    if (element.hasAttribute('data-editor-inline')) return false;
    if (element.getAttribute('data-editor-node') === 'element') return true;
    if (element.getAttribute('data-editor-node') === 'text') return false;
    return !INLINE_SUGGESTION_TAGS.has(element.tagName);
  };
  const isWholeBlockChange = (element: HTMLElement) => {
    const kinds = (
      element.getAttribute('data-suggestion-kind') ??
      element.getAttribute('data-suggestion-kind') ??
      ''
    )
      .trim()
      .split(/\s+/u);

    return kinds.includes('insert') || kinds.includes('delete');
  };

  for (const element of marked) {
    const elementIsBlock = isBlockElement(element);
    let ancestor = element.parentElement;

    while (ancestor && ancestor !== container) {
      if (markedSet.has(ancestor)) {
        hasMarkedDescendant.add(ancestor);
        if (elementIsBlock) hasMarkedBlockDescendant.add(ancestor);
      }
      ancestor = ancestor.parentElement;
    }
  }

  const leafMarked = new Set(
    marked.filter((element) => {
      if (!isBlockElement(element)) return true;

      return (
        !hasMarkedDescendant.has(element) ||
        (isWholeBlockChange(element) && !hasMarkedBlockDescendant.has(element))
      );
    })
  );
  const hunks: HTMLElement[][] = [];

  for (const element of leafMarked) {
    let ancestor = element.parentElement;

    while (ancestor && ancestor !== container && !leafMarked.has(ancestor)) {
      ancestor = ancestor.parentElement;
    }
    if (ancestor && ancestor !== container) continue;

    const current = hunks.at(-1);
    const previous = current?.at(-1);

    if (
      current &&
      previous &&
      !isBlockElement(previous) &&
      !isBlockElement(element) &&
      inlineSiblings(previous, element)
    ) {
      current.push(element);
    } else {
      hunks.push([element]);
    }
  }

  return hunks;
};

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;

type DiffPane = 'after' | 'before';
type DiffKind = 'delete' | 'format' | 'insert' | 'structure';

const diffPanes = ['before', 'after'] as const;

const diffKindOf = (
  kind: ComparisonEffect['kind'],
  pane: DiffPane
): DiffKind => {
  if (kind === 'delete' || kind === 'insert' || kind === 'text') {
    return pane === 'before' ? 'delete' : 'insert';
  }
  if (kind === 'node-type' || kind === 'property' || kind === 'wrapper') {
    return 'format';
  }

  return 'structure';
};

const diffKindRank: Record<DiffKind, number> = {
  delete: 0,
  format: 1,
  insert: 0,
  structure: 2,
};

type PaintedNode = Readonly<{
  children?: unknown;
  id?: unknown;
  text?: unknown;
}>;

type SplitTextDecoration = Readonly<{
  attributes: Readonly<Record<string, string>>;
  key: string;
  range: Readonly<{
    anchor: Readonly<{ offset: number; path: readonly number[] }>;
    focus: Readonly<{ offset: number; path: readonly number[] }>;
  }>;
}>;

type SplitPaint = Readonly<{
  blocks: ReadonlyMap<
    string,
    Readonly<{ effectId: string; hunkId: string; kind: DiffKind }>
  >;
  texts: ReadonlyMap<string, readonly SplitTextDecoration[]>;
  topLevel: ReadonlyArray<Readonly<{ id: string | null; span: number[] }>>;
}>;

const childrenOf = (node: PaintedNode): readonly PaintedNode[] =>
  Array.isArray(node.children) ? node.children : [];

const tokenSizes = new WeakMap<object, number>();

// Each node opens and closes with one token, and text adds one per UTF-16
// unit, matching the coordinate that comparison spans use.
const tokenSizeOf = (node: PaintedNode): number => {
  const cached = tokenSizes.get(node);

  if (cached !== undefined) return cached;

  const size =
    typeof node.text === 'string'
      ? node.text.length + 2
      : childrenOf(node).reduce(
          (total, child) => total + tokenSizeOf(child),
          2
        );

  tokenSizes.set(node, size);

  return size;
};

// Maps one side of every change onto a preview document: whole elements a
// span covers get block attributes, and text inside a partly covered element
// gets range decorations. Keys are node paths joined with commas.
const paintSplitSide = (
  children: readonly PaintedNode[],
  comparison: Comparison,
  pane: DiffPane
): SplitPaint => {
  const spans = comparison.changes.flatMap((change) =>
    change.effects.flatMap((effect) =>
      effect[pane].flatMap(({ from, root, to }) =>
        root === null
          ? [
              {
                effectId: effect.id,
                from,
                hunkId: change.id,
                kind: diffKindOf(effect.kind, pane),
                to,
              },
            ]
          : []
      )
    )
  );
  const blocks = new Map<
    string,
    { effectId: string; hunkId: string; kind: DiffKind }
  >();
  const texts = new Map<string, SplitTextDecoration[]>();
  let position = 0;

  const visit = (
    node: PaintedNode,
    path: number[],
    covered: ReadonlySet<(typeof spans)[number]>
  ) => {
    const key = path.join(',');
    const from = position;

    position += 1;

    if (typeof node.text === 'string') {
      const contentFrom = position;

      position += node.text.length;

      for (const span of spans) {
        const start = Math.max(span.from, contentFrom) - contentFrom;
        const end = Math.min(span.to, position) - contentFrom;

        if (covered.has(span) || start >= end) continue;

        const decorations = texts.get(key) ?? [];

        decorations.push({
          attributes: {
            'data-diff-effect-id': span.effectId,
            'data-diff-hunk-id': span.hunkId,
            'data-diff-kind': span.kind,
            'data-diff-side': pane,
          },
          key: `${span.effectId}:${key}:${start}`,
          range: {
            anchor: { offset: start, path },
            focus: { offset: end, path },
          },
        });
        texts.set(key, decorations);
      }
    } else {
      const to = from + tokenSizeOf(node);
      const coveredHere = new Set(covered);

      for (const span of spans) {
        if (covered.has(span) || span.from > from || span.to < to) continue;

        const painted = blocks.get(key);

        coveredHere.add(span);
        if (!painted || diffKindRank[span.kind] < diffKindRank[painted.kind]) {
          blocks.set(key, {
            effectId: span.effectId,
            hunkId: span.hunkId,
            kind: span.kind,
          });
        }
      }

      childrenOf(node).forEach((child, index) => {
        visit(child, [...path, index], coveredHere);
      });
    }

    position += 1;
  };

  const topLevel = children.map((node, index) => {
    const from = position;

    visit(node, [index], new Set());

    return {
      id: typeof node.id === 'string' ? node.id : null,
      span: [from, position],
    };
  });

  return { blocks, texts, topLevel };
};

const splitPaints = new WeakMap<
  object,
  Readonly<{ comparison: Comparison; paint: SplitPaint; pane: DiffPane }>
>();

const splitPaintOf = (
  children: readonly PaintedNode[],
  comparison: Comparison,
  pane: DiffPane
) => {
  const cached = splitPaints.get(children);

  if (cached?.comparison === comparison && cached.pane === pane) {
    return cached.paint;
  }

  const paint = paintSplitSide(children, comparison, pane);

  splitPaints.set(children, { comparison, paint, pane });

  return paint;
};

const IGNORED_BLOCK_DIFF_KEYS = new Set([
  'authored',
  'children',
  'id',
  'stateVersion',
  'type',
]);

const DIFF_KEY_LABELS: Readonly<Record<string, string>> = {
  latex: 'formula',
  selectedTier: 'tier',
  stateMode: 'mode',
};

const DIFF_ENUM_LABELS: Readonly<Record<string, string>> = {
  active: 'Active',
  all: 'All',
  annual: 'Annual',
  blocked: 'Blocked',
  document: 'Collaborative',
  done: 'Done',
  enterprise: 'Enterprise',
  in_progress: 'In progress',
  local: 'Personal',
  monthly: 'Monthly',
  pro: 'Pro',
  starter: 'Starter',
  todo: 'To do',
  yearly: 'Yearly',
};

const SPEC_DISPLAY_PROP_KEYS = [
  'title',
  'subtitle',
  'label',
  'content',
  'value',
  'caption',
  'description',
] as const;

const isPlainRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const truncateSummaryToken = (value: string, maxLength = 24) => {
  const normalized = value.replaceAll(/\s+/gu, ' ').trim();

  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength - 1).trimEnd()}…`
    : normalized;
};

const humanizeDiffKey = (key: string) =>
  DIFF_KEY_LABELS[key] ??
  key
    .replace(/^\//u, '')
    .replaceAll('_', ' ')
    .replaceAll(/([a-z])([A-Z])/gu, '$1 $2')
    .toLowerCase();

const formatDiffScalar = (value: unknown, key?: string): string | null => {
  if (value === undefined || value === null) return 'unset';
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') {
    if (key === 'stateMode' && value in DIFF_ENUM_LABELS) {
      return DIFF_ENUM_LABELS[value];
    }
    const lower = value.toLowerCase();
    if (value === lower && lower in DIFF_ENUM_LABELS) {
      return DIFF_ENUM_LABELS[lower];
    }

    return truncateSummaryToken(value) || 'empty';
  }

  return null;
};

const collectStateDiffEntries = (
  beforeState: Readonly<Record<string, unknown>>,
  afterState: Readonly<Record<string, unknown>>,
  prefix: string,
  depth: number,
  out: string[]
) => {
  if (depth > 3) return;

  for (const key of diffPropertyRecord(beforeState, afterState)) {
    const beforeVal = beforeState[key];
    const afterVal = afterState[key];
    const label = prefix
      ? `${prefix}.${humanizeDiffKey(key)}`
      : humanizeDiffKey(key);
    const beforeScalar = formatDiffScalar(beforeVal, key);
    const afterScalar = formatDiffScalar(afterVal, key);

    if (beforeScalar !== null && afterScalar !== null) {
      out.push(`${label}: ${beforeScalar} → ${afterScalar}`);
      continue;
    }

    if (isPlainRecord(beforeVal) && isPlainRecord(afterVal)) {
      collectStateDiffEntries(beforeVal, afterVal, label, depth + 1, out);
      continue;
    }

    if (Array.isArray(beforeVal) && Array.isArray(afterVal)) {
      const beforeItems = beforeVal.filter(isPlainRecord);
      const afterItems = afterVal.filter(isPlainRecord);
      if (
        beforeItems.length === beforeVal.length &&
        afterItems.length === afterVal.length &&
        beforeItems.length > 0 &&
        afterItems.length > 0
      ) {
        const beforeById = new Map(
          beforeItems.flatMap((item, index) => [
            [typeof item.id === 'string' ? item.id : String(index), item],
          ])
        );
        const itemChanges: string[] = [];

        afterItems.forEach((afterItem, index) => {
          const id =
            typeof afterItem.id === 'string' ? afterItem.id : String(index);
          const beforeItem = beforeById.get(id);
          if (!beforeItem) return;

          const itemName =
            typeof afterItem.title === 'string'
              ? truncateSummaryToken(afterItem.title, 18)
              : typeof afterItem.label === 'string'
                ? truncateSummaryToken(afterItem.label, 18)
                : typeof afterItem.name === 'string'
                  ? truncateSummaryToken(afterItem.name, 18)
                  : label;

          for (const field of diffPropertyRecord(beforeItem, afterItem)) {
            const b = formatDiffScalar(beforeItem[field], field);
            const a = formatDiffScalar(afterItem[field], field);
            if (b !== null && a !== null) {
              itemChanges.push(`${itemName}: ${b} → ${a}`);
            }
          }
        });

        if (itemChanges.length > 0 && itemChanges.length <= 2) {
          out.push(...itemChanges);
        } else if (itemChanges.length > 2) {
          out.push(`${label}: ${itemChanges.length} updated`);
        } else if (beforeVal.length !== afterVal.length) {
          out.push(`${label}: ${beforeVal.length} → ${afterVal.length}`);
        } else {
          out.push(`${label} updated`);
        }
      } else if (beforeVal.length !== afterVal.length) {
        out.push(`${label}: ${beforeVal.length} → ${afterVal.length}`);
      } else {
        out.push(`${label} updated`);
      }
      continue;
    }

    out.push(`${label} updated`);
  }
};

const summarizeSpecDiff = (
  beforeSpec: Readonly<Record<string, unknown>>,
  afterSpec: Readonly<Record<string, unknown>>,
  hasTopLevelTitleDiff: boolean,
  out: string[]
) => {
  if (
    !hasTopLevelTitleDiff &&
    canonicalJson(beforeSpec.title) !== canonicalJson(afterSpec.title)
  ) {
    const b = formatDiffScalar(beforeSpec.title);
    const a = formatDiffScalar(afterSpec.title);
    if (b !== null && a !== null) out.push(`title: ${b} → ${a}`);
  }
  if (
    canonicalJson(beforeSpec.subtitle) !== canonicalJson(afterSpec.subtitle)
  ) {
    const b = formatDiffScalar(beforeSpec.subtitle);
    const a = formatDiffScalar(afterSpec.subtitle);
    if (b !== null && a !== null) out.push(`subtitle: ${b} → ${a}`);
  }

  const beforeState = isPlainRecord(beforeSpec.state) ? beforeSpec.state : {};
  const afterState = isPlainRecord(afterSpec.state) ? afterSpec.state : {};
  if (canonicalJson(beforeState) !== canonicalJson(afterState)) {
    collectStateDiffEntries(beforeState, afterState, '', 0, out);
  }

  const beforeElements = isPlainRecord(beforeSpec.elements)
    ? beforeSpec.elements
    : {};
  const afterElements = isPlainRecord(afterSpec.elements)
    ? afterSpec.elements
    : {};
  if (canonicalJson(beforeElements) !== canonicalJson(afterElements)) {
    const beforeKeys = new Set(Object.keys(beforeElements));
    const afterKeys = new Set(Object.keys(afterElements));
    let added = 0;
    let removed = 0;
    let updated = 0;
    const propDeltas: string[] = [];

    for (const key of afterKeys) {
      if (!beforeKeys.has(key)) {
        added += 1;
      } else if (
        canonicalJson(beforeElements[key]) !== canonicalJson(afterElements[key])
      ) {
        updated += 1;
        const bEl = isPlainRecord(beforeElements[key])
          ? beforeElements[key]
          : null;
        const aEl = isPlainRecord(afterElements[key])
          ? afterElements[key]
          : null;
        const bProps = isPlainRecord(bEl?.props) ? bEl.props : null;
        const aProps = isPlainRecord(aEl?.props) ? aEl.props : null;
        if (bProps && aProps) {
          for (const propKey of SPEC_DISPLAY_PROP_KEYS) {
            if (
              canonicalJson(bProps[propKey]) !== canonicalJson(aProps[propKey])
            ) {
              const b = formatDiffScalar(bProps[propKey]);
              const a = formatDiffScalar(aProps[propKey]);
              if (b !== null && a !== null) {
                propDeltas.push(`${propKey}: ${b} → ${a}`);
              }
            }
          }
        }
      }
    }
    for (const key of beforeKeys) {
      if (!afterKeys.has(key)) removed += 1;
    }

    if (out.length === 0) {
      if (
        added === 0 &&
        removed === 0 &&
        propDeltas.length > 0 &&
        propDeltas.length <= 2
      ) {
        out.push(...propDeltas);
      } else if (added > 0 && removed === 0 && updated === 0) {
        out.push(`+${added} ${added === 1 ? 'component' : 'components'}`);
      } else if (removed > 0 && added === 0 && updated === 0) {
        out.push(`-${removed} ${removed === 1 ? 'component' : 'components'}`);
      } else if (added === 0 && removed === 0 && updated > 0 && updated <= 4) {
        out.push(
          updated === 1
            ? '1 component updated'
            : `${updated} components updated`
        );
      } else {
        out.push('layout updated');
      }
    }
  } else if (
    out.length === 0 &&
    canonicalJson(beforeSpec.root) !== canonicalJson(afterSpec.root)
  ) {
    out.push('layout updated');
  }
};

export const summarizeBlockPropertyDiff = (
  beforeRecord: Readonly<Record<string, unknown>>,
  afterRecord: Readonly<Record<string, unknown>>
): string | null => {
  const changedKeys = diffPropertyRecord(beforeRecord, afterRecord).filter(
    (key) => !IGNORED_BLOCK_DIFF_KEYS.has(key)
  );
  const entries: string[] = [];
  const hasTopLevelTitleDiff = changedKeys.includes('title');

  for (const key of changedKeys) {
    const beforeVal = beforeRecord[key];
    const afterVal = afterRecord[key];

    if (
      key === 'spec' &&
      (isPlainRecord(beforeVal) || isPlainRecord(afterVal))
    ) {
      summarizeSpecDiff(
        isPlainRecord(beforeVal) ? beforeVal : {},
        isPlainRecord(afterVal) ? afterVal : {},
        hasTopLevelTitleDiff,
        entries
      );
      continue;
    }

    const beforeScalar = formatDiffScalar(beforeVal, key);
    const afterScalar = formatDiffScalar(afterVal, key);

    if (beforeScalar !== null && afterScalar !== null) {
      entries.push(`${humanizeDiffKey(key)}: ${beforeScalar} → ${afterScalar}`);
    } else {
      entries.push(`${humanizeDiffKey(key)} updated`);
    }
  }

  if (
    entries.length === 0 &&
    canonicalJson(beforeRecord.stateVersion) !==
      canonicalJson(afterRecord.stateVersion)
  ) {
    const b = formatDiffScalar(beforeRecord.stateVersion);
    const a = formatDiffScalar(afterRecord.stateVersion);
    if (b !== null && a !== null) entries.push(`version: ${b} → ${a}`);
  }

  if (entries.length === 0) return null;

  const visible = entries.slice(0, 2).join(' · ');

  return entries.length > 2
    ? `${visible} (+${entries.length - 2} more)`
    : visible;
};

type DiffChangeKind = 'delete' | 'edit' | 'insert';

const formatChangeBadge = (
  kind: DiffChangeKind,
  summary: string | null
): string => {
  if (kind === 'insert') return 'Added';
  if (kind === 'delete') return 'Removed';

  return summary ? `Edited · ${summary}` : 'Edited';
};

const summarizeEffect = (effect: ComparisonEffect): string | null => {
  if (effect.kind === 'property') {
    return summarizeBlockPropertyDiff(
      effect.beforeProperties[0] ?? {},
      effect.afterProperties[0] ?? {}
    );
  }
  if (effect.kind === 'node-type') {
    return `${effect.beforeType ?? 'block'} → ${effect.afterType ?? 'block'}`;
  }

  return null;
};

const isCodeBlockType = (type: unknown) => type === 'codeBlock';

export type SplitCodeLine = Readonly<{
  end: number;
  lineNumber: number;
  start: number;
  text: string;
}>;

export type SplitCodeRow = Readonly<{
  after: SplitCodeLine | null;
  before: SplitCodeLine | null;
  kind: 'delete' | 'insert' | 'modify' | 'unchanged';
}>;

type LineEdit = 'delete' | 'equal' | 'insert';

const codeLinesOf = (text: string) => {
  const lines: SplitCodeLine[] = [];
  let start = 0;

  for (const [index, line] of text.split('\n').entries()) {
    lines.push({
      end: start + line.length,
      lineNumber: index + 1,
      start,
      text: line,
    });
    start += line.length + 1;
  }

  return lines;
};

const MAX_LINE_EDITS = 1000;

// Myers' O(ND) shortest edit script over whole lines. Each round keeps only
// its own diagonals, so memory stays O(D²); `null` past `MAX_LINE_EDITS`.
const shortestLineEdits = (
  before: readonly string[],
  after: readonly string[]
): LineEdit[] | null => {
  const max = Math.min(before.length + after.length, MAX_LINE_EDITS);
  const offset = max + 1;
  const frontier = new Int32Array(2 * max + 3);
  const rounds: Int32Array[] = [];

  for (let d = 0; d <= max; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d ||
        (k !== d && frontier[offset + k - 1] < frontier[offset + k + 1])
          ? frontier[offset + k + 1]
          : frontier[offset + k - 1] + 1;
      let y = x - k;

      while (x < before.length && y < after.length && before[x] === after[y]) {
        x += 1;
        y += 1;
      }
      frontier[offset + k] = x;

      if (x >= before.length && y >= after.length) {
        rounds.push(frontier.slice(offset - d, offset + d + 1));

        return backtrackLineEdits(rounds, before.length, after.length);
      }
    }
    rounds.push(frontier.slice(offset - d, offset + d + 1));
  }

  return null;
};

const backtrackLineEdits = (
  rounds: readonly Int32Array[],
  beforeLength: number,
  afterLength: number
) => {
  const edits: LineEdit[] = [];
  let x = beforeLength;
  let y = afterLength;

  for (let d = rounds.length - 1; d > 0; d -= 1) {
    const previous = rounds[d - 1];
    const k = x - y;
    const down =
      k === -d ||
      (k !== d && previous[k - 1 + d - 1] < previous[k + 1 + d - 1]);
    const previousK = down ? k + 1 : k - 1;
    const previousX = previous[previousK + d - 1];
    const moveX = down ? previousX : previousX + 1;

    while (x > moveX) {
      edits.push('equal');
      x -= 1;
      y -= 1;
    }
    edits.push(down ? 'insert' : 'delete');
    x = previousX;
    y = previousX - previousK;
  }

  for (; x > 0; x -= 1) edits.push('equal');

  return edits.reverse();
};

const lineTokensOf = (text: string) => new Set(text.match(/[A-Za-z0-9_]+/gu));

const lineTokenSimilarity = (left: string, right: string) => {
  const leftTokens = lineTokensOf(left);
  const rightTokens = lineTokensOf(right);

  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;

  let shared = 0;

  for (const token of leftTokens) {
    if (rightTokens.has(token)) shared += 1;
  }

  return Math.round((shared * 200) / (leftTokens.size + rightTokens.size));
};

const lineDiffIdsOf = (
  line: SplitCodeLine,
  ranges: readonly CodeDiffRange[]
) => {
  const effects = new Set<string>();
  const hunks = new Set<string>();

  for (const { attributes, end, start } of ranges) {
    if (start < line.end && end > line.start) {
      const effectId = attributes['data-diff-effect-id'];
      const hunkId = attributes['data-diff-hunk-id'];

      if (typeof effectId === 'string') effects.add(effectId);
      if (typeof hunkId === 'string') hunks.add(hunkId);
    }
  }

  return { effects, hunks };
};

const sharedIdCount = (
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
) => {
  let count = 0;

  for (const id of left) {
    if (right.has(id)) count += 1;
  }

  return count;
};

// Monotone maximum-weight pairing for one deleted/inserted line run. When
// comparison diff ranges are provided, lines sharing a comparison effect/hunk
// id always pair together so Split matches Unified's word-diff pairs.
const pairChangedLineRun = (
  deleted: readonly SplitCodeLine[],
  inserted: readonly SplitCodeLine[],
  pairHints?: Readonly<{
    after: readonly CodeDiffRange[];
    before: readonly CodeDiffRange[];
  }>
): Array<readonly [number, number]> => {
  const m = deleted.length;
  const n = inserted.length;

  if (m === 0 || n === 0) return [];
  if (m === 1 && n === 1) return [[0, 0]];
  if (m * n > 400) {
    return Array.from({ length: Math.min(m, n) }, (_, index) => [index, index]);
  }

  const deletedIds = pairHints
    ? deleted.map((line) => lineDiffIdsOf(line, pairHints.before))
    : null;
  const insertedIds = pairHints
    ? inserted.map((line) => lineDiffIdsOf(line, pairHints.after))
    : null;
  const weights: number[][] = Array.from({ length: m }, (_del, d) =>
    Array.from({ length: n }, (_ins, i) => {
      const similarity = lineTokenSimilarity(deleted[d].text, inserted[i].text);

      if (deletedIds && insertedIds) {
        const sharedEffects = sharedIdCount(
          deletedIds[d].effects,
          insertedIds[i].effects
        );
        const sharedHunks = sharedIdCount(
          deletedIds[d].hunks,
          insertedIds[i].hunks
        );

        if (sharedEffects > 0 || sharedHunks > 0) {
          return sharedEffects * 10_000 + sharedHunks * 1000 + similarity + 1;
        }
        // When the deleted line shares an effect/hunk with some other inserted
        // line in this run, never let a pure insertion steal its slot.
        if (
          insertedIds.some(
            (ids) =>
              sharedIdCount(deletedIds[d].effects, ids.effects) > 0 ||
              sharedIdCount(deletedIds[d].hunks, ids.hunks) > 0
          )
        ) {
          return 0;
        }
      }

      return similarity >= 20 ? similarity : 0;
    })
  );

  // If no pair met the similarity/hint threshold, preserve 1-to-1 zip order.
  if (weights.every((row) => row.every((weight) => weight === 0))) {
    return Array.from({ length: Math.min(m, n) }, (_, index) => [index, index]);
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array.from({ length: n + 1 }, () => 0)
  );

  for (let d = m - 1; d >= 0; d -= 1) {
    for (let i = n - 1; i >= 0; i -= 1) {
      let best = Math.max(dp[d + 1][i], dp[d][i + 1]);
      const match = weights[d][i];

      if (match > 0) {
        best = Math.max(best, match + dp[d + 1][i + 1]);
      }
      dp[d][i] = best;
    }
  }

  const pairs: Array<readonly [number, number]> = [];
  let d = 0;
  let i = 0;

  while (d < m && i < n) {
    if (weights[d][i] > 0 && dp[d][i] === weights[d][i] + dp[d + 1][i + 1]) {
      pairs.push([d, i]);
      d += 1;
      i += 1;
    } else if (dp[d + 1][i] >= dp[d][i + 1]) {
      d += 1;
    } else {
      i += 1;
    }
  }

  return pairs;
};

/**
 * Aligns two code texts line by line for the split view: equal lines share a
 * row, deleted and inserted lines in a run pair by comparison diff identity
 * (or token similarity) as `modify` rows, and unmatched lines face a `null`
 * spacer.
 */
export const pairSplitCodeLines = (
  beforeText: string,
  afterText: string,
  pairHints?: Readonly<{
    after: readonly CodeDiffRange[];
    before: readonly CodeDiffRange[];
  }>
): SplitCodeRow[] => {
  const before = codeLinesOf(beforeText);
  const after = codeLinesOf(afterText);
  let prefix = 0;

  while (
    prefix < before.length &&
    prefix < after.length &&
    before[prefix].text === after[prefix].text
  ) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix].text ===
      after[after.length - 1 - suffix].text
  ) {
    suffix += 1;
  }

  const middleBefore = before.slice(prefix, before.length - suffix);
  const middleAfter = after.slice(prefix, after.length - suffix);
  const edits = shortestLineEdits(
    middleBefore.map(({ text }) => text),
    middleAfter.map(({ text }) => text)
  ) ?? [
    ...middleBefore.map((): LineEdit => 'delete'),
    ...middleAfter.map((): LineEdit => 'insert'),
  ];
  const rows: SplitCodeRow[] = before.slice(0, prefix).map((line, index) => ({
    after: after[index],
    before: line,
    kind: 'unchanged',
  }));
  const deleted: SplitCodeLine[] = [];
  const inserted: SplitCodeLine[] = [];

  const flush = () => {
    const matched = pairChangedLineRun(deleted, inserted, pairHints);
    let nextD = 0;
    let nextI = 0;

    for (const [matchD, matchI] of [
      ...matched,
      [deleted.length, inserted.length] as const,
    ]) {
      while (nextD < matchD) {
        rows.push({
          after: null,
          before: deleted[nextD],
          kind: 'delete',
        });
        nextD += 1;
      }
      while (nextI < matchI) {
        rows.push({
          after: inserted[nextI],
          before: null,
          kind: 'insert',
        });
        nextI += 1;
      }
      if (matchD < deleted.length && matchI < inserted.length) {
        rows.push({
          after: inserted[matchI],
          before: deleted[matchD],
          kind: 'modify',
        });
        nextD += 1;
        nextI += 1;
      }
    }
    deleted.length = 0;
    inserted.length = 0;
  };

  let beforeIndex = 0;
  let afterIndex = 0;

  for (const edit of edits) {
    if (edit === 'delete') {
      deleted.push(middleBefore[beforeIndex]);
      beforeIndex += 1;
    } else if (edit === 'insert') {
      inserted.push(middleAfter[afterIndex]);
      afterIndex += 1;
    } else {
      flush();
      rows.push({
        after: middleAfter[afterIndex],
        before: middleBefore[beforeIndex],
        kind: 'unchanged',
      });
      beforeIndex += 1;
      afterIndex += 1;
    }
  }
  flush();

  for (let index = suffix; index > 0; index -= 1) {
    rows.push({
      after: after[after.length - index],
      before: before[before.length - index],
      kind: 'unchanged',
    });
  }

  return rows;
};

type SplitCodeLayout = Readonly<{
  pairIndex: number;
  rows: readonly SplitCodeRow[];
  /** This pane's code, so a block whose rendered text differs stays unpaired. */
  text: string;
}>;

/**
 * One changed code block of the comparison as Unified rows: a paired block
 * (`modify`) or a whole inserted or deleted one, with each side's diff ranges.
 */
type UnifiedCodeLayout = Readonly<{
  ids: Readonly<Record<DiffPane, string | null>>;
  kind: 'delete' | 'insert' | 'modify';
  ranges: Readonly<Record<DiffPane, readonly CodeDiffRange[]>>;
  rows: readonly SplitCodeRow[];
  text: Readonly<Record<DiffPane, string>>;
}>;

type CodeLayouts = Readonly<{
  split: Readonly<Record<DiffPane, ReadonlyMap<number, SplitCodeLayout>>>;
  unified: readonly UnifiedCodeLayout[];
}>;

const noCodeLayouts: CodeLayouts = {
  split: { after: new Map(), before: new Map() },
  unified: [],
};

type TextRange = Readonly<{ end: number; start: number }>;
type SyntaxToken = TextRange & Readonly<{ className: string }>;
type CodeDiffRange = TextRange &
  Readonly<{ attributes: SplitTextDecoration['attributes'] }>;
type HighlightNodes = ReturnType<
  CodeHighlightLowlight['highlight']
>['children'];

const syntaxTokensOf = (
  lowlight: CodeHighlightLowlight | null,
  language: string | null,
  text: string
) => {
  const tokens: SyntaxToken[] = [];

  if (
    !lowlight ||
    !language ||
    language === 'plaintext' ||
    !lowlight.registered(language)
  ) {
    return tokens;
  }

  let nodes: HighlightNodes;

  try {
    nodes = lowlight.highlight(language, text).children;
  } catch {
    return tokens;
  }

  let position = 0;

  const visit = (children: HighlightNodes, classes: readonly string[]) => {
    for (const node of children) {
      if (node.type === 'element') {
        const className = node.properties?.className;

        visit(node.children ?? [], [
          ...classes,
          ...(Array.isArray(className)
            ? className.map(String)
            : typeof className === 'string'
              ? [className]
              : []),
        ]);
      } else if (node.type === 'text' && typeof node.value === 'string') {
        const end = position + node.value.length;

        if (classes.length > 0 && end > position) {
          tokens.push({ className: classes.join(' '), end, start: position });
        }
        position = end;
      }
    }
  };

  visit(nodes, []);

  return tokens;
};

const subscribeNothing = () => () => {};

const useCodeHighlightState = (
  editor: Editor
): CodeHighlightPluginState | null => {
  const subscribe = React.useCallback(
    (onChange: () => void) =>
      hasPlugin(editor, CodeHighlightPlugin)
        ? getPluginStore(editor, CodeHighlightPlugin).subscribe(onChange)
        : subscribeNothing(),
    [editor]
  );
  const read = () =>
    hasPlugin(editor, CodeHighlightPlugin)
      ? getPluginStore(editor, TypedCodeHighlightPlugin).get()
      : null;

  return React.useSyncExternalStore(subscribe, read, read);
};

const codeRowTint = {
  after: codeDiffInsertTint,
  before: codeDiffDeleteTint,
} as const;

const codeGutterBg = {
  after: {
    changed: codeDiffInsertTint,
    unchanged: 'bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]',
  },
  before: {
    changed: codeDiffDeleteTint,
    unchanged: 'bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]',
  },
} as const;

// Opaque 18% word-change fill so intra-line emphasis never stacks alpha on top
// of the 10% row tint and keeps every syntax token >=4.5:1 WCAG AA. Inserted
// words underline and deleted words strike through, so neither relies on color
// alone across Unified and Split.
const codeChangeMark = {
  after:
    'bg-[color-mix(in_oklab,var(--editor-insert)_18%,color-mix(in_oklab,var(--muted)_50%,var(--background)))]! underline decoration-emerald-800 dark:decoration-emerald-300 decoration-[1.5px] underline-offset-2',
  before:
    'bg-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_18%,color-mix(in_oklab,var(--muted)_50%,var(--background)))]! line-through decoration-rose-900/75 dark:decoration-rose-300/75',
} as const;

// 2px left rules >=3:1 against the row tint (WCAG 1.4.11); unchanged and
// spacer rows keep a transparent rule so gutters align.
const codeRowRule = {
  after: 'border-s-emerald-700 dark:border-s-emerald-400',
  before: 'border-s-rose-700 dark:border-s-rose-400',
} as const;

const codeDiffRangesOf = (
  block: PaintedNode,
  blockIndex: number,
  texts: SplitPaint['texts']
): CodeDiffRange[] => {
  const ranges: CodeDiffRange[] = [];
  let leafStart = 0;

  childrenOf(block).forEach((child, index) => {
    for (const { attributes, range } of texts.get(`${blockIndex},${index}`) ??
      []) {
      ranges.push({
        attributes,
        end: leafStart + Math.max(range.anchor.offset, range.focus.offset),
        start: leafStart + Math.min(range.anchor.offset, range.focus.offset),
      });
    }
    leafStart += typeof child.text === 'string' ? child.text.length : 0;
  });

  return ranges;
};

// Clips block-wide diff ranges on a paired `modify` row against the pair's
// shared prefix and suffix so identical text at the start or end of both lines
// never paints as changed.
const clipModifyRowRanges = (
  row: SplitCodeRow,
  pane: DiffPane,
  ranges: readonly CodeDiffRange[]
): readonly CodeDiffRange[] => {
  if (row.kind !== 'modify' || !row.before || !row.after) return ranges;

  const left = row.before.text;
  const right = row.after.text;
  let prefix = 0;

  while (
    prefix < left.length &&
    prefix < right.length &&
    left[prefix] === right[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  if (prefix === 0 && suffix === 0) return ranges;

  const line = row[pane];

  if (!line) return ranges;

  const diffStart = line.start + prefix;
  const diffEnd = line.end - suffix;

  return ranges.flatMap((range) => {
    if (range.end <= line.start || range.start >= line.end) return [range];

    const start = Math.max(range.start, diffStart);
    const end = Math.min(range.end, diffEnd);

    return end > start ? [{ ...range, end, start }] : [];
  });
};

// Hunk navigation keeps references to the outer spans. Loading syntax
// should only change their children, never split a measured hunk.
const codeSegmentsOf = (
  line: SplitCodeLine,
  tokens: readonly SyntaxToken[],
  ranges: readonly CodeDiffRange[]
) => {
  const overlaps = ({ end, start }: TextRange) =>
    start < line.end && end > line.start;
  const lineTokens = tokens.filter(overlaps);
  const lineRanges = ranges.filter(overlaps).reverse();
  const cuts = new Set([line.start, line.end]);
  for (const { end, start } of lineRanges) {
    cuts.add(Math.max(start, line.start));
    cuts.add(Math.min(end, line.end));
  }
  const points = [...cuts].sort((a, b) => a - b);
  const slice = (a: number, b: number) =>
    line.text.slice(a - line.start, b - line.start);
  return points.slice(1).map((end, index) => {
    const start = points[index];
    const diff = lineRanges.find(
      (r) => r.start <= start && r.end >= end
    )?.attributes;
    const text: React.ReactNode[] = [];
    let pos = start;
    for (const token of lineTokens) {
      if (token.start >= end) break;
      if (token.end <= start) continue;
      if (token.start > pos) text.push(slice(pos, token.start));
      pos = Math.min(end, token.end);
      text.push(
        <span
          key={token.start}
          className={token.className}
          data-code-block-syntax=""
        >
          {slice(Math.max(start, token.start), pos)}
        </span>
      );
    }
    if (pos < end) text.push(slice(pos, end));
    return { diff, start, text };
  });
};

// A changed empty line holds no characters to paint, so it borrows the diff
// range of the newline next to it to stay a hunk stop.
const emptyLineDiffOf = (
  line: SplitCodeLine,
  ranges: readonly CodeDiffRange[]
) =>
  [line.end, line.start - 1].flatMap(
    (position) =>
      ranges.find(({ end, start }) => start <= position && position < end) ?? []
  )[0]?.attributes;

// The gutter uses attributes so copying the code omits line numbers and signs.
function CodeDiffLineRow({
  dualLineNumbers = false,
  pane,
  ranges,
  row,
  tokens,
}: {
  dualLineNumbers?: boolean;
  pane: DiffPane;
  ranges: readonly CodeDiffRange[];
  row: SplitCodeRow;
  tokens: readonly SyntaxToken[];
}) {
  const line = row[pane];

  if (!line) {
    return (
      <span
        aria-hidden="true"
        className="flex min-h-5 w-full min-w-full border-s-2 border-s-transparent select-none"
        data-diff-code-spacer="true"
        data-slot="diff-code-row"
      >
        <span
          className={cn(
            'inline-flex shrink-0 items-start self-stretch border-e border-border/50',
            codeGutterBg[pane].unchanged
          )}
          data-slot="diff-code-gutter"
        >
          <span className="w-8 shrink-0 pe-1.5" />
          <span className="w-3.5 shrink-0" />
        </span>
        <span className="block min-w-0 flex-1 bg-[repeating-linear-gradient(135deg,var(--border)_0_1px,transparent_1px_8px)] opacity-60" />
      </span>
    );
  }

  const changed = row.kind !== 'unchanged';
  const sign = changed ? (pane === 'before' ? '-' : '+') : '';
  const beforeLineNumber =
    !changed || pane === 'before' ? row.before?.lineNumber : undefined;
  const afterLineNumber =
    !changed || pane === 'after' ? row.after?.lineNumber : undefined;
  const lineNumberTone = changed ? 'text-foreground/75' : 'text-foreground/65';
  const emptyDiff =
    changed && line.text.length === 0
      ? emptyLineDiffOf(line, ranges)
      : undefined;

  return (
    <span
      className={cn(
        'flex min-h-5 w-full min-w-full items-start border-s-2',
        changed
          ? [codeRowRule[pane], codeRowTint[pane], codeDiffSyntaxClassName]
          : 'border-s-transparent'
      )}
      data-diff-code-row-kind={row.kind}
      data-slot="diff-code-row"
    >
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex shrink-0 items-start self-stretch border-e border-border/50 select-none',
          codeGutterBg[pane][changed ? 'changed' : 'unchanged']
        )}
        data-slot="diff-code-gutter"
      >
        {dualLineNumbers ? (
          <>
            <span
              className={cn(
                'w-7 shrink-0 pe-1.5 text-right text-[11px] leading-5 tabular-nums before:content-[attr(data-line-number-before)] sm:w-8',
                lineNumberTone
              )}
              data-line-number-before={beforeLineNumber}
            />
            <span
              className={cn(
                'w-7 shrink-0 pe-1.5 text-right text-[11px] leading-5 tabular-nums before:content-[attr(data-line-number)] sm:w-8',
                lineNumberTone
              )}
              data-line-number={afterLineNumber}
            />
          </>
        ) : (
          <span
            className={cn(
              'w-8 shrink-0 pe-1.5 text-right text-[11px] leading-5 tabular-nums before:content-[attr(data-line-number)]',
              lineNumberTone
            )}
            data-line-number={line.lineNumber}
          />
        )}
        <span
          className={cn(
            'w-3.5 shrink-0 text-center text-xs leading-5 font-bold before:content-[attr(data-line-sign)]',
            sign === '+' && 'text-emerald-900 dark:text-emerald-300',
            sign === '-' && 'text-rose-900 dark:text-rose-300'
          )}
          data-line-sign={sign}
        />
      </span>
      <span
        className="min-w-0 flex-1 ps-2 pe-3 wrap-break-word whitespace-pre-wrap"
        style={codeHangingIndentStyle(line.text)}
      >
        {emptyDiff && <span {...emptyDiff} />}
        {codeSegmentsOf(
          line,
          tokens,
          clipModifyRowRanges(row, pane, ranges)
        ).map(({ diff, start, text }) => (
          <span
            key={start}
            {...diff}
            className={
              cn(
                diff &&
                  (row.kind === 'modify'
                    ? (diff['data-diff-kind'] === 'delete' ||
                        diff['data-diff-kind'] === 'insert') &&
                      codeChangeMark[pane]
                    : changed && 'bg-transparent!')
              ) || undefined
            }
          >
            {text}
          </span>
        ))}
      </span>
    </span>
  );
}

const codeHangingIndentStyle = (text: string): React.CSSProperties => {
  const match = /^[ \t]+/.exec(text);
  const indentCh = match
    ? Math.min(24, match[0].replaceAll('\t', '  ').length)
    : 0;

  return {
    paddingInlineStart: `calc(0.5rem + ${indentCh + 2}ch)`,
    textIndent: `-${indentCh + 2}ch`,
  };
};

const useCodeSyntax = (editor: Editor, element: ElementNode) => {
  const highlight = useCodeHighlightState(editor);

  return {
    language:
      (typeof element.language === 'string' && element.language) ||
      highlight?.defaultLanguage ||
      null,
    lowlight: highlight?.lowlight ?? null,
  };
};

const codeRowKeyOf = (row: SplitCodeRow) =>
  `${row.before?.lineNumber ?? ''}:${row.after?.lineNumber ?? ''}`;

function SplitCodeBlockLines({
  blockIndex,
  comparison,
  editor,
  element,
  layout,
  pane,
}: {
  blockIndex: number;
  comparison: Comparison;
  editor: Editor;
  element: ElementNode;
  layout: SplitCodeLayout;
  pane: DiffPane;
}) {
  const { language, lowlight } = useCodeSyntax(editor, element);
  const tokens = React.useMemo(
    () => syntaxTokensOf(lowlight, language, layout.text),
    [language, layout.text, lowlight]
  );
  const { texts } = splitPaintOf(
    comparison[pane].document.children,
    comparison,
    pane
  );
  const ranges = codeDiffRangesOf(element, blockIndex, texts);

  return layout.rows.map((row) => (
    <CodeDiffLineRow
      key={codeRowKeyOf(row)}
      pane={pane}
      ranges={ranges}
      row={row}
      tokens={tokens}
    />
  ));
}

// Flush deletions before insertions to keep both line-number columns monotonic.
function UnifiedCodeBlockLines({
  editor,
  element,
  layout,
}: {
  editor: Editor;
  element: ElementNode;
  layout: UnifiedCodeLayout;
}) {
  const { language, lowlight } = useCodeSyntax(editor, element);
  const tokens = React.useMemo(
    () => ({
      after: syntaxTokensOf(lowlight, language, layout.text.after),
      before: syntaxTokensOf(lowlight, language, layout.text.before),
    }),
    [language, layout.text, lowlight]
  );

  const entries: Array<Readonly<{ pane: DiffPane; row: SplitCodeRow }>> = [];
  let deletedRun: Array<Readonly<{ pane: DiffPane; row: SplitCodeRow }>> = [];
  let insertedRun: Array<Readonly<{ pane: DiffPane; row: SplitCodeRow }>> = [];

  const flushRun = () => {
    entries.push(...deletedRun, ...insertedRun);
    deletedRun = [];
    insertedRun = [];
  };

  for (const row of layout.rows) {
    if (row.kind === 'unchanged') {
      flushRun();
      entries.push({ pane: 'after', row });
    } else {
      if (row.before) deletedRun.push({ pane: 'before', row });
      if (row.after) insertedRun.push({ pane: 'after', row });
    }
  }
  flushRun();

  return entries.map(({ pane, row }) => (
    <CodeDiffLineRow
      key={`${codeRowKeyOf(row)}:${pane}`}
      dualLineNumbers
      pane={pane}
      ranges={layout.ranges[pane]}
      row={row}
      tokens={tokens[pane]}
    />
  ));
}

// One instance per preview editor, told its comparison once it exists.
// Paints Split panes from `comparison` and attaches semantic void/block change
// kind and concise property summaries in both Unified and Split views.
const paneOfMode = (mode: AuthoredViewMode | undefined): DiffPane | null =>
  mode === 'original' ? 'before' : mode === 'accepted' ? 'after' : null;

const createSplitDiffHighlight = () => {
  let comparison: Comparison | null = null;
  let codeLayouts: CodeLayouts = noCodeLayouts;
  let effectSummaries = new Map<string, string>();
  let nodeSummaries = new Map<string, string>();
  const emptyDecorations: readonly DiffPart[] = Object.freeze([]);

  const blockInfoById = new Map<
    string,
    Readonly<{
      effectId: string;
      hunkId: string;
      kind: DiffChangeKind;
      pane: DiffPane;
    }>
  >();

  function DiffCodeBlock(props: NodeViewProps) {
    const { editor, element } = props;
    const activeComparison = comparison;
    const view =
      activeComparison && hasPlugin(editor, AuthoredPlugin)
        ? authoredView(editor)
        : null;
    const mode = view && 'mode' in view ? view.mode : undefined;
    const pane = paneOfMode(mode);
    const id = typeof element.id === 'string' ? element.id : null;
    const blockIndex = pane ? topBlockIndex(editor, props.nodeKey) : -1;
    const splitLayout =
      pane && blockIndex !== -1
        ? codeLayouts.split[pane].get(blockIndex)
        : undefined;
    const unifiedLayout =
      !pane && activeComparison
        ? codeLayouts.unified.find(
            (layout) =>
              (id !== null &&
                (layout.ids.after === id || layout.ids.before === id)) ||
              layout.text.after === nodeText(element) ||
              layout.text.before === nodeText(element)
          )
        : undefined;

    if (activeComparison && pane && splitLayout && blockIndex !== -1) {
      return (
        <EditorElement
          {...props}
          as="div"
          data-diff-code-split={String(splitLayout.pairIndex)}
          data-diff-code-split-wrap="true"
        >
          <pre className='font-mono [font-feature-settings:"liga"_0,"calt"_0] text-xs leading-5 wrap-break-word whitespace-pre-wrap [font-variant-ligatures:none]'>
            <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
              <SplitCodeBlockLines
                blockIndex={blockIndex}
                comparison={activeComparison}
                editor={editor}
                element={element}
                layout={splitLayout}
                pane={pane}
              />
            </code>
          </pre>
        </EditorElement>
      );
    }

    if (activeComparison && unifiedLayout) {
      return (
        <EditorElement {...props} as="div" data-diff-code-unified="true">
          <pre className='font-mono [font-feature-settings:"liga"_0,"calt"_0] text-xs leading-5 wrap-break-word whitespace-pre-wrap [font-variant-ligatures:none]'>
            <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
              <UnifiedCodeBlockLines
                editor={editor}
                element={element}
                layout={unifiedLayout}
              />
            </code>
          </pre>
        </EditorElement>
      );
    }

    return (
      <EditorElement
        {...props}
        as="pre"
        className='font-mono [font-feature-settings:"liga"_0,"calt"_0] text-xs leading-5 wrap-break-word whitespace-pre-wrap [font-variant-ligatures:none]'
      >
        <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
          {props.children}
        </code>
      </EditorElement>
    );
  }

  function DiffSuggestionWidget({ editor, widget }: WidgetProps) {
    usePluginStore(AuthoredPlugin, 'activeId');
    const found = authoredWidget(editor, widget);
    if (!found) return null;
    const { change, part, html } = found;
    const attrs = suggestionAttributes(editor, change, part.kind);
    const isSchemaTextblock = (type: string) => {
      const spec = editor.state.schema.nodes[type];
      return (
        !!spec &&
        !spec.inline &&
        !spec.void &&
        /\b(?:text|inline)\b/.test(spec.content ?? 'text')
      );
    };
    const inTextblock = editor.state.doc
      .resolve(part.base.anchor)
      .some(({ key }) => {
        const entry = editor.state.doc.node(key)?.value;
        return !!entry && isElementNode(entry) && isSchemaTextblock(entry.type);
      });
    const { children } = part.content.value;
    const isBlockWidget =
      !inTextblock &&
      children.length > 0 &&
      children.every(
        (child) =>
          isElementNode(child) && !editor.state.schema.nodes[child.type]?.inline
      );

    if (isBlockWidget) {
      const components = facet(editor, componentFacet);

      return (
        <>
          {children.map((child, index) => {
            if (!isElementNode(child)) return null;
            const childId = typeof child.id === 'string' ? child.id : null;
            if (isCodeBlockType(child.type) && comparison) {
              const unifiedLayout = codeLayouts.unified.find(
                (layout) =>
                  (childId !== null &&
                    (layout.ids.after === childId ||
                      layout.ids.before === childId)) ||
                  layout.text.after === nodeText(child) ||
                  layout.text.before === nodeText(child)
              );
              if (unifiedLayout) {
                return (
                  <div
                    key={
                      childId ??
                      `${widget}:code:${child.type}:${nodeText(child)}`
                    }
                    {...attrs}
                    data-diff-code-unified="true"
                    data-editor-node="element"
                  >
                    <pre className='font-mono [font-feature-settings:"liga"_0,"calt"_0] text-xs leading-5 wrap-break-word whitespace-pre-wrap [font-variant-ligatures:none]'>
                      <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
                        <UnifiedCodeBlockLines
                          editor={editor}
                          element={child}
                          layout={unifiedLayout}
                        />
                      </code>
                    </pre>
                  </div>
                );
              }
            }

            if (editor.state.schema.nodes[child.type]?.void) {
              const VoidComp = components.get(child.type) as
                | React.ComponentType<NodeViewProps & Record<string, unknown>>
                | undefined;
              if (VoidComp) {
                const changeKind: DiffChangeKind =
                  part.kind === 'delete' ? 'delete' : 'insert';
                const summary = childId
                  ? (nodeSummaries.get(childId) ?? null)
                  : null;
                return (
                  <VoidComp
                    key={
                      childId ??
                      `${widget}:void:${child.type}:${JSON.stringify(child)}`
                    }
                    {...attrs}
                    data-diff-change-badge={formatChangeBadge(
                      changeKind,
                      summary
                    )}
                    data-diff-change-kind={changeKind}
                    data-diff-change-summary={summary ?? undefined}
                    data-diff-view="true"
                    editor={editor}
                    element={child}
                    nodeKey={`diff-widget:${widget}:${index}` as NodeKey}
                  >
                    {null}
                  </VoidComp>
                );
              }
            }

            const blockHtml = toHTML(editor.state, child.children);
            return (
              <div
                key={`${widget}:block:${childId ?? child.type}:${index}`}
                {...attrs}
                data-editor-node="element"
                // oxlint-disable-next-line react/no-danger -- `toHTML` escapes text content.
                dangerouslySetInnerHTML={{ __html: blockHtml }}
              />
            );
          })}
        </>
      );
    }

    const inlineNodes = children.flatMap((child) =>
      isElementNode(child) && isSchemaTextblock(child.type)
        ? child.children
        : [child]
    );
    const hasWrappedInline =
      part.kind === 'insert' &&
      inlineNodes.some(
        (child) =>
          isElementNode(child) &&
          !!editor.state.schema.nodes[child.type]?.inline
      ) &&
      change.parts.some(
        (sibling) =>
          sibling.kind === 'delete' &&
          inlineNodes.some(
            (child) =>
              isElementNode(child) &&
              !!editor.state.schema.nodes[child.type]?.inline &&
              nodeText(child).length > 0 &&
              sibling.content.value.children
                .map(nodeText)
                .join('')
                .includes(nodeText(child))
          )
      );

    if (hasWrappedInline) {
      return (
        <>
          {inlineNodes.map((child, index) => {
            if (
              isElementNode(child) &&
              editor.state.schema.nodes[child.type]?.inline
            ) {
              return (
                <span
                  key={`${widget}:wrap:${child.type}:${nodeText(child)}`}
                  {...attrs}
                  data-editor-inline="true"
                  data-editor-node="element"
                  data-suggestion-kind="wrap"
                >
                  {nodeText(child)}
                </span>
              );
            }
            const chunk = toHTML(editor.state, [child]);
            return (
              <ins
                key={`${widget}:ins:${chunk}:${index}`}
                {...attrs}
                // oxlint-disable-next-line react/no-danger -- `toHTML` escapes text content.
                dangerouslySetInnerHTML={{ __html: chunk }}
              />
            );
          })}
        </>
      );
    }

    const Tag = part.kind === 'delete' ? 'del' : 'ins';
    return (
      <Tag
        {...attrs}
        // oxlint-disable-next-line react/no-danger -- `toHTML` escapes text content.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  const resolveBlockMeta = (
    currentEditor: Editor,
    element: ElementNode,
    nodeKey: NodeKey
  ) => {
    if (!comparison) return null;
    const view = hasPlugin(currentEditor, AuthoredPlugin)
      ? authoredView(currentEditor)
      : null;
    const mode = view && 'mode' in view ? view.mode : undefined;
    const pane = paneOfMode(mode);
    const id = typeof element.id === 'string' ? element.id : null;

    if (pane) {
      const paint = splitPaintOf(
        comparison[pane].document.children,
        comparison,
        pane
      );
      const blockIndex = topBlockIndex(currentEditor, nodeKey);
      const block =
        blockIndex !== -1 ? paint.blocks.get(String(blockIndex)) : undefined;
      if (!block) {
        return {
          diffChangeKind: null,
          diffChangeSummary: null,
          diffSide: pane,
          inDiffView: true,
        };
      }
      const changeKind: DiffChangeKind =
        block.kind === 'insert'
          ? 'insert'
          : block.kind === 'delete'
            ? 'delete'
            : 'edit';
      return {
        diffChangeKind: changeKind,
        diffChangeSummary:
          changeKind === 'edit'
            ? (effectSummaries.get(block.effectId) ?? null)
            : null,
        diffSide: pane,
        inDiffView: true,
      };
    }

    const changes = hasPlugin(currentEditor, AuthoredPlugin)
      ? authoredReviewOf(currentEditor, nodeKey)
      : [];
    const kinds = changes.flatMap((c) =>
      c.parts.filter((p) => p.node === nodeKey).map((p) => p.kind)
    );
    const info = id ? blockInfoById.get(id) : undefined;
    const changeKind: DiffChangeKind | null =
      kinds.length > 0
        ? kinds.includes('insert')
          ? 'insert'
          : kinds.includes('delete')
            ? 'delete'
            : 'edit'
        : (info?.kind ?? null);
    const summary =
      changeKind === 'edit' && id ? (nodeSummaries.get(id) ?? null) : null;

    return {
      diffChangeKind: changeKind,
      diffChangeSummary: summary,
      diffSide: null,
      inDiffView: true,
    };
  };

  return {
    plugin: definePlugin({
      key: 'splitDiffHighlight',
      build() {
        return [
          nodeView({
            component: DiffCodeBlock,
            type: 'codeBlock',
          }),
          widgetView({
            component: DiffSuggestionWidget,
            name: AuthoredPlugin.key,
          }),
          provide(contributionFacet, {
            id: 'diff.blockMeta',
            pluginKey: 'splitDiffHighlight',
            value: resolveBlockMeta,
          }),
          decoration({
            pluginKey: 'splitDiffHighlight',
            nodes: (state, { editor, visible }) => {
              if (!comparison || !hasPlugin(editor, AuthoredPlugin)) {
                return emptyDecorations;
              }
              const view = authoredView(editor);
              const pane = paneOfMode('mode' in view ? view.mode : undefined);
              if (state.doc.size() <= 0) return emptyDecorations;
              const out: DiffPart[] = [];
              const seen = new Set<NodeKey>();
              const pushNode = (
                key: NodeKey,
                changeKind: DiffChangeKind,
                summary: string | null,
                extra?: Readonly<Record<string, string>>
              ) =>
                out.push([
                  key,
                  {
                    attrs: {
                      ...extra,
                      'data-diff-change-badge': formatChangeBadge(
                        changeKind,
                        summary
                      ),
                      'data-diff-change-kind': changeKind,
                      ...(summary
                        ? { 'data-diff-change-summary': summary }
                        : {}),
                      'data-diff-view': 'true',
                    },
                    kind: 'node',
                  },
                ]);
              if (pane) {
                const paint = splitPaintOf(
                  comparison[pane].document.children,
                  comparison,
                  pane
                );
                for (const decs of paint.texts.values()) {
                  for (const dec of decs) {
                    const a = state.doc.point(
                      dec.range.anchor.path,
                      dec.range.anchor.offset
                    );
                    const f = state.doc.point(
                      dec.range.focus.path,
                      dec.range.focus.offset
                    );
                    if (a && f && a.pos < f.pos) {
                      const spec = {
                        attrs: dec.attributes,
                        children: [0] as const,
                        tag: 'span',
                      };
                      for (const [blockKey, from, to] of cutRange(
                        state,
                        docSpan(a.pos, f.pos, a.root)
                      )) {
                        out.push([blockKey, { kind: 'mark', from, to, spec }]);
                      }
                    }
                  }
                }
                if (paint.blocks.size > 0) {
                  for (const range of visible) {
                    for (const [key, at, node] of state.doc.nodes(range)) {
                      if (!isElementNode(node) || seen.has(key)) continue;
                      seen.add(key);
                      const loc = state.doc.path(at);
                      const block = loc && paint.blocks.get(loc.path.join(','));
                      if (!block) continue;
                      const changeKind: DiffChangeKind =
                        block.kind === 'insert' || block.kind === 'delete'
                          ? block.kind
                          : 'edit';
                      const summary =
                        changeKind === 'edit'
                          ? (effectSummaries.get(block.effectId) ?? null)
                          : null;
                      pushNode(key, changeKind, summary, {
                        'data-diff-block-kind': block.kind,
                        'data-diff-effect-id': block.effectId,
                        'data-diff-hunk-id': block.hunkId,
                        'data-diff-side': pane,
                      });
                    }
                  }
                }
                return out;
              }

              for (const range of visible) {
                for (const [key, , node] of state.doc.nodes(range)) {
                  if (!isElementNode(node) || seen.has(key)) continue;
                  seen.add(key);
                  const changes = authoredReviewOf(editor, key);
                  if (changes.length === 0) continue;
                  const kinds = changes.flatMap((c) =>
                    c.parts.filter((p) => p.node === key).map((p) => p.kind)
                  );
                  if (kinds.length === 0) continue;
                  const changeKind: DiffChangeKind = kinds.includes('insert')
                    ? 'insert'
                    : kinds.includes('delete')
                      ? 'delete'
                      : 'edit';
                  const id = typeof node.id === 'string' ? node.id : undefined;
                  pushNode(
                    key,
                    changeKind,
                    changeKind === 'edit' && id
                      ? (nodeSummaries.get(id) ?? null)
                      : null
                  );
                }
              }
              return out;
            },
          }),
          provide(injectFacet, (_node, spec) => {
            if (!comparison) return spec;
            return {
              ...spec,
              attrs: {
                ...spec.attrs,
                'data-diff-view': 'true',
              },
            };
          }),
        ];
      },
    }),
    setComparison: (next: Comparison) => {
      comparison = next;
      codeLayouts = codeLayoutsOf(next);
      effectSummaries = new Map();
      nodeSummaries = new Map();
      blockInfoById.clear();

      const paints = (['before', 'after'] as const).map((pane) => {
        const { children } = next[pane].document;
        const paint = splitPaintOf(children, next, pane);
        children.forEach((child, idx) => {
          if (!isElementNode(child) || typeof child.id !== 'string') return;
          const painted = paint.blocks.get(String(idx));
          if (!painted) return;
          const kind: DiffChangeKind =
            painted.kind === 'insert'
              ? 'insert'
              : painted.kind === 'delete'
                ? 'delete'
                : 'edit';
          blockInfoById.set(child.id, {
            effectId: painted.effectId,
            hunkId: painted.hunkId,
            kind,
            pane,
          });
        });
        return [pane, paint.topLevel] as const;
      });

      for (const change of next.changes) {
        for (const effect of change.effects) {
          const summary = summarizeEffect(effect);
          if (!summary) continue;

          effectSummaries.set(effect.id, summary);

          for (const [pane, topLevel] of paints) {
            const spans = effect[pane];
            for (const block of topLevel) {
              if (!block.id || nodeSummaries.has(block.id)) continue;
              const [from, to] = block.span;
              if (
                spans.some(
                  (span) =>
                    span.root === null && span.from < to && from < span.to
                )
              ) {
                nodeSummaries.set(block.id, summary);
              }
            }
          }
        }
      }
    },
  };
};

type SplitSpacer = Readonly<{
  /** Top-level blocks of the other pane that this spacer stands in for. */
  blocks: readonly [number, number];
  key: string;
  pane: DiffPane;
  /** Anchor row above the gap, or `null` at the start of the document. */
  previous: number | null;
}>;

// Pairs top-level blocks in document order: blocks that keep their id, then
// blocks one change rewrites on both sides (such as a wrapped paragraph). A
// gap with blocks on one side only gets a spacer on the other side.
const pairSplitBlocks = (
  before: SplitPaint['topLevel'],
  after: SplitPaint['topLevel'],
  comparison: Comparison
) => {
  const afterById = new Map(
    after.flatMap(({ id }, index) => (id === null ? [] : [[id, index]]))
  );
  const candidates = new Map<number, number>();

  before.forEach(({ id }, index) => {
    const match = id === null ? undefined : afterById.get(id);

    if (match !== undefined) candidates.set(index, match);
  });

  const pairedAfter = new Set(candidates.values());
  const touched = (
    blocks: SplitPaint['topLevel'],
    spans: ComparedChange['before'],
    taken: (index: number) => boolean
  ) =>
    blocks.flatMap(({ span: [from, to] }, index) =>
      !taken(index) &&
      spans.some(
        (span) => span.root === null && span.from < to && from < span.to
      )
        ? [index]
        : []
    );

  for (const change of comparison.changes) {
    const left = touched(before, change.before, (index) =>
      candidates.has(index)
    );
    const right = touched(after, change.after, (index) =>
      pairedAfter.has(index)
    );

    left.forEach((index, order) => {
      const match = right[order];

      if (match === undefined) return;
      candidates.set(index, match);
      pairedAfter.add(match);
    });
  }

  // Pair remaining untouched (unchanged) top-level blocks 1-to-1 in document
  // order when blocks do not carry explicit IDs.
  const allBeforeSpans = comparison.changes.flatMap((c) => c.before);
  const allAfterSpans = comparison.changes.flatMap((c) => c.after);
  const isUntouched = (
    block: SplitPaint['topLevel'][number],
    spans: ComparedChange['before']
  ) => {
    const [from, to] = block.span;
    return !spans.some((s) => s.root === null && s.from < to && from < s.to);
  };
  const untouchedBefore = before
    .map((block, index) => ({ block, index }))
    .filter(
      ({ block, index }) =>
        !candidates.has(index) && isUntouched(block, allBeforeSpans)
    );
  const untouchedAfter = after
    .map((block, index) => ({ block, index }))
    .filter(
      ({ block, index }) =>
        !pairedAfter.has(index) && isUntouched(block, allAfterSpans)
    );
  const untouchedCount = Math.min(
    untouchedBefore.length,
    untouchedAfter.length
  );
  for (let i = 0; i < untouchedCount; i += 1) {
    const bIdx = untouchedBefore[i].index;
    const aIdx = untouchedAfter[i].index;
    candidates.set(bIdx, aIdx);
    pairedAfter.add(aIdx);
  }

  const anchors: Array<readonly [number, number]> = [];

  for (const [beforeIndex, afterIndex] of [...candidates].sort(
    ([left], [right]) => left - right
  )) {
    if (afterIndex > (anchors.at(-1)?.[1] ?? -1)) {
      anchors.push([beforeIndex, afterIndex]);
    }
  }

  const spacers: SplitSpacer[] = [];

  for (let row = 0; row <= anchors.length; row += 1) {
    const previous = row > 0 ? row - 1 : null;
    const next = row < anchors.length ? row : null;
    const gap = diffPanes.map((_, side) => [
      previous === null ? 0 : anchors[previous][side] + 1,
      (next === null ? [before, after][side].length : anchors[next][side]) - 1,
    ]);

    diffPanes.forEach((pane, side) => {
      const [first, last] = gap[1 - side];
      const [ownFirst, ownLast] = gap[side];

      if (first <= last && ownFirst > ownLast) {
        spacers.push({
          blocks: [first, last],
          key: `${pane}:${first}`,
          pane,
          previous,
        });
      }
    });
  }

  return { anchors, spacers };
};

// Lays out every anchor row whose blocks are code on both sides, numbering
// pairs so both panes' blocks share one `data-diff-code-split` value. Pairs
// whose text changed, and code blocks one side holds whole, also get a
// Unified layout.
const codeLayoutsOf = (comparison: Comparison): CodeLayouts => {
  const documents = {
    after: comparison.after.document.children,
    before: comparison.before.document.children,
  };
  const paints = {
    after: splitPaintOf(documents.after, comparison, 'after'),
    before: splitPaintOf(documents.before, comparison, 'before'),
  };
  const split = {
    after: new Map<number, SplitCodeLayout>(),
    before: new Map<number, SplitCodeLayout>(),
  };
  const unified: UnifiedCodeLayout[] = [];
  const idOf = (node: PaintedNode | undefined) =>
    typeof node?.id === 'string' ? node.id : null;
  const { anchors } = pairSplitBlocks(
    paints.before.topLevel,
    paints.after.topLevel,
    comparison
  );

  for (const [beforeIndex, afterIndex] of anchors) {
    const beforeBlock = documents.before[beforeIndex];
    const afterBlock = documents.after[afterIndex];

    if (
      !isCodeBlockType(beforeBlock?.type) ||
      !isCodeBlockType(afterBlock?.type)
    ) {
      continue;
    }

    const text = {
      after: nodeText(afterBlock),
      before: nodeText(beforeBlock),
    };
    const ranges = {
      after: codeDiffRangesOf(afterBlock, afterIndex, paints.after.texts),
      before: codeDiffRangesOf(beforeBlock, beforeIndex, paints.before.texts),
    };
    const rows = pairSplitCodeLines(text.before, text.after, ranges);
    const pairIndex = split.before.size;

    split.before.set(beforeIndex, { pairIndex, rows, text: text.before });
    split.after.set(afterIndex, { pairIndex, rows, text: text.after });

    if (text.before !== text.after) {
      unified.push({
        ids: { after: idOf(afterBlock), before: idOf(beforeBlock) },
        kind: 'modify',
        ranges,
        rows,
        text,
      });
    }
  }

  for (const pane of diffPanes) {
    const kind = pane === 'before' ? 'delete' : 'insert';

    documents[pane].forEach((block, index) => {
      const painted = paints[pane].blocks.get(String(index));

      if (!isCodeBlockType(block.type) || painted?.kind !== kind) return;

      const text = nodeText(block);
      const sides = <T,>(value: T, empty: T) =>
        pane === 'before'
          ? { after: empty, before: value }
          : { after: value, before: empty };

      unified.push({
        ids: sides(idOf(block), null),
        kind,
        ranges: sides<readonly CodeDiffRange[]>(
          [
            {
              attributes: {
                'data-diff-effect-id': painted.effectId,
                'data-diff-hunk-id': painted.hunkId,
                'data-diff-kind': kind,
                'data-diff-side': pane,
              },
              end: text.length,
              start: 0,
            },
          ],
          []
        ),
        rows: codeLinesOf(text).map((line) => ({
          ...sides<SplitCodeLine | null>(line, null),
          kind,
        })),
        text: sides(text, ''),
      });
    });
  }

  return { split, unified };
};

type SpacerRect = Readonly<{ height: number; top: number }>;

const foldAttribute = 'data-diff-collapsed';

const foldClassName = [
  '[&_[data-diff-collapsed=true]]:hidden!',
  '[&_[data-diff-collapsed=fold]]:invisible',
  '[&_[data-diff-collapsed=fold]]:h-9!',
  '[&_[data-diff-collapsed=fold]]:overflow-hidden',
].join(' ');

/** One aligned row of top-level blocks, listed per pane. */
type FoldRow = Readonly<{
  blocks: ReadonlyArray<readonly HTMLElement[]>;
  changed: boolean;
}>;

type FoldRun = Readonly<{ count: number; first: number; key: string }>;

type FoldRect = Readonly<{
  count: number;
  height: number;
  key: string;
  side: number;
  top: number;
}>;

const topLevelBlocksOf = (content: HTMLElement): HTMLElement[] => {
  const root = content.matches('[data-editor-root]')
    ? content
    : content.querySelector<HTMLElement>('[data-editor-root]');

  if (!root) return [];

  const blocks: HTMLElement[] = [];

  for (const child of Array.from(root.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.matches('[data-diff-spacer], [data-slot="document-diff-fold"]')) {
      continue;
    }
    if (child.matches('[data-editor-widget=element], [data-widget-key]')) {
      const element =
        child.querySelector<HTMLElement>('[data-editor-node=element]') ??
        child.querySelector<HTMLElement>('[data-node-type]') ??
        child;

      blocks.push(element);
    } else {
      blocks.push(child);
    }
  }

  return blocks;
};

const isSplitCodeWrap = (block: HTMLElement | undefined) =>
  block?.getAttribute('data-diff-code-split-wrap') === 'true' ||
  Boolean(block?.querySelector('[data-diff-code-split-wrap="true"]'));

// Pushes each anchor row down to the lower of its two blocks, then measures
// where each spacer's gap ends up. Resets, reads, then writes, so layout runs
// once. A margin is raised past the collapsed gap above it, so it adds exactly.
const alignSplitBlocks = (
  contents: readonly HTMLElement[],
  layout: ReturnType<typeof pairSplitBlocks>
) => {
  const blocks = contents.map(topLevelBlocksOf);

  for (const block of blocks.flat()) {
    block.style.marginTop = '';
    if (isSplitCodeWrap(block)) {
      for (const row of block.querySelectorAll<HTMLElement>(
        '[data-slot="diff-code-row"]'
      )) {
        row.style.minHeight = '';
      }
    }
  }

  // Equalize paired wrapped code rows (such as single-line minified HTML)
  // before measuring top-level blocks so both panes end at identical heights.
  for (const [beforeIndex, afterIndex] of layout.anchors) {
    const beforeBlock = blocks[0]?.[beforeIndex];
    const afterBlock = blocks[1]?.[afterIndex];

    if (!isSplitCodeWrap(beforeBlock) || !isSplitCodeWrap(afterBlock)) {
      continue;
    }

    const beforeRows = beforeBlock.querySelectorAll<HTMLElement>(
      '[data-slot="diff-code-row"]'
    );
    const afterRows = afterBlock.querySelectorAll<HTMLElement>(
      '[data-slot="diff-code-row"]'
    );
    const rowCount = Math.min(beforeRows.length, afterRows.length);
    const heights = Array.from({ length: rowCount }, (_, rowIndex) => [
      beforeRows[rowIndex].getBoundingClientRect().height,
      afterRows[rowIndex].getBoundingClientRect().height,
    ]);

    heights.forEach(([leftHeight, rightHeight], rowIndex) => {
      const tallest = Math.max(leftHeight, rightHeight);

      if (tallest <= 0) return;
      if (leftHeight < tallest - 0.5) {
        beforeRows[rowIndex].style.minHeight = `${Math.ceil(tallest)}px`;
      }
      if (rightHeight < tallest - 0.5) {
        afterRows[rowIndex].style.minHeight = `${Math.ceil(tallest)}px`;
      }
    });
  }

  const measured = blocks.map((paneBlocks, side) => {
    const origin = contents[side].getBoundingClientRect().top;

    return paneBlocks.map((block, index) => {
      if (block.getAttribute(foldAttribute) === 'true') return null;

      const rect = block.getBoundingClientRect();
      let previous: HTMLElement | undefined;

      for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        if (paneBlocks[cursor].getAttribute(foldAttribute) !== 'true') {
          previous = paneBlocks[cursor];
          break;
        }
      }

      return {
        collapsedTop: Math.max(
          previous
            ? Number.parseFloat(getComputedStyle(previous).marginBottom) || 0
            : 0,
          Number.parseFloat(getComputedStyle(block).marginTop) || 0
        ),
        height: rect.height,
        top: rect.top - origin,
      };
    });
  });
  const shifts = measured.map((paneBlocks) => paneBlocks.map(() => 0));
  const raised = measured.map(() => new Map<number, number>());

  for (const anchor of layout.anchors) {
    if (anchor.some((index, side) => !measured[side][index])) continue;

    const tops = anchor.map(
      (index, side) =>
        (measured[side][index]?.top ?? 0) + (shifts[side][index] ?? 0)
    );
    const lowest = Math.max(...tops);

    tops.forEach((top, side) => {
      const extra = lowest - top;
      const index = anchor[side];

      if (extra <= 0 || !measured[side][index]) return;
      raised[side].set(index, extra);
      for (let rest = index; rest < shifts[side].length; rest += 1) {
        shifts[side][rest] += extra;
      }
    });
  }

  raised.forEach((extras, side) => {
    for (const [index, extra] of extras) {
      blocks[side][index].style.marginTop =
        `${(measured[side][index]?.collapsedTop ?? 0) + extra}px`;
    }
  });

  const edge = (side: number, index: number, bottom: boolean) => {
    const block = measured[side][index];

    return block
      ? block.top + shifts[side][index] + (bottom ? block.height : 0)
      : 0;
  };

  return Object.fromEntries(
    layout.spacers.map(({ blocks: [first, last], key, pane, previous }) => {
      const own = diffPanes.indexOf(pane);
      const other = 1 - own;
      const top = Math.max(
        previous === null ? 0 : edge(own, layout.anchors[previous][own], true),
        edge(other, first, false)
      );

      return [key, { height: Math.max(0, edge(other, last, true) - top), top }];
    })
  ) as Record<string, SpacerRect>;
};

const resetBlocks = (contents: readonly HTMLElement[]) => {
  for (const block of contents.flatMap(topLevelBlocksOf)) {
    block.style.marginTop = '';
    block.removeAttribute(foldAttribute);
    if (isSplitCodeWrap(block)) {
      for (const row of block.querySelectorAll<HTMLElement>(
        '[data-slot="diff-code-row"]'
      )) {
        row.style.minHeight = '';
      }
    }
  }
};

const isTouchedBlock = (block: HTMLElement, selector: string) =>
  block.matches(selector) || block.querySelector(selector) !== null;

const unifiedRowsOf = (contents: readonly HTMLElement[]): FoldRow[] =>
  contents.flatMap(topLevelBlocksOf).map((block) => ({
    blocks: [[block]],
    changed: isTouchedBlock(
      block,
      '[data-suggestion-kind], [data-diff-hunk-id]'
    ),
  }));

// Split rows follow the paired layout: each anchor is one row holding a block
// per pane, and each gap between anchors is one changed row.
const splitRowsOf = (
  contents: readonly HTMLElement[],
  layout: ReturnType<typeof pairSplitBlocks>
) => {
  const blocks = contents.map(topLevelBlocksOf);
  const rows: FoldRow[] = [];
  const next = [0, 0];

  for (const anchor of [...layout.anchors, null]) {
    const gap = blocks.map((paneBlocks, side) =>
      paneBlocks.slice(next[side], anchor?.[side])
    );

    if (gap.some((paneBlocks) => paneBlocks.length > 0)) {
      rows.push({ blocks: gap, changed: true });
    }
    if (!anchor) break;

    const pair = anchor.map((index, side) => {
      next[side] = index + 1;

      return blocks[side][index] ? [blocks[side][index]] : [];
    });

    rows.push({
      blocks: pair,
      changed: pair.some(
        (paneBlocks) =>
          paneBlocks.length === 0 ||
          paneBlocks.some((block) =>
            isTouchedBlock(block, '[data-diff-hunk-id]')
          )
      ),
    });
  }

  return rows;
};

// Unchanged rows farther than `context` rows from every change fold, in runs
// of at least two so a fold never hides less than it costs.
const foldRunsOf = (rows: readonly FoldRow[], context: number) => {
  const changed = rows.flatMap((row, index) => (row.changed ? [index] : []));
  const runs: FoldRun[] = [];

  if (changed.length === 0) return runs;

  let first = -1;

  for (let index = 0; index <= rows.length; index += 1) {
    if (
      index < rows.length &&
      changed.every((row) => Math.abs(row - index) > context)
    ) {
      if (first < 0) first = index;
      continue;
    }
    if (first >= 0 && index - first >= 2) {
      runs.push({ count: index - first, first, key: `${first}:${index - 1}` });
    }
    first = -1;
  }

  return runs;
};

// Folded blocks stay in Plate's DOM and only gain an attribute: the first
// block of a run keeps a short invisible slot under its fold button, and the
// rest are hidden.
const applyFolds = (
  rows: readonly FoldRow[],
  runs: readonly FoldRun[],
  expanded: ReadonlySet<string> | null
) => {
  const folded = new Map<HTMLElement, string>();

  for (const { count, first, key } of expanded ? runs : []) {
    if (expanded?.has(key)) continue;
    for (let index = first; index < first + count; index += 1) {
      for (const block of rows[index].blocks.flat()) {
        folded.set(block, index === first ? 'fold' : 'true');
      }
    }
  }

  for (const block of rows.flatMap(({ blocks }) => blocks.flat())) {
    const next = folded.get(block);

    if (block.getAttribute(foldAttribute) === (next ?? null)) continue;
    if (next) block.setAttribute(foldAttribute, next);
    else block.removeAttribute(foldAttribute);
  }
};

const foldRectsOf = (
  contents: readonly HTMLElement[],
  rows: readonly FoldRow[],
  runs: readonly FoldRun[],
  expanded: ReadonlySet<string> | null
) =>
  runs.flatMap(({ count, first, key }) =>
    !expanded || expanded.has(key)
      ? []
      : contents.flatMap((content, side) => {
          const slot = rows[first].blocks[side]?.[0];

          if (!slot) return [];

          const rect = slot.getBoundingClientRect();

          return [
            {
              count,
              height: rect.height,
              key,
              side,
              top: rect.top - content.getBoundingClientRect().top,
            },
          ];
        })
  );

const sameFoldRects = (left: readonly FoldRect[], right: readonly FoldRect[]) =>
  left.length === right.length &&
  left.every(
    (rect, index) =>
      rect.key === right[index].key &&
      rect.side === right[index].side &&
      rect.top === right[index].top &&
      rect.height === right[index].height
  );

// Folds, aligns, then measures each fold button's slot, again whenever a pane
// resizes. Folding runs before `align` so split rows align without the
// hidden blocks.
const useFoldLayout = (
  options: Readonly<{
    align?: (contents: readonly HTMLElement[]) => void;
    contents: () => readonly HTMLElement[] | null;
    contextBlocks: number;
    expanded: ReadonlySet<string> | null;
    layoutKey: unknown;
    onFoldRuns: (runs: readonly FoldRun[]) => void;
    onLayout?: () => void;
    rowsOf: (contents: readonly HTMLElement[]) => readonly FoldRow[];
  }>
) => {
  const optionsRef = React.useRef(options);
  const layoutRef = React.useRef<(() => void) | null>(null);
  const [rects, setRects] = React.useState<readonly FoldRect[]>([]);
  const { contextBlocks, expanded, layoutKey } = options;

  useIsomorphicLayoutEffect(() => {
    optionsRef.current = options;
  });

  useIsomorphicLayoutEffect(() => {
    const contents = optionsRef.current.contents();

    if (!contents) return undefined;

    const layout = () => {
      const { align, onFoldRuns, onLayout, rowsOf } = optionsRef.current;
      const rows = rowsOf(contents);
      const runs = foldRunsOf(rows, contextBlocks);

      applyFolds(rows, runs, expanded);
      align?.(contents);

      const next = foldRectsOf(contents, rows, runs, expanded);

      setRects((current) => (sameFoldRects(current, next) ? current : next));
      onFoldRuns(runs);
      onLayout?.();
    };

    layoutRef.current = layout;
    layout();

    // Relaying out in the next frame keeps the height change it causes out of
    // the current observation, which would otherwise report a resize loop.
    // Blocks are observed too, since one can grow while its root keeps size.
    let frame = 0;
    const targets: Element[] = [];

    for (const content of contents) {
      targets.push(
        ...content.querySelectorAll('[data-editor-root]'),
        ...topLevelBlocksOf(content)
      );
    }

    const stopResize = observeResize(targets, () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(layout);
    });

    return () => {
      layoutRef.current = null;
      cancelAnimationFrame(frame);
      stopResize();
      resetBlocks(contents);
    };
  }, [contextBlocks, expanded, layoutKey]);

  React.useEffect(() => {
    layoutRef.current?.();
    const frame = requestAnimationFrame(() => layoutRef.current?.());

    return () => cancelAnimationFrame(frame);
  }, [contextBlocks, expanded, layoutKey]);

  return rects;
};

function FoldButtons({
  onExpand,
  rects,
  side,
}: {
  onExpand: (key: string) => void;
  rects: readonly FoldRect[];
  side: number;
}) {
  return rects.flatMap((rect) =>
    rect.side === side ? (
      <button
        key={rect.key}
        // The split view repeats each fold in both panes; one is enough for
        // assistive technology.
        aria-hidden={side > 0 || undefined}
        className="absolute inset-x-3 flex cursor-pointer items-center justify-center gap-2 rounded-xs border border-dashed bg-muted/50 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        data-diff-fold={rect.key}
        onClick={() => onExpand(rect.key)}
        style={{ height: rect.height, top: rect.top }}
        tabIndex={side > 0 ? -1 : undefined}
        type="button"
      >
        Show {rect.count} unchanged {rect.count === 1 ? 'block' : 'blocks'}
      </button>
    ) : (
      []
    )
  );
}

type ActiveOutlineRect = Readonly<{
  height: number;
  inline: boolean;
  left: number;
  top: number;
  width: number;
}>;

const emptyOutlineRects: readonly ActiveOutlineRect[] = [];
const emptyPaneOutlineRects: ReadonlyArray<readonly ActiveOutlineRect[]> = [];

const sameOutlineRects = (
  left: ReadonlyArray<readonly ActiveOutlineRect[]>,
  right: ReadonlyArray<readonly ActiveOutlineRect[]>
) =>
  left.length === right.length &&
  left.every(
    (pane, paneIndex) =>
      pane.length === right[paneIndex].length &&
      pane.every(
        (rect, index) =>
          rect.inline === right[paneIndex][index].inline &&
          Math.abs(rect.left - right[paneIndex][index].left) < 0.5 &&
          Math.abs(rect.top - right[paneIndex][index].top) < 0.5 &&
          Math.abs(rect.width - right[paneIndex][index].width) < 0.5 &&
          Math.abs(rect.height - right[paneIndex][index].height) < 0.5
      )
  );

const isVoidDiffElement = (element: HTMLElement) =>
  element.getAttribute('data-editor-void') === 'true';

const enclosingDiffBlockOf = (
  container: HTMLElement,
  element: HTMLElement
): HTMLElement | null => {
  const candidate = element.closest<HTMLElement>(
    '[data-editor-node="element"]:not([data-editor-inline])'
  );

  return candidate && container.contains(candidate) ? candidate : null;
};

const collectTextNodes = (elements: readonly HTMLElement[]): Text[] => {
  const nodes: Text[] = [];
  const seen = new Set<Text>();

  for (const element of elements) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();

    while (current) {
      const textNode = current as Text;

      if (textNode.data.length > 0 && !seen.has(textNode)) {
        seen.add(textNode);
        nodes.push(textNode);
      }
      current = walker.nextNode();
    }
  }

  return nodes;
};

const hasPeerHunkOnVisualRow = (
  block: HTMLElement,
  groupElements: readonly HTMLElement[],
  originTop: number,
  minTop: number,
  maxBottom: number
): boolean => {
  const peers = block.querySelectorAll<HTMLElement>(
    '[data-suggestion-kind], [data-diff-hunk-id]'
  );

  for (const peer of peers) {
    if (
      groupElements.some(
        (el) => el === peer || el.contains(peer) || peer.contains(el)
      )
    ) {
      continue;
    }

    for (const rect of Array.from(peer.getClientRects())) {
      if (rect.width <= 0.5 || rect.height <= 0.5) continue;
      const top = rect.top - originTop;
      const bottom = rect.bottom - originTop;

      if (Math.min(bottom, maxBottom) - Math.max(top, minTop) > 1) {
        return true;
      }
    }
  }

  return false;
};

const hasUnchangedCodeOnLogicalLine = (
  codePre: HTMLElement,
  activeTextNodes: readonly Text[],
  firstOffset: number,
  lastOffset: number
): boolean => {
  const firstActive = activeTextNodes[0];
  const lastActive = activeTextNodes.at(-1);

  if (!firstActive || !lastActive) return false;

  const firstRow = firstActive.parentElement?.closest<HTMLElement>(
    '[data-slot="diff-code-row"]'
  );
  const lastRow = lastActive.parentElement?.closest<HTMLElement>(
    '[data-slot="diff-code-row"]'
  );

  // Split code rows hold one logical line each, without newline characters.
  if (firstRow && lastRow) {
    const hasCode = (text: string) => /[^\s\u200B\uFEFF]/.test(text);
    const firstRowNodes = collectTextNodes([firstRow]);
    const lastRowNodes = collectTextNodes([lastRow]);

    return (
      hasCode(firstActive.data.slice(0, firstOffset)) ||
      firstRowNodes
        .slice(0, Math.max(0, firstRowNodes.indexOf(firstActive)))
        .some(({ data }) => hasCode(data)) ||
      hasCode(lastActive.data.slice(lastOffset)) ||
      lastRowNodes
        .slice(lastRowNodes.indexOf(lastActive) + 1)
        .some(({ data }) => hasCode(data))
    );
  }

  const allNodes = collectTextNodes([codePre]);
  const firstIndex = allNodes.indexOf(firstActive);
  const lastIndex = allNodes.indexOf(lastActive);

  if (firstIndex === -1 || lastIndex === -1) return false;

  const leadingText = firstActive.data.slice(0, firstOffset);
  if (!leadingText.includes('\n')) {
    for (let index = firstIndex - 1; index >= 0; index -= 1) {
      const text = allNodes[index].data;
      const nlIndex = text.lastIndexOf('\n');
      const tail = nlIndex === -1 ? text : text.slice(nlIndex + 1);

      if (/[^\s\u200B\uFEFF]/.test(tail)) return true;
      if (nlIndex !== -1) break;
    }
  }

  const trailingText = lastActive.data.slice(lastOffset);
  if (!trailingText.includes('\n')) {
    for (let index = lastIndex + 1; index < allNodes.length; index += 1) {
      const text = allNodes[index].data;
      const nlIndex = text.indexOf('\n');
      const head = nlIndex === -1 ? text : text.slice(0, nlIndex);

      if (/[^\s\u200B\uFEFF]/.test(head)) return true;
      if (nlIndex !== -1) break;
    }
  }

  return false;
};

// Measures active hunk spans per enclosing block: multi-row and whole-line
// hunks take the union of their wrapped client rects across the block/pre
// width, while single-row inline hunks that share a visual line stay tight so
// their frame never swallows or slices an adjacent wrapped hunk.
const measureHunkOverlayRects = (
  container: HTMLElement,
  elements: readonly HTMLElement[]
): ActiveOutlineRect[] => {
  if (
    elements.length === 0 ||
    elements.some(isVoidDiffElement) ||
    typeof document.createRange !== 'function'
  ) {
    return [];
  }

  const containerRect = container.getBoundingClientRect();
  const originLeft = containerRect.left + container.clientLeft;
  const originTop = containerRect.top + container.clientTop;
  const hasWidthClamp = container.clientWidth > 4;
  const clipLeft = hasWidthClamp ? 2 : Number.NEGATIVE_INFINITY;
  const clipRight = hasWidthClamp
    ? container.clientWidth - 2
    : Number.POSITIVE_INFINITY;

  const blockGroups = new Map<HTMLElement | null, HTMLElement[]>();

  for (const element of elements) {
    const block = enclosingDiffBlockOf(container, element);
    const group = blockGroups.get(block);

    if (group) {
      group.push(element);
    } else {
      blockGroups.set(block, [element]);
    }
  }

  const merged: ActiveOutlineRect[] = [];
  const range = document.createRange();

  for (const [block, groupElements] of blockGroups) {
    const textNodes = collectTextNodes(groupElements);
    const rawRects: Array<{
      bottom: number;
      left: number;
      right: number;
      top: number;
    }> = [];
    let visibleTextNodes: Text[] = [];
    let visibleStartOffset = 0;
    let visibleEndOffset = 0;

    if (textNodes.length > 0) {
      let firstNode = -1;
      let firstOffset = 0;
      let lastNode = -1;
      let lastOffset = 0;

      for (let nodeIndex = 0; nodeIndex < textNodes.length; nodeIndex += 1) {
        const text = textNodes[nodeIndex].data;

        for (let index = 0; index < text.length; index += 1) {
          if (/[^\s\u200B\uFEFF]/.test(text[index])) {
            if (firstNode < 0) {
              firstNode = nodeIndex;
              firstOffset = index;
            }
            lastNode = nodeIndex;
            lastOffset = index + 1;
          }
        }
      }

      const hasVisibleText = firstNode >= 0;
      const startNodeIndex = hasVisibleText ? firstNode : 0;
      const endNodeIndex = hasVisibleText ? lastNode : textNodes.length - 1;
      visibleTextNodes = textNodes.slice(startNodeIndex, endNodeIndex + 1);
      visibleStartOffset = hasVisibleText ? firstOffset : 0;
      visibleEndOffset = hasVisibleText
        ? lastOffset
        : textNodes[endNodeIndex].data.length;
      let atLineStart = false;

      for (
        let nodeIndex = startNodeIndex;
        nodeIndex <= endNodeIndex;
        nodeIndex += 1
      ) {
        const textNode = textNodes[nodeIndex];
        const sliceStart =
          nodeIndex === startNodeIndex && hasVisibleText ? firstOffset : 0;
        const sliceEnd =
          nodeIndex === endNodeIndex && hasVisibleText
            ? lastOffset
            : textNode.data.length;

        if (sliceEnd <= sliceStart) continue;

        let cursor = sliceStart;

        while (cursor < sliceEnd) {
          const nlIndex = textNode.data.indexOf('\n', cursor);
          const hasNewline = nlIndex !== -1 && nlIndex < sliceEnd;
          let segStart = cursor;
          let segEnd = hasNewline ? nlIndex : sliceEnd;

          if (segEnd > segStart && textNode.data[segEnd - 1] === '\r') {
            segEnd -= 1;
          }

          if (hasVisibleText && atLineStart) {
            const segment = textNode.data.slice(segStart, segEnd);
            const trimmedStart = segment.search(/[^\s\u200B\uFEFF]/);

            if (trimmedStart < 0) {
              segStart = segEnd;
            } else {
              segStart += trimmedStart;
              atLineStart = false;
            }
          }

          if (hasVisibleText && hasNewline && segEnd > segStart) {
            while (
              segEnd > segStart &&
              /[\s\u200B\uFEFF]/.test(textNode.data[segEnd - 1])
            ) {
              segEnd -= 1;
            }
          }

          if (segEnd > segStart) {
            range.setStart(textNode, segStart);
            range.setEnd(textNode, segEnd);

            for (const rect of Array.from(range.getClientRects())) {
              if (rect.width <= 0.5 || rect.height <= 0.5) continue;

              const left = Math.max(clipLeft, rect.left - originLeft);
              const right = Math.min(clipRight, rect.right - originLeft);
              const top = rect.top - originTop;
              const bottom = rect.bottom - originTop;

              if (right - left <= 0.5 || bottom - top <= 0.5) continue;
              rawRects.push({ bottom, left, right, top });
            }
          }

          if (hasNewline) {
            atLineStart = true;
            cursor = nlIndex + 1;
          } else {
            cursor = sliceEnd;
          }
        }
      }
    }

    const codePre = block?.querySelector<HTMLElement>('pre') ?? null;
    const isCodeFrame = Boolean(
      codePre && groupElements.every((el) => codePre.contains(el))
    );
    const frameElement = isCodeFrame ? codePre : block;
    const frameRect = frameElement?.getBoundingClientRect() ?? null;
    const hasFrameBounds = Boolean(
      frameElement &&
      frameRect &&
      frameRect.width > 0.5 &&
      frameRect.height > 0.5
    );

    let top = 0;
    let bottom = 0;
    let left = 0;
    let right = 0;
    let inline = false;

    if (rawRects.length > 0) {
      top = Math.min(...rawRects.map((rect) => rect.top));
      bottom = Math.max(...rawRects.map((rect) => rect.bottom));
      left = Math.min(...rawRects.map((rect) => rect.left));
      right = Math.max(...rawRects.map((rect) => rect.right));

      if (hasFrameBounds && frameElement && frameRect) {
        const style = getComputedStyle(frameElement);
        const padLeft = Number.parseFloat(style.paddingLeft) || 0;
        const padRight = Number.parseFloat(style.paddingRight) || 0;
        const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0;
        const borderRight = Number.parseFloat(style.borderRightWidth) || 0;
        const contentLeft = frameRect.left + borderLeft + padLeft - originLeft;
        const contentRight =
          frameRect.right - borderRight - padRight - originLeft;
        const cell = block?.closest<HTMLElement>('td, th') ?? null;
        const clampBox = isCodeFrame
          ? frameRect
          : cell && container.contains(cell)
            ? cell.getBoundingClientRect()
            : null;
        const minLeft = clampBox
          ? Math.max(clipLeft, clampBox.left - originLeft + 2)
          : clipLeft;
        const maxRight = clampBox
          ? Math.min(clipRight, clampBox.right - originLeft - 2)
          : clipRight;
        const maxLineHeight = Math.max(
          ...rawRects.map((rect) => rect.bottom - rect.top)
        );
        const isMultiRow = bottom - top > maxLineHeight * 1.35;
        const frameTop = frameRect.top - originTop;
        const frameBottom = frameRect.bottom - originTop;
        const useInlineBounds =
          !isMultiRow &&
          Boolean(
            (block &&
              hasPeerHunkOnVisualRow(
                block,
                groupElements,
                originTop,
                top,
                bottom
              )) ||
            (isCodeFrame &&
              codePre &&
              hasUnchangedCodeOnLogicalLine(
                codePre,
                visibleTextNodes,
                visibleStartOffset,
                visibleEndOffset
              ))
          );

        if (useInlineBounds) {
          inline = true;

          // Include painted leading/trailing inline spaces on the active span
          // without pulling in newline rects.
          for (const element of groupElements) {
            if (element.textContent?.includes('\n')) continue;

            for (const rect of Array.from(element.getClientRects())) {
              if (rect.width <= 0.5 || rect.height <= 0.5) continue;
              const elTop = rect.top - originTop;
              const elBottom = rect.bottom - originTop;

              if (Math.min(elBottom, bottom) - Math.max(elTop, top) <= 1) {
                continue;
              }
              left = Math.min(left, Math.max(clipLeft, rect.left - originLeft));
              right = Math.max(
                right,
                Math.min(clipRight, rect.right - originLeft)
              );
            }
          }

          left = Math.max(minLeft, left - 2);
          right = Math.min(maxRight, right + 2);
          top = isCodeFrame ? Math.max(frameTop + 2, top - 2) : top - 2;
          bottom = isCodeFrame
            ? Math.min(frameBottom - 2, bottom + 2)
            : bottom + 2;
        } else if (isCodeFrame) {
          const rowRects = [
            ...new Set(
              groupElements.flatMap((element) => {
                const row = element.closest<HTMLElement>(
                  '[data-slot="diff-code-row"]'
                );

                return row && codePre?.contains(row) ? [row] : [];
              })
            ),
          ]
            .map((row) => row.getBoundingClientRect())
            .filter((rect) => rect.height > 0.5);

          left = Math.max(minLeft, contentLeft - 12);
          right = Math.min(maxRight, contentRight + 6);
          if (rowRects.length > 0) {
            top = Math.max(
              frameTop + 2,
              Math.min(...rowRects.map((rect) => rect.top - originTop))
            );
            bottom = Math.min(
              frameBottom - 2,
              Math.max(...rowRects.map((rect) => rect.bottom - originTop))
            );
          } else {
            top = Math.max(frameTop + 2, top - 3);
            bottom = Math.min(frameBottom - 2, bottom + 3);
          }
        } else {
          left = Math.max(minLeft + 4, contentLeft - 10);
          right = Math.min(maxRight - 4, contentRight + 6);
          top = frameTop - 3;
          bottom = frameBottom + 3;
        }
      }
    } else if (
      hasFrameBounds &&
      frameRect &&
      block &&
      groupElements.includes(block)
    ) {
      left = Math.max(clipLeft + 4, frameRect.left - originLeft - 10);
      right = Math.min(clipRight - 4, frameRect.right - originLeft + 6);
      top = frameRect.top - originTop;
      bottom = frameRect.bottom - originTop;
    } else {
      continue;
    }

    if (right - left <= 0.5 || bottom - top <= 0.5) continue;

    merged.push({
      height: Math.round((bottom - top) * 2) / 2,
      inline,
      left: Math.round(left * 2) / 2,
      top: Math.round(top * 2) / 2,
      width: Math.round((right - left) * 2) / 2,
    });
  }

  return merged;
};

function ActiveHunkOutlines({
  rects,
}: {
  rects: readonly ActiveOutlineRect[];
}) {
  return rects.map((rect, index) => (
    <div
      key={index}
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute',
        rect.inline
          ? 'rounded-sm ring-1 ring-ring/55'
          : "rounded-md bg-foreground/[0.03] before:absolute before:inset-y-1 before:start-0 before:w-0.5 before:rounded-full before:bg-foreground/60 before:content-['']"
      )}
      data-diff-active-outline="true"
      data-diff-active-outline-mode={rect.inline ? 'inline' : 'block'}
      style={{
        height: rect.height,
        left: rect.left,
        top: rect.top,
        width: rect.width,
      }}
    />
  ));
}

// Hunks follow `comparison.changes`, each holding the outermost painted
// elements of that change in each pane, so a hunk highlights on both sides.
const isContainedOrInlineAdjacent = (
  existing: readonly HTMLElement[],
  candidate: HTMLElement
) =>
  existing.some((el) => {
    if (el === candidate || el.contains(candidate) || candidate.contains(el)) {
      return true;
    }
    if (
      el.hasAttribute('data-diff-block-kind') ||
      candidate.hasAttribute('data-diff-block-kind')
    ) {
      return false;
    }
    return inlineSiblings(el, candidate) || inlineSiblings(candidate, el);
  });

// Each selector picks one pane's painted elements: the two Split panes, or
// the Unified view's code rows.
const collectPaintedHunks = (
  container: HTMLElement,
  comparison: Comparison,
  paneSelectors: readonly string[]
) => {
  const painted = paneSelectors.map((selector) =>
    Array.from(container.querySelectorAll<HTMLElement>(selector))
  );

  const raw = comparison.changes
    .flatMap(({ effects, id }) =>
      effects.map((effect) => ({
        id,
        panes: painted.map((elements) =>
          elements.filter((element) => {
            if (element.getAttribute('data-diff-effect-id') !== effect.id) {
              return false;
            }

            for (
              let ancestor = element.parentElement;
              ancestor && ancestor !== container;
              ancestor = ancestor.parentElement
            ) {
              if (ancestor.getAttribute('data-diff-effect-id') === effect.id) {
                return false;
              }
            }

            return true;
          })
        ),
      }))
    )
    .filter(({ panes }) => panes.some((group) => group.length > 0));

  const merged: Array<{ id: string; panes: HTMLElement[][] }> = [];

  for (const hunk of raw) {
    const owner = merged.find((existing) =>
      hunk.panes.some((group, paneIndex) =>
        group.some((element) =>
          isContainedOrInlineAdjacent(existing.panes[paneIndex], element)
        )
      )
    );

    if (owner) {
      hunk.panes.forEach((group, paneIndex) => {
        for (const element of group) {
          if (
            !owner.panes[paneIndex].some(
              (existing) => existing === element || existing.contains(element)
            )
          ) {
            owner.panes[paneIndex].push(element);
          }
        }
      });
    } else {
      merged.push({
        id: hunk.id,
        panes: hunk.panes.map((group) => [...group]),
      });
    }
  }

  return merged;
};

const touchesNamedRoot = ({ change, changes }: Comparison) =>
  change.createRoots.size > 0 ||
  change.deleteRoots.size > 0 ||
  changes.some(({ after, before }) =>
    [...before, ...after].some(({ root }) => root !== null)
  );

const isLegacyAuthoredDeleteLeaf = (
  node: Readonly<Record<string, unknown>>
): boolean =>
  Array.isArray(node.authored) &&
  node.authored.length > 0 &&
  node.authored.every(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      (entry as Readonly<Record<string, unknown>>).kind === 'delete'
  );

const stripLegacyAuthoredTextMarks = (
  nodes: readonly NodeJSON[]
): { changed: boolean; nodes: readonly NodeJSON[] } => {
  let changed = false;
  const out: NodeJSON[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') {
      out.push(node);
      continue;
    }
    const rec = node as Readonly<Record<string, unknown>>;
    if (typeof rec.text === 'string') {
      if (!Object.hasOwn(rec, 'authored')) {
        out.push(node);
        continue;
      }
      changed = true;
      if (isLegacyAuthoredDeleteLeaf(rec)) continue;
      const { authored: _authored, ...rest } = rec;
      out.push(rest as unknown as NodeJSON);
      continue;
    }
    if (Array.isArray(rec.children)) {
      const childRes = stripLegacyAuthoredTextMarks(
        rec.children as readonly NodeJSON[]
      );
      if (childRes.changed) {
        changed = true;
        const nextChildren =
          childRes.nodes.length > 0
            ? childRes.nodes
            : rec.children.some(
                  (c) =>
                    typeof c === 'object' &&
                    c !== null &&
                    typeof (c as Readonly<Record<string, unknown>>).text ===
                      'string'
                )
              ? ([{ text: '' }] as readonly NodeJSON[])
              : childRes.nodes;
        out.push({ ...rec, children: nextChildren } as unknown as NodeJSON);
        continue;
      }
    }
    out.push(node);
  }
  return changed ? { changed: true, nodes: out } : { changed: false, nodes };
};

const unwrapDocumentValue = (
  value: EditorOptions['initialValue']
): DocumentJSON | readonly NodeJSON[] => {
  if (!value || typeof value === 'string') return { children: [] };
  if ('children' in value) {
    const childrenRes = stripLegacyAuthoredTextMarks(value.children);
    let rootsChanged = false;
    let nextRoots = value.roots;
    if (value.roots) {
      const updated: Record<string, readonly NodeJSON[]> = {};
      for (const [key, list] of Object.entries(value.roots)) {
        const res = stripLegacyAuthoredTextMarks(list);
        if (res.changed) rootsChanged = true;
        updated[key] = res.nodes;
      }
      if (rootsChanged) nextRoots = updated;
    }
    if (!childrenRes.changed && !rootsChanged) return value;
    return {
      ...value,
      children: childrenRes.nodes,
      ...(nextRoots ? { roots: nextRoots } : {}),
    };
  }
  return stripLegacyAuthoredTextMarks(value).nodes;
};

const toDocumentValue = (
  value: EditorOptions['initialValue']
): DocumentJSON => {
  const unwrapped = unwrapDocumentValue(value);

  return 'children' in unwrapped ? unwrapped : { children: unwrapped };
};

const stripReviewProposalRecords = (doc: DocumentJSON): DocumentJSON => {
  if (!doc.records || !('review-proposals' in doc.records)) return doc;
  const { 'review-proposals': _, ...rest } = doc.records;
  return Object.keys(rest).length > 0
    ? { ...doc, records: rest }
    : { children: doc.children, ...(doc.roots ? { roots: doc.roots } : {}) };
};

const projectAfterDocument = (
  value: EditorOptions['initialValue'],
  plugins: readonly Plugin[],
  userId: string
): DocumentJSON => {
  const document = toDocumentValue(value);
  if (!document.records || !('review-proposals' in document.records)) {
    return document;
  }
  const scratch = createEditor({
    initialValue: document,
    plugins,
    userId,
  });
  try {
    const pending = authoredChanges(scratch);
    if (pending.length > 0) {
      authoredReject(
        scratch,
        pending.map((item) => item.id)
      );
    }
    return stripReviewProposalRecords(valueOf(scratch));
  } finally {
    destroyEditor(scratch);
  }
};

const destroyedEditors = new WeakSet<Editor>();
const retiredEditors = new WeakSet<Editor>();
const disconnectedEditors = new WeakSet<Editor>();
const editorIds = new WeakMap<Editor, number>();
let nextEditorId = 0;

const editorKeyOf = (editor: Editor) => {
  let id = editorIds.get(editor);
  if (id === undefined) {
    nextEditorId += 1;
    id = nextEditorId;
    editorIds.set(editor, id);
  }

  return id;
};

const destroyEditor = (editor: Editor | null | undefined) => {
  if (!editor || destroyedEditors.has(editor)) return;
  destroyedEditors.add(editor);
  editor.destroy();
};

const emptyPlugins: readonly Plugin[] = [];
const SPLIT_MIN_WIDTH = 560;
const noFoldKeys: ReadonlySet<string> = new Set();

function SplitDiffView({
  activeOutlineRects,
  afterLabel,
  beforeLabel,
  comparison,
  contentClassName,
  contextBlocks,
  editor,
  expanded,
  onContainerRef,
  onExpand,
  onFoldRuns,
  onLayout,
}: {
  activeOutlineRects: ReadonlyArray<readonly ActiveOutlineRect[]>;
  afterLabel: string;
  beforeLabel: string;
  comparison: Comparison;
  contentClassName?: string;
  contextBlocks: number;
  editor: Editor;
  expanded: ReadonlySet<string> | null;
  onContainerRef: React.RefCallback<HTMLDivElement>;
  onExpand: (key: string) => void;
  onFoldRuns: (runs: readonly FoldRun[]) => void;
  onLayout?: () => void;
}) {
  const splitViews = React.useMemo(
    () => ({
      after: authoredEditor(editor, 'accepted'),
      before: authoredEditor(editor, 'original'),
    }),
    [editor]
  );
  const beforeChildren = comparison.before.document.children;
  const afterChildren = comparison.after.document.children;
  const splitLayout = React.useMemo(
    () =>
      pairSplitBlocks(
        splitPaintOf(beforeChildren, comparison, 'before').topLevel,
        splitPaintOf(afterChildren, comparison, 'after').topLevel,
        comparison
      ),
    [afterChildren, beforeChildren, comparison]
  );
  const [spacerRects, setSpacerRects] = React.useState<
    Readonly<Record<string, SpacerRect>>
  >({});
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const setContainer = React.useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      onContainerRef(node);
    },
    [onContainerRef]
  );

  const foldRects = useFoldLayout({
    align: (contents) => {
      const next = alignSplitBlocks(contents, splitLayout);

      setSpacerRects((current) =>
        Object.keys(next).length === Object.keys(current).length &&
        Object.entries(next).every(
          ([key, rect]) =>
            current[key]?.top === rect.top &&
            current[key]?.height === rect.height
        )
          ? current
          : next
      );
    },
    contents: () => {
      const contents = diffPanes.flatMap(
        (pane) =>
          containerRef.current?.querySelector<HTMLElement>(
            `[data-diff-pane="${pane}"] [data-slot="document-diff-pane-content"]`
          ) ?? []
      );

      return contents.length === diffPanes.length ? contents : null;
    },
    contextBlocks,
    expanded,
    layoutKey: splitLayout,
    onFoldRuns,
    onLayout,
    rowsOf: (contents) => splitRowsOf(contents, splitLayout),
  });

  return (
    <div
      ref={setContainer}
      className={cn(
        'grid grid-cols-2 items-stretch gap-3',
        activeHunkClassName,
        foldClassName,
        splitDiffVoidClassName
      )}
      data-slot="document-diff-split"
      data-split-diff={comparison.id}
    >
      {diffPanes.map((pane, side) => {
        const label = pane === 'before' ? beforeLabel : afterLabel;

        return (
          <section
            key={pane}
            aria-label={label}
            className="flex min-w-0 flex-col gap-1.5"
            data-diff-pane={pane}
          >
            <div className={cn('text-xs font-medium', textSides[pane].title)}>
              {label}
            </div>
            <div
              className="relative flex-1 rounded-md border"
              data-slot="document-diff-pane-content"
            >
              <EditorRoot editor={splitViews[pane]} readOnly>
                <PlateView
                  aria-label={`${label} document`}
                  className={cn(
                    'overflow-x-auto',
                    diffEditorBaseClassName,
                    splitDiffClassName,
                    contentClassName
                  )}
                  data-editor-root=""
                  tabIndex={-1}
                />
              </EditorRoot>
              {splitLayout.spacers.flatMap((spacer) =>
                spacer.pane === pane ? (
                  <div
                    key={spacer.key}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-3 rounded-xs bg-[repeating-linear-gradient(135deg,var(--border)_0_1px,transparent_1px_8px)] select-none"
                    data-diff-spacer="true"
                    style={{
                      height: spacerRects[spacer.key]?.height ?? 0,
                      top: spacerRects[spacer.key]?.top ?? 0,
                    }}
                  />
                ) : (
                  []
                )
              )}
              <ActiveHunkOutlines
                rects={activeOutlineRects[side] ?? emptyOutlineRects}
              />
              <FoldButtons onExpand={onExpand} rects={foldRects} side={side} />
            </div>
          </section>
        );
      })}
    </div>
  );
}

type DocumentDiffProps = (
  | Readonly<{
      after?: undefined;
      before?: undefined;
      comparison: Comparison;
      identity?: undefined;
    }>
  | Readonly<{
      after: EditorOptions['initialValue'];
      before: EditorOptions['initialValue'];
      comparison?: undefined;
      identity?: 'authoritative' | 'reconcile';
    }>
) &
  Readonly<{
    /** Split view label of the modified document. */
    afterLabel?: string;
    /** Split view label of the original document. */
    beforeLabel?: string;
    className?: string;
    /** Controlled `Changes only` mode; pair it with `onCollapseUnchangedChange`. */
    collapseUnchanged?: boolean;
    /** Extra classes forwarded to the Unified and Split document content panes. */
    contentClassName?: string;
    /** Unchanged top-level blocks kept visible around each change. Defaults to 1. */
    contextBlocks?: number;
    /** Initial `Changes only` mode when uncontrolled. Defaults to `false`. */
    defaultCollapseUnchanged?: boolean;
    defaultView?: 'split' | 'unified';
    /** Keeps narrow headers to one row by hiding the disabled Split toggle and redundant change count when paged. */
    compactHeader?: boolean;
    /** Optional action controls rendered in the diff header beside view toggles. */
    headerActions?: React.ReactNode;
    /** Optional comparison context rendered before the change count in the diff header. */
    headerPrefix?: React.ReactNode;
    /** Hides the `1 / 1` change pager when there is one change. Defaults to `false`. */
    hideSingleHunkNav?: boolean;
    /** Initial scroll offset restored on the diff body once content mounts. */
    initialScrollTop?: number;
    /** Called when the user clicks Back to Edit from a comparison error state. */
    onBackToEdit?: () => void;
    onCollapseUnchangedChange?: (collapsed: boolean) => void;
    /** Called when the user retries a failed comparison. */
    onRetry?: () => void;
    onSelectionChange?: (
      changeIds: readonly string[],
      comparison: Comparison
    ) => void;
    onViewChange?: (view: 'split' | 'unified') => void;
    /** Isolated schema and render plugins (omit live sync or suggestion-toast kits). */
    plugins?: readonly Plugin[];
    schema?: DiffSchemaInput;
    /** Scroll the first change into view on mount. Defaults to `true`. */
    scrollOnMount?: boolean;
    showInspector?: boolean;
    /** Extra classes applied only to the Unified document content surface. */
    unifiedContentClassName?: string;
    userId?: string;
    /** `'frameless'` renders a pinned control bar over an unbordered document canvas. */
    variant?: 'framed' | 'frameless';
    /** Controlled view mode; pair it with `onViewChange`. */
    view?: 'split' | 'unified';
  }>;

function handleDiffPointerDown(event: PointerEvent) {
  const container = event.currentTarget;
  if (!(container instanceof HTMLElement)) return;
  const target = event.target instanceof Element ? event.target : null;
  if (
    target?.closest(
      'a, button, input, select, summary, textarea, [tabindex]:not([tabindex="-1"])'
    )
  ) {
    return;
  }
  container.focus({ preventScroll: true });
}

/**
 * Compares two documents (or renders a pre-computed `Comparison`) inline as
 * read-only suggestion marks, falling back to the structured `<Diff>` when the
 * comparison cannot be shown inline. `PersistedDocument` inputs are unwrapped
 * and validated structurally against the preview schema so snapshots saved
 * without `AuthoredPlugin` compare cleanly, and pending authored suggestions on
 * `before` and `after` are projected to their accepted state before diffing.
 * The split view shows the original and modified documents side by side as
 * the preview editor's accepted and proposed previews, each painting its side
 * of every change, with paired top-level blocks aligned.
 */
export function DocumentDiff({
  after,
  afterLabel = 'Modified',
  before,
  beforeLabel = 'Original',
  className,
  collapseUnchanged,
  comparison: providedComparison,
  contentClassName,
  compactHeader = false,
  contextBlocks = 1,
  defaultCollapseUnchanged = false,
  defaultView = 'unified',
  headerActions,
  headerPrefix,
  hideSingleHunkNav = false,
  identity,
  initialScrollTop,
  onBackToEdit,
  onCollapseUnchangedChange,
  onRetry,
  onSelectionChange,
  onViewChange,
  plugins = emptyPlugins,
  schema,
  scrollOnMount = true,
  showInspector = false,
  unifiedContentClassName,
  userId = 'diff',
  variant = 'framed',
  view: controlledView,
}: DocumentDiffProps) {
  const [uncontrolledView, setUncontrolledView] = React.useState(defaultView);
  const diffView = controlledView ?? uncontrolledView;
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [isNarrow, setIsNarrow] = React.useState(false);

  // An unmeasured width (0 before layout, during SSR or in test DOMs) keeps
  // the requested view.
  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current;

    if (!container) return undefined;

    const measure = () => {
      const { width } = container.getBoundingClientRect();

      setIsNarrow(width > 0 && width < SPLIT_MIN_WIDTH);
    };

    measure();

    return observeResize(container, measure);
  }, []);

  // A narrow pane shows Unified without dropping the Split preference, so
  // widening the pane restores it.
  const effectiveView = isNarrow ? 'unified' : diffView;

  const changeView = (next: 'split' | 'unified') => {
    if (next === effectiveView) return;
    if (controlledView === undefined) setUncontrolledView(next);
    onViewChange?.(next);
  };

  const [uncontrolledCollapsed, setUncontrolledCollapsed] = React.useState(
    defaultCollapseUnchanged
  );
  const collapsed = collapseUnchanged ?? uncontrolledCollapsed;

  const changeCollapsed = (next: boolean) => {
    if (collapseUnchanged === undefined) setUncontrolledCollapsed(next);
    onCollapseUnchangedChange?.(next);
  };

  const [stablePlugins, setStablePlugins] = React.useState(plugins);

  if (
    plugins !== stablePlugins &&
    (plugins.length !== stablePlugins.length ||
      plugins.some((plugin, index) => plugin !== stablePlugins[index]))
  ) {
    setStablePlugins(plugins);
  }

  const resolvedPlugins = React.useMemo(() => {
    const next = [...stablePlugins];
    if (
      !next.some(
        (p) => (p as { readonly key?: string }).key === AuthoredPlugin.key
      )
    ) {
      next.push(AuthoredPlugin);
    }
    if (
      !next.some(
        (p) => (p as { readonly key?: string }).key === AuthoredReactPlugin.key
      )
    ) {
      next.push(AuthoredReactPlugin);
    }
    return next;
  }, [stablePlugins]);
  const [retryCount, setRetryCount] = React.useState(0);
  const [result, setResult] = React.useState<Readonly<{
    comparison: Comparison | null;
    editor: Editor | null;
    error: string | null;
    importedIds: ReadonlySet<string>;
  }> | null>(null);
  // The last editor handed to state, destroyed on real unmount even when its
  // render never committed.
  const handedOffRef = React.useRef<Editor | null>(null);
  const committedEditorRef = React.useRef<Editor | null>(null);
  const completedInputsRef = React.useRef<Readonly<{
    after: EditorOptions['initialValue'] | undefined;
    before: EditorOptions['initialValue'] | undefined;
    comparison: Comparison | undefined;
    identity: 'authoritative' | 'reconcile' | undefined;
    resolvedPlugins: readonly Plugin[];
    retryCount: number;
    schema: DiffSchemaInput;
    userId: string;
  }> | null>(null);

  const handleRetry = () => {
    completedInputsRef.current = null;
    setResult(null);
    setRetryCount((count) => count + 1);
    onRetry?.();
  };

  React.useEffect(() => {
    const prev = completedInputsRef.current;

    if (
      prev &&
      prev.after === after &&
      prev.before === before &&
      prev.comparison === providedComparison &&
      prev.identity === identity &&
      prev.resolvedPlugins === resolvedPlugins &&
      prev.retryCount === retryCount &&
      prev.schema === schema &&
      prev.userId === userId
    ) {
      return undefined;
    }

    const controller = new AbortController();
    const highlight = createSplitDiffHighlight();
    const previewPlugins = [
      highlight.plugin,
      ...resolvedPlugins,
      AuthoredPlugin.configure({ insertAfterDelete: true }),
    ];
    let previewEditor: Editor | null = null;
    let handedOff = false;

    const releaseUncommittedHandOff = () => {
      if (
        handedOffRef.current &&
        handedOffRef.current !== committedEditorRef.current
      ) {
        destroyEditor(handedOffRef.current);
        handedOffRef.current = null;
      }
    };

    const run = async () => {
      try {
        if (
          !providedComparison &&
          (before === undefined || after === undefined)
        ) {
          return;
        }

        previewEditor = createEditor({
          initialValue: providedComparison
            ? providedComparison.before.document
            : unwrapDocumentValue(before),
          plugins: previewPlugins,
          userId,
        });

        let authoredInstalled = hasPlugin(previewEditor, AuthoredPlugin);

        if (!providedComparison && authoredInstalled) {
          const pending = authoredChanges(previewEditor);
          if (pending.length > 0) {
            authoredReject(
              previewEditor,
              pending.map((item) => item.id)
            );
          }

          if (authoredChanges(previewEditor).length > 0) {
            const cleanBefore = stripReviewProposalRecords(
              projectAuthoredDocument(previewEditor, 'accepted')
            );

            destroyEditor(previewEditor);
            previewEditor = createEditor({
              initialValue: cleanBefore,
              plugins: previewPlugins,
              userId,
            });
            authoredInstalled = hasPlugin(previewEditor, AuthoredPlugin);
          }
        }

        const resolvedAfter = !providedComparison
          ? authoredInstalled
            ? projectAfterDocument(after, previewPlugins, userId)
            : unwrapDocumentValue(after)
          : undefined;
        if (resolvedAfter) {
          const knownTypes = previewEditor.state.schema.nodes;
          const validateNodes = (nodes: readonly NodeJSON[]) => {
            for (const node of nodes) {
              if (!isElementNode(node)) continue;
              if (!knownTypes[node.type] && !knownTypes['*']) {
                throw new Error(`Unknown element type "${node.type}".`);
              }
              validateNodes(node.children);
            }
          };
          validateNodes(
            'children' in resolvedAfter ? resolvedAfter.children : resolvedAfter
          );
        }

        const comparison =
          providedComparison ??
          (await compare({
            after: resolvedAfter ?? valueOf(previewEditor),
            before: stripReviewProposalRecords(valueOf(previewEditor)),
            ...(identity ? { identity } : {}),
            ...(schema ? { schema } : {}),
            signal: controller.signal,
          }));

        if (controller.signal.aborted) {
          destroyEditor(previewEditor);
          return;
        }

        highlight.setComparison(comparison);

        // `<EditorContent>` shows only the primary root, so a change in a
        // named root would be invisible inline.
        const imported =
          authoredInstalled && !touchesNamedRoot(comparison)
            ? authoredPropose(previewEditor, (tx) => {
                rewriteContent(tx, comparison.after.document.children);
              })
            : null;
        const inline =
          imported?.status === 'committed' || imported?.status === 'unchanged';

        releaseUncommittedHandOff();

        if (inline) {
          handedOff = true;
          handedOffRef.current = previewEditor;
        } else {
          destroyEditor(previewEditor);
        }

        completedInputsRef.current = {
          after,
          before,
          comparison: providedComparison,
          identity,
          resolvedPlugins,
          retryCount,
          schema,
          userId,
        };
        setResult({
          comparison,
          editor: inline ? previewEditor : null,
          error: null,
          importedIds: new Set(inline && imported ? [imported.id] : []),
        });
      } catch (error) {
        destroyEditor(previewEditor);

        if (controller.signal.aborted) return;

        completedInputsRef.current = null;
        releaseUncommittedHandOff();
        setResult({
          comparison: null,
          editor: null,
          error: error instanceof Error ? error.message : 'Comparison failed.',
          importedIds: new Set(),
        });
      }
    };

    void run();

    return () => {
      controller.abort();
      if (!handedOff) {
        destroyEditor(previewEditor);
      }
    };
  }, [
    after,
    before,
    identity,
    providedComparison,
    resolvedPlugins,
    retryCount,
    schema,
    userId,
  ]);

  const committedEditor = result?.editor ?? null;

  // Insertion effects survive `<Activity>` hides and StrictMode replays, while
  // passive effects run after `<EditorRoot>` unmounts. Destroying only once
  // both have cleaned up keeps a hidden `<Activity>` editor live for reveal
  // and still destroys it on replacement or real unmount (even while hidden).
  React.useInsertionEffect(
    () => () => {
      if (!committedEditor) return;
      retiredEditors.add(committedEditor);
      if (disconnectedEditors.has(committedEditor)) {
        if (committedEditorRef.current === committedEditor) {
          committedEditorRef.current = null;
        }
        if (handedOffRef.current === committedEditor) {
          handedOffRef.current = null;
        }
        destroyEditor(committedEditor);
      }
    },
    [committedEditor]
  );

  React.useEffect(() => {
    committedEditorRef.current = committedEditor;
    if (committedEditor) disconnectedEditors.delete(committedEditor);

    return () => {
      if (!committedEditor) return;
      disconnectedEditors.add(committedEditor);
      if (retiredEditors.has(committedEditor)) {
        if (committedEditorRef.current === committedEditor) {
          committedEditorRef.current = null;
        }
        if (handedOffRef.current === committedEditor) {
          handedOffRef.current = null;
        }
        destroyEditor(committedEditor);
      }
    };
  }, [committedEditor]);

  React.useInsertionEffect(
    () => () => {
      if (
        handedOffRef.current &&
        handedOffRef.current !== committedEditorRef.current
      ) {
        destroyEditor(handedOffRef.current);
      }
      handedOffRef.current = null;
    },
    []
  );

  const comparison = result?.comparison ?? null;
  const isSplit = effectiveView === 'split';

  // Each hunk holds one element list per pane, so a split hunk highlights and
  // scrolls on both sides at once.
  const hunksRef = React.useRef<HTMLElement[][][]>([]);
  const [hunks, setHunks] = React.useState<Readonly<{
    active: number;
    count: number;
    /** Change id of each split hunk; inline hunks carry none. */
    ids: ReadonlyArray<string | null>;
    importedIds: ReadonlySet<string>;
    scrollSource: 'mount' | 'none' | 'user';
  }> | null>(null);

  const importedIds = result?.importedIds;
  const [hunkRoot, setHunkRoot] = React.useState<HTMLDivElement | null>(null);
  const hunkContainerRef = setHunkRoot;

  const collectHunks = React.useCallback(
    (container: HTMLDivElement | null) => {
      if (!container || !importedIds || !comparison) return [];

      if (container.hasAttribute('data-split-diff')) {
        return collectPaintedHunks(
          container,
          comparison,
          diffPanes.map(
            (pane) => `[data-diff-pane="${pane}"] [data-diff-hunk-id]`
          )
        );
      }

      const mapInlineHunkIds = (
        hunkContainer: HTMLDivElement,
        groups: HTMLElement[][],
        activeComparison: Comparison,
        previewEditor: Editor | null
      ): Array<string | null> => {
        const changesByBlockId = new Map<string, string[]>();

        for (const pane of diffPanes) {
          const snapshotChildren = activeComparison[pane].document.children;
          const { topLevel } = splitPaintOf(
            snapshotChildren,
            activeComparison,
            pane
          );

          for (const change of activeComparison.changes) {
            const spans = change[pane];

            for (const block of topLevel) {
              if (!block.id) continue;
              const [from, to] = block.span;

              if (
                spans.some(
                  (span) =>
                    span.root === null && span.from < to && from < span.to
                )
              ) {
                const list = changesByBlockId.get(block.id);

                if (list) {
                  if (!list.includes(change.id)) list.push(change.id);
                } else {
                  changesByBlockId.set(block.id, [change.id]);
                }
              }
            }
          }
        }

        const domBlocks = topLevelBlocksOf(hunkContainer);
        const editorChildren =
          (previewEditor ? valueOf(previewEditor).children : undefined) ?? [];
        const seenPerBlock = new Map<string, number>();

        return groups.map((group, index) => {
          const first = group[0];
          const blockElement = domBlocks.find(
            (block) => block === first || block.contains(first)
          );
          const blockIndex = blockElement
            ? domBlocks.indexOf(blockElement)
            : -1;
          const node =
            blockIndex >= 0
              ? (editorChildren[blockIndex] as PaintedNode | undefined)
              : undefined;
          const blockId = typeof node?.id === 'string' ? node.id : null;
          const matches = blockId ? changesByBlockId.get(blockId) : undefined;

          if (blockId && matches && matches.length > 0) {
            const offset = seenPerBlock.get(blockId) ?? 0;

            seenPerBlock.set(blockId, offset + 1);
            return matches[Math.min(offset, matches.length - 1)] ?? null;
          }

          return (
            activeComparison.changes[
              Math.min(index, activeComparison.changes.length - 1)
            ]?.id ?? null
          );
        });
      };

      // Unified code rows replace their block's marked leaves, so their
      // hunks come from row paint and every other block keeps inline marks.
      const inlineGroups = collectInlineHunks(container, importedIds)
        .map((group) =>
          group.filter(
            (element) =>
              !element.closest('[data-diff-code-unified]') &&
              !element
                .closest('[data-editor-node="element"]')
                ?.querySelector('[data-diff-code-unified]')
          )
        )
        .filter((group) => group.length > 0);
      const inlineIds = mapInlineHunkIds(
        container,
        inlineGroups,
        comparison,
        committedEditor
      );

      return [
        ...inlineGroups.map((group, index) => ({
          id: inlineIds[index] ?? null,
          panes: [group],
        })),
        ...collectPaintedHunks(container, comparison, [
          '[data-diff-code-unified] [data-diff-hunk-id]',
        ]),
      ].sort((left, right) =>
        left.panes[0][0].compareDocumentPosition(right.panes[0][0]) &
        Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1
      );
    },
    [committedEditor, comparison, importedIds]
  );

  // Collects hunks after child island portals commit, keeping the active hunk
  // when only the view mode changed.
  React.useEffect(() => {
    const container = hunkRoot;
    let cancelled = false;
    let frame = 0;

    const commitHunks = (
      collected: ReturnType<typeof collectHunks>,
      allowRetry: boolean
    ) => {
      hunksRef.current = collected.map(({ panes }) => panes);

      if (container && importedIds) {
        const count = hunksRef.current.length;

        if (
          count === 0 &&
          allowRetry &&
          (comparison?.changes.length ?? 0) > 0
        ) {
          frame = requestAnimationFrame(() => {
            if (cancelled) return;
            commitHunks(collectHunks(container), false);
          });
          return;
        }

        setHunks((current) =>
          count > 0
            ? {
                active:
                  current?.importedIds === importedIds && current.active < count
                    ? current.active
                    : 0,
                count,
                ids: collected.map(({ id }) => id),
                importedIds,
                scrollSource: 'mount',
              }
            : null
        );
      } else if (container) {
        setHunks(null);
      }
    };

    const initial = collectHunks(container);

    hunksRef.current = initial.map(({ panes }) => panes);
    queueMicrotask(() => {
      if (cancelled) return;
      const fresh = collectHunks(container);
      commitHunks(fresh.length > 0 ? fresh : initial, true);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [collectHunks, comparison, hunkRoot, importedIds]);

  const importedIdsRef = React.useRef(importedIds);
  useIsomorphicLayoutEffect(() => {
    importedIdsRef.current = importedIds;
  }, [importedIds]);

  const [activeOutlineRects, setActiveOutlineRects] = React.useState<
    ReadonlyArray<readonly ActiveOutlineRect[]>
  >(emptyPaneOutlineRects);
  const measureActiveOutlinesRef = React.useRef<(() => void) | null>(null);
  const notifyOutlineLayout = React.useCallback(() => {
    measureActiveOutlinesRef.current?.();
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (hunks && importedIds && hunks.importedIds !== importedIds) {
      measureActiveOutlinesRef.current = null;
      return undefined;
    }

    const syncConnectedHunks = () => {
      if (!hunkRoot) return;
      const hasDisconnected = hunksRef.current.some((hunk) =>
        hunk.some((paneGroup) =>
          paneGroup.some((element) => !element.isConnected)
        )
      );

      if (hasDisconnected || (hunks && hunksRef.current.length === 0)) {
        const refreshed = collectHunks(hunkRoot);

        if (refreshed.length > 0) {
          hunksRef.current = refreshed.map(({ panes }) => panes);
        }
      }
    };

    const applyActiveAttributes = () => {
      hunksRef.current.forEach((hunk, index) => {
        const isActive = index === hunks?.active;

        for (const paneGroup of hunk) {
          for (const element of paneGroup) {
            if (isActive) {
              element.setAttribute('data-diff-active-hunk', 'true');
            } else {
              element.removeAttribute('data-diff-active-hunk');
              element.removeAttribute('data-diff-active-overlay');
            }
          }
        }
      });
    };

    const getPaneContainers = (): Array<HTMLElement | null> => {
      if (!hunkRoot) return [];
      if (hunkRoot.hasAttribute('data-split-diff')) {
        return diffPanes.map((pane) =>
          hunkRoot.querySelector<HTMLElement>(
            `[data-diff-pane="${pane}"] [data-slot="document-diff-pane-content"]`
          )
        );
      }
      return [hunkRoot];
    };

    const measureOutlines = () => {
      if (
        hunks &&
        importedIdsRef.current &&
        hunks.importedIds !== importedIdsRef.current
      ) {
        return;
      }
      syncConnectedHunks();
      applyActiveAttributes();
      const activeGroups = hunks ? (hunksRef.current[hunks.active] ?? []) : [];

      if (!hunks || activeGroups.length === 0) {
        setActiveOutlineRects((current) =>
          current.length === 0 ? current : emptyPaneOutlineRects
        );
        return;
      }

      const paneContainers = getPaneContainers();
      const nextRects = activeGroups.map((paneGroup, paneIndex) => {
        const paneContainer = paneContainers[paneIndex];
        const rects = paneContainer
          ? measureHunkOverlayRects(paneContainer, paneGroup)
          : [];

        for (const element of paneGroup) {
          if (rects.length > 0) {
            element.setAttribute('data-diff-active-overlay', 'true');
          } else {
            element.removeAttribute('data-diff-active-overlay');
          }
        }

        return rects;
      });

      setActiveOutlineRects((current) =>
        sameOutlineRects(current, nextRects) ? current : nextRects
      );
    };

    measureActiveOutlinesRef.current = measureOutlines;
    measureOutlines();

    if (!hunks) {
      return () => {
        measureActiveOutlinesRef.current = null;
      };
    }

    const containOnly = hunks.scrollSource === 'mount';
    const shouldScroll =
      hunks.scrollSource === 'user' || (containOnly && scrollOnMount);
    const behavior: ScrollBehavior =
      containOnly || prefersReducedMotion() ? 'auto' : 'smooth';
    const activeGroups = hunksRef.current[hunks.active] ?? [];

    if (shouldScroll) {
      scrollHunkGroups(activeGroups, { behavior, containOnly });
    }

    let mountFrame = 0;

    if (containOnly) {
      mountFrame = requestAnimationFrame(() => {
        syncConnectedHunks();
        const freshGroups = hunksRef.current[hunks.active] ?? [];

        if (scrollOnMount) {
          scrollHunkGroups(freshGroups, {
            behavior: 'auto',
            containOnly: true,
            onlyIfHidden: true,
          });
        }
        measureOutlines();
      });
    }

    return () => {
      measureActiveOutlinesRef.current = null;
      cancelAnimationFrame(mountFrame);
    };
  }, [collectHunks, hunkRoot, hunks, importedIds, scrollOnMount]);

  const bodyElRef = React.useRef<HTMLDivElement | null>(null);
  const appliedInitialScrollRef = React.useRef(false);

  React.useLayoutEffect(() => {
    if (
      appliedInitialScrollRef.current ||
      initialScrollTop === undefined ||
      !hunkRoot ||
      !bodyElRef.current
    ) {
      return;
    }
    appliedInitialScrollRef.current = true;
    bodyElRef.current.scrollTop = initialScrollTop;
    measureActiveOutlinesRef.current?.();
  }, [hunkRoot, initialScrollTop]);

  React.useEffect(() => {
    if (!hunkRoot) return undefined;

    let frame = 0;
    const handleScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        measureActiveOutlinesRef.current?.();
      });
    };

    hunkRoot.addEventListener('scroll', handleScroll, {
      capture: true,
      passive: true,
    });

    return () => {
      cancelAnimationFrame(frame);
      hunkRoot.removeEventListener('scroll', handleScroll, true);
    };
  }, [hunkRoot]);

  const activateHunk = (
    active: number,
    scrollSource: 'none' | 'user' = 'user'
  ) => {
    if (!hunks) return;
    setHunks({ ...hunks, active, scrollSource });
  };

  const navigateHunk = (direction: -1 | 1) => {
    if (!hunks) return;
    setPickedChange(null);
    activateHunk((hunks.active + direction + hunks.count) % hunks.count);
  };

  // Both split and inline hunks carry their owning change id; a manual card
  // pick is scoped to the current comparison and clears when stepping hunks.
  const [pickedChange, setPickedChange] = React.useState<Readonly<{
    comparisonId: string;
    hunk: number;
    id: string;
  }> | null>(null);
  const changeIdOfHunk = (index: number) =>
    hunks?.ids[index] ??
    comparison?.changes[Math.min(index, comparison.changes.length - 1)]?.id ??
    null;
  const activeChangeId = hunks
    ? pickedChange?.comparisonId === comparison?.id &&
      pickedChange?.hunk === hunks.active
      ? pickedChange.id
      : changeIdOfHunk(hunks.active)
    : null;

  const selectChange = (
    changeId: string,
    options?: Readonly<{ scroll?: boolean }>
  ) => {
    if (!hunks || !comparison) return;

    const matchedIndex = hunks.ids.indexOf(changeId);
    const index =
      matchedIndex !== -1
        ? matchedIndex
        : Math.min(
            comparison.changes.findIndex(({ id }) => id === changeId),
            hunks.count - 1
          );

    if (index < 0) return;
    setPickedChange({ comparisonId: comparison.id, hunk: index, id: changeId });
    activateHunk(index, options?.scroll === false ? 'none' : 'user');
  };

  const foldScope = `${comparison?.id ?? ''}:${effectiveView}:${collapsed}`;
  const [expandedDraft, setExpandedDraft] = React.useState<
    Readonly<{ keys: ReadonlySet<string>; scope: string }>
  >(() => ({ keys: noFoldKeys, scope: foldScope }));
  const expandedKeys =
    expandedDraft.scope === foldScope ? expandedDraft.keys : noFoldKeys;
  const expanded = collapsed ? expandedKeys : null;
  const [foldRuns, setFoldRuns] = React.useState<readonly FoldRun[]>([]);
  const reportFoldRuns = React.useCallback((runs: readonly FoldRun[]) => {
    setFoldRuns((current) =>
      current.length === runs.length &&
      current.every(({ key }, index) => key === runs[index].key)
        ? current
        : runs
    );
  }, []);
  const expandFold = (key: string) => {
    setExpandedDraft({
      keys: new Set([...expandedKeys, key]),
      scope: foldScope,
    });
  };
  const context = Math.max(0, Math.floor(contextBlocks));
  const unifiedRef = React.useRef<HTMLDivElement | null>(null);
  const setUnifiedContainer = React.useCallback(
    (node: HTMLDivElement | null) => {
      unifiedRef.current = node;
      hunkContainerRef(node);
    },
    [hunkContainerRef]
  );
  const unifiedFoldRects = useFoldLayout({
    contents: () => (unifiedRef.current ? [unifiedRef.current] : null),
    contextBlocks: context,
    expanded,
    layoutKey: isSplit || !hunkRoot ? null : (committedEditor ?? hunkRoot),
    onFoldRuns: reportFoldRuns,
    onLayout: notifyOutlineLayout,
    rowsOf: unifiedRowsOf,
  });

  const keyStateRef = React.useRef({ hunks, navigateHunk });

  useIsomorphicLayoutEffect(() => {
    keyStateRef.current = { hunks, navigateHunk };
  });

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const handleDiffKeyDown = (event: KeyboardEvent) => {
      const { hunks: currentHunks, navigateHunk: step } = keyStateRef.current;

      if (
        !currentHunks ||
        event.defaultPrevented ||
        isComposingKeyEvent(event)
      ) {
        return;
      }

      if (isHotkey(['shift+f7', 'mod+alt+bracketleft', 'mod+alt+['], event)) {
        event.preventDefault();
        event.stopPropagation();
        step(-1);
      } else if (isHotkey(['f7', 'mod+alt+bracketright', 'mod+alt+]'], event)) {
        event.preventDefault();
        event.stopPropagation();
        step(1);
      }
    };

    container.addEventListener('keydown', handleDiffKeyDown);
    container.addEventListener('pointerdown', handleDiffPointerDown);
    return () => {
      container.removeEventListener('keydown', handleDiffKeyDown);
      container.removeEventListener('pointerdown', handleDiffPointerDown);
    };
  }, []);

  const changeCount = comparison?.changes.length ?? 0;
  const visibleChangeCount =
    committedEditor && hunks ? hunks.count : changeCount;
  const handleSelectionChange =
    onSelectionChange && comparison
      ? (changeIds: readonly string[]) =>
          onSelectionChange(changeIds, comparison)
      : undefined;

  const isFrameless = variant === 'frameless';

  return (
    <div
      className={cn(
        'flex min-w-0 flex-col outline-none',
        isFrameless ? 'min-h-0 flex-1' : 'gap-2',
        className
      )}
      data-diff-narrow={isNarrow ? 'true' : undefined}
      data-slot="document-diff"
      data-variant={variant}
      ref={containerRef}
      tabIndex={-1}
    >
      <div
        className={cn(
          'flex shrink-0 flex-wrap items-center gap-2',
          isFrameless ? 'min-h-11 border-b bg-muted/20 px-3 py-1.5' : 'min-h-8'
        )}
        data-slot="document-diff-header"
      >
        {headerPrefix}
        {!(
          compactHeader &&
          !result?.error &&
          comparison &&
          hunks &&
          visibleChangeCount > 0 &&
          !(hideSingleHunkNav && hunks.count === 1)
        ) && (
          <span aria-live="polite" className="text-xs text-muted-foreground">
            {result?.error
              ? 'Comparison failed'
              : comparison
                ? visibleChangeCount === 0
                  ? 'No changes'
                  : `${visibleChangeCount} ${visibleChangeCount === 1 ? 'change' : 'changes'}`
                : 'Comparing…'}
          </span>
        )}
        {committedEditor && visibleChangeCount > 0 && (
          <div
            className={cn(
              'flex flex-wrap items-center gap-1.5',
              compactHeader && isNarrow && !headerActions
                ? 'ml-auto'
                : 'order-last w-full sm:order-none sm:w-auto'
            )}
          >
            {!(compactHeader && isNarrow) && (
              <div
                aria-label="Diff view mode"
                className="inline-flex h-6 items-center gap-0.5 rounded-md bg-muted p-0.5"
                data-slot="document-diff-view-toggle"
                role="group"
              >
                {(['unified', 'split'] as const).map((mode) => (
                  <button
                    key={mode}
                    aria-pressed={effectiveView === mode}
                    className="inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 text-xs font-medium text-foreground/75 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                    data-state={effectiveView === mode ? 'on' : 'off'}
                    disabled={mode === 'split' && isNarrow}
                    onClick={() => changeView(mode)}
                    title={
                      mode === 'split' && isNarrow
                        ? 'Widen pane to use Split view'
                        : undefined
                    }
                    type="button"
                  >
                    {mode === 'unified' ? 'Unified' : 'Split'}
                  </button>
                ))}
              </div>
            )}
            {comparison &&
              comparison.changes.length > 0 &&
              foldRuns.length > 0 && (
                <Button
                  aria-pressed={collapsed}
                  className={cn(
                    'h-6 px-2 text-xs',
                    collapsed && 'border border-transparent'
                  )}
                  data-slot="document-diff-collapse-toggle"
                  data-state={collapsed ? 'on' : 'off'}
                  onClick={() => changeCollapsed(!collapsed)}
                  size="xs"
                  type="button"
                  variant={collapsed ? 'secondary' : 'outline'}
                >
                  Changes only
                </Button>
              )}
            {hunks && !(hideSingleHunkNav && hunks.count === 1) && (
              <div className="inline-flex h-6 items-center rounded-md border bg-background">
                <Button
                  aria-label="Previous inline change"
                  className="size-6 rounded-none rounded-s-md border-0 p-0"
                  onClick={() => navigateHunk(-1)}
                  size="icon-xs"
                  title="Previous change (Shift+F7)"
                  type="button"
                  variant="ghost"
                >
                  <ChevronLeftIcon className="size-3.5" />
                </Button>
                <span className="inline-flex min-w-10 items-center justify-center gap-1 border-x px-1.5 text-center text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                  <span>
                    {hunks.active + 1} / {hunks.count}
                  </span>
                  <span>{hunks.count === 1 ? 'change' : 'changes'}</span>
                </span>
                <Button
                  aria-label="Next inline change"
                  className="size-6 rounded-none rounded-e-md border-0 p-0"
                  onClick={() => navigateHunk(1)}
                  size="icon-xs"
                  title="Next change (F7)"
                  type="button"
                  variant="ghost"
                >
                  <ChevronRightIcon className="size-3.5" />
                </Button>
              </div>
            )}
          </div>
        )}
        {headerActions ? <div className="ms-auto">{headerActions}</div> : null}
      </div>

      <div
        className={cn(
          'min-h-0 flex-1 overflow-y-auto',
          isFrameless ? 'overflow-x-hidden' : 'space-y-2'
        )}
        data-slot="document-diff-body"
        ref={bodyElRef}
      >
        {result?.error ? (
          <div className={isFrameless ? 'p-3' : undefined}>
            <Alert
              className="border-destructive/30"
              data-slot="document-diff-error"
              variant="destructive"
            >
              <TriangleAlertIcon />
              <AlertTitle>Couldn&apos;t compare document versions</AlertTitle>
              <AlertDescription className="gap-3">
                <p
                  className="line-clamp-2 text-muted-foreground"
                  title={result.error}
                >
                  This version couldn&apos;t be compared right now. Retry or
                  return to Edit.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    className="text-foreground"
                    data-slot="document-diff-retry"
                    onClick={handleRetry}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <RotateCcwIcon className="size-3.5" />
                    Retry
                  </Button>
                  {onBackToEdit ? (
                    <Button
                      className="text-foreground"
                      data-slot="document-diff-back"
                      onClick={onBackToEdit}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Back to Edit
                    </Button>
                  ) : null}
                </div>
              </AlertDescription>
            </Alert>
          </div>
        ) : comparison && committedEditor && isSplit ? (
          <div className={isFrameless ? 'p-3' : undefined}>
            <SplitDiffView
              activeOutlineRects={activeOutlineRects}
              afterLabel={afterLabel}
              beforeLabel={beforeLabel}
              comparison={comparison}
              contentClassName={contentClassName}
              contextBlocks={context}
              editor={committedEditor}
              expanded={expanded}
              onContainerRef={hunkContainerRef}
              onExpand={expandFold}
              onFoldRuns={reportFoldRuns}
              onLayout={notifyOutlineLayout}
            />
          </div>
        ) : comparison && committedEditor ? (
          <div
            key="unified"
            ref={setUnifiedContainer}
            className={cn('relative', activeHunkClassName, foldClassName)}
            data-inline-diff={comparison.id}
          >
            <EditorRoot
              key={editorKeyOf(committedEditor)}
              editor={authoredEditor(committedEditor)}
              readOnly
            >
              <PlateView
                aria-label="Document diff"
                className={cn(
                  isFrameless
                    ? diffEditorFramelessClassName
                    : diffContentClassName,
                  inlineDiffClassName,
                  contentClassName,
                  unifiedContentClassName
                )}
                data-editor-root=""
                tabIndex={-1}
              />
            </EditorRoot>
            <ActiveHunkOutlines
              rects={activeOutlineRects[0] ?? emptyOutlineRects}
            />
            <FoldButtons
              onExpand={expandFold}
              rects={unifiedFoldRects}
              side={0}
            />
          </div>
        ) : comparison ? (
          <div className={isFrameless ? 'p-3' : undefined}>
            <Diff
              comparison={comparison}
              onSelectionChange={handleSelectionChange}
            />
          </div>
        ) : (
          <p
            className={cn(
              'min-h-28 text-sm text-muted-foreground',
              isFrameless
                ? cn('p-3', unifiedContentClassName)
                : 'rounded-md border p-3'
            )}
          >
            Comparing documents…
          </p>
        )}

        {showInspector && comparison && committedEditor && (
          <div className={isFrameless ? 'p-3 pt-0' : undefined}>
            <details className="rounded-md border">
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground select-none hover:text-foreground">
                Inspect structured diff ({changeCount}{' '}
                {changeCount === 1 ? 'group' : 'groups'})
              </summary>
              <div className="border-t p-3">
                <Diff
                  activeChangeId={activeChangeId}
                  comparison={comparison}
                  onSelectChange={selectChange}
                  onSelectionChange={handleSelectionChange}
                />
              </div>
            </details>
          </div>
        )}
      </div>
    </div>
  );
}
