'use client';

import { cn } from 'cn';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  createEditorView,
  type Decoration,
  definePlugin,
  type EditorDocumentValue,
  type InitialValue,
  NodeApi,
  type PluginReference,
  type Value,
} from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import {
  type ComparedChange,
  type Comparison,
  type ComparisonEffect,
  compare,
} from 'platejs/diff';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import {
  type CreateEditorOptions,
  createEditor,
  type Editor,
  EditorContent,
  EditorRoot,
  useEditorSelector,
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
  '[&_[data-slot=live-block][data-diff-tone=delete]]:border-editor-delete/45',
  '[&_[data-slot=live-block][data-diff-tone=delete]]:bg-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_3%,var(--card))]',
  '[&_[data-slot=live-block][data-diff-tone=delete]_[data-slot=live-block-diff-bar]]:bg-editor-delete',
  '[&_[data-slot=live-block][data-diff-tone=delete]_[data-slot=live-block-diff-dot]]:bg-editor-delete',
  '[&_[data-slot=live-block][data-diff-tone=delete]_[data-slot=live-block-diff-header]]:border-editor-delete/25',
  '[&_[data-slot=live-block][data-diff-tone=delete]_[data-slot=live-block-diff-header]]:bg-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_8%,transparent)]',
  '[&_[data-slot=live-block][data-diff-tone=insert]]:border-editor-insert/45',
  '[&_[data-slot=live-block][data-diff-tone=insert]]:bg-[color-mix(in_oklab,var(--editor-insert)_3%,var(--card))]',
  '[&_[data-slot=live-block][data-diff-tone=insert]_[data-slot=live-block-diff-bar]]:bg-editor-insert',
  '[&_[data-slot=live-block][data-diff-tone=insert]_[data-slot=live-block-diff-dot]]:bg-editor-insert',
  '[&_[data-slot=live-block][data-diff-tone=insert]_[data-slot=live-block-diff-header]]:border-editor-insert/25',
  '[&_[data-slot=live-block][data-diff-tone=insert]_[data-slot=live-block-diff-header]]:bg-[color-mix(in_oklab,var(--editor-insert)_8%,transparent)]',
].join(' ');

export const inlineDiffClassName = [
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-editor-insert/22',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-foreground',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-editor-delete/22',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-foreground',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]+[data-editor-node=text][data-editor-authored-kind~=insert]]:ml-1',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]+[data-editor-node=text][data-editor-authored-kind~=delete]]:ml-1',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:underline',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:decoration-editor-insert',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:underline-offset-4',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:line-through',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:px-0.5',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:decoration-editor-insert',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:px-0.5',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:decoration-editor-delete',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:decoration-dashed',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:bg-editor-insert/12!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:underline',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:decoration-editor-insert',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:underline-offset-4',
  // Outlines instead of rings or borders: no layout shift, and they leave the
  // active hunk's ring (box-shadow) intact on empty and void blocks.
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-editor-authored-kind~=insert]]:px-1.5',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-editor-authored-kind~=insert]]:bg-editor-insert/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:outline-editor-insert/50',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-transparent',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-editor-authored-kind~=delete]]:px-1.5',
  '[&_[data-editor-node=element]:not([data-editor-inline]):not([data-editor-void=true])[data-editor-authored-kind~=delete]]:bg-editor-delete/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:opacity-70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:outline-editor-delete/50',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-transparent',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-dotted',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-dashed',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:rounded-[var(--editor-block-radius,var(--radius-xs))]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-dashed',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-editor-delete/70',
  '[&_[data-editor-node=element][data-editor-void=true][data-editor-authored-kind]]:outline-offset-2',
  // Void blocks keep a semantic left bar, subtle fill, and summary pill even
  // under the active-hunk ring; LiveBlockElement renders its own card chrome.
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true][data-editor-authored-kind~=format]]:outline-amber-500/60',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=insert]]:border-l-[3px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=insert]]:border-l-editor-insert',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=insert]]:bg-editor-insert/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=delete]]:border-l-[3px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=delete]]:border-l-editor-delete',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=delete]]:bg-editor-delete/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=format]]:border-l-[3px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=format]]:border-l-amber-500',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-editor-authored-kind~=format]]:bg-amber-500/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:mb-1.5',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:inline-flex',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:max-w-full',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:items-center',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:rounded-full',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:border',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:px-2',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:py-0.5',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:text-[11px]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:leading-4',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:font-medium',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:content-[attr(data-diff-change-badge)]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=insert]]:before:border-emerald-600/35',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=insert]]:before:bg-emerald-50/90',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=insert]]:before:text-emerald-900',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=insert]]:before:bg-emerald-950/70',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=insert]]:before:text-emerald-200',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=delete]]:before:border-rose-600/35',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=delete]]:before:bg-rose-50/90',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=delete]]:before:text-rose-900',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=delete]]:before:bg-rose-950/70',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=delete]]:before:text-rose-200',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=edit]]:before:border-amber-600/35',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=edit]]:before:bg-amber-50/90',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=edit]]:before:text-amber-900',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=edit]]:before:bg-amber-950/70',
  'dark:[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-void=true]:not(:has([data-slot=live-block]))[data-diff-change-kind=edit]]:before:text-amber-200',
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
  '[&_[data-diff-block-kind]:not([data-editor-void=true])]:px-1.5',
  '[&_[data-diff-block-kind]]:outline-1',
  '[&_[data-diff-block-kind][data-editor-void=true]]:outline-offset-2',
  '[&_[data-diff-block-kind=format]]:outline-dotted',
  '[&_[data-diff-block-kind=structure]]:outline-dashed',
  '[&_[data-diff-side=before][data-diff-block-kind]]:outline-editor-delete/50',
  '[&_[data-diff-side=before][data-diff-block-kind=delete]:not([data-editor-void=true])]:bg-editor-delete/10',
  '[&_[data-diff-side=after][data-diff-block-kind]]:outline-editor-insert/50',
  '[&_[data-diff-side=after][data-diff-block-kind=insert]:not([data-editor-void=true])]:bg-editor-insert/10',
].join(' ');

const splitDiffVoidClassName = [
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:border-l-[3px]',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:border-l-editor-delete',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:bg-editor-delete/10',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:border-l-[3px]',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:border-l-editor-insert',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:bg-editor-insert/10',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:mb-1.5',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:inline-flex',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:max-w-full',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:items-center',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:rounded-full',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:border',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:px-2',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:py-0.5',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:text-[11px]',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:leading-4',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:font-medium',
  '[&_[data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))[data-diff-change-badge]]:before:content-[attr(data-diff-change-badge)]',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:border-rose-600/35',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:bg-rose-50/90',
  '[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:text-rose-900',
  'dark:[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:bg-rose-950/70',
  'dark:[&_[data-diff-side=before][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:text-rose-200',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:border-emerald-600/35',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:bg-emerald-50/90',
  '[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:text-emerald-900',
  'dark:[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:bg-emerald-950/70',
  'dark:[&_[data-diff-side=after][data-diff-block-kind][data-editor-void=true]:not([data-editor-inline]):not(:has([data-slot=live-block]))]:before:text-emerald-200',
  liveBlockDiffClassName,
].join(' ');

const activeHunkClassName = [
  '[&_[data-diff-active-hunk=true]:not([data-diff-active-overlay=true]):not([data-editor-void=true])]:rounded-[var(--editor-block-radius,var(--radius-sm))]',
  '[&_[data-diff-active-hunk=true]:not([data-diff-active-overlay=true]):not([data-editor-void=true])]:ring-1',
  '[&_[data-diff-active-hunk=true]:not([data-diff-active-overlay=true]):not([data-editor-void=true])]:ring-ring/40',
  '[&_[data-editor-node=element][data-editor-void=true][data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:ring-2',
  '[&_[data-editor-node=element][data-editor-void=true][data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:ring-ring/45',
  '[&_[data-editor-node=element][data-editor-void=true][data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:ring-offset-2',
  '[&_[data-editor-node=element][data-editor-void=true][data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:ring-offset-background',
  '[&_[data-editor-node=element][data-editor-void=true][data-diff-active-hunk=true]:not([data-diff-active-overlay=true])]:outline-transparent',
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
  property: 'Properties',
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
  const nextTop = Math.min(maxScroll, Math.max(0, relativeTop - offset));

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
      if (scrolledContainers.has(scrollParent)) continue;
      scrolledContainers.add(scrollParent);
      if (onlyIfHidden && isVisibleWithin(target, scrollParent)) continue;
      scrollElementInContainer(target, scrollParent, behavior);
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
function PropertyChanges({
  after,
  afterElementCount,
  before,
  beforeElementCount,
}: {
  after: ReadonlyArray<Readonly<Record<string, unknown>>>;
  afterElementCount: number;
  before: ReadonlyArray<Readonly<Record<string, unknown>>>;
  beforeElementCount: number;
}) {
  const sections: Array<{
    afterRecord: Readonly<Record<string, unknown>>;
    beforeRecord: Readonly<Record<string, unknown>>;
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
      {sections.map(({ afterRecord, beforeRecord, keys, label }) => (
        <div key={label} className="space-y-1">
          {sections.length > 1 && (
            <p className="text-xs font-medium text-muted-foreground">{label}</p>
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
        </div>
      ))}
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
  const node = block && NodeApi.getIf(block, rest);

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
        before={effect.beforeProperties}
        beforeElementCount={effect.before.length}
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
  onSelectChange?: (changeId: string) => void;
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
  const selectChange = (changeId: string) => {
    setSelectedChangeId(changeId);
    onSelectChange?.(changeId);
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

    selectChange(next.id);
    requestAnimationFrame(() => {
      scrollToElement(
        Array.from(
          sectionRef.current?.querySelectorAll('[data-comparison-change]') ?? []
        ).find(
          (element) =>
            element.getAttribute('data-comparison-change') === next.id
        )
      );
    });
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
          {visibleChanges.length} of {comparison.changes.length} groups ·{' '}
          {visibleEffects} of {totalEffects} effects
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
                  ? 'All effects'
                  : effectLabels[activeFilter]}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="all">All effects</SelectItem>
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
                Select filtered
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

// Change IDs are joined with spaces in `data-editor-authored-change`, and a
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
const collectInlineHunks = (
  container: HTMLElement,
  changeIds: ReadonlySet<string>
) => {
  const marked = Array.from(
    container.querySelectorAll<HTMLElement>('[data-editor-authored-kind]')
  ).filter((element) =>
    hasChangeId(element.getAttribute('data-editor-authored-change'), changeIds)
  );
  const markedSet = new Set(marked);
  const hasMarkedDescendant = new Set<HTMLElement>();
  const hasMarkedBlockDescendant = new Set<HTMLElement>();
  const isBlockElement = (element: HTMLElement) =>
    element.getAttribute('data-editor-node') === 'element' &&
    !element.hasAttribute('data-editor-inline');
  const isWholeBlockChange = (element: HTMLElement) => {
    const kinds = (element.getAttribute('data-editor-authored-kind') ?? '')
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
    let sibling = previous?.nextSibling ?? null;

    while (sibling && sibling !== element && isInlineZeroWidth(sibling)) {
      sibling = sibling.nextSibling;
    }

    if (
      current &&
      previous &&
      !isBlockElement(previous) &&
      !isBlockElement(element) &&
      sibling === element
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

type SplitPaint = Readonly<{
  blocks: ReadonlyMap<
    string,
    Readonly<{ effectId: string; hunkId: string; kind: DiffKind }>
  >;
  texts: ReadonlyMap<string, readonly Decoration[]>;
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
  const texts = new Map<string, Decoration[]>();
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
  selectedTier: 'tier',
  stateMode: 'mode',
  texExpression: 'formula',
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

// One instance per preview editor, told its comparison once it exists.
// Paints Split panes from `comparison` and attaches semantic void/block change
// kind and concise property summaries in both Unified and Split views.
const createSplitDiffHighlight = () => {
  let comparison: Comparison | null = null;
  let effectSummaries = new Map<string, string>();
  let nodeSummaries = new Map<string, string>();

  const paintOf = (
    preview: 'accepted' | 'proposed' | undefined,
    children: readonly PaintedNode[]
  ) => {
    const pane =
      preview === 'accepted'
        ? 'before'
        : preview === 'proposed'
          ? 'after'
          : null;

    return comparison && pane
      ? { paint: splitPaintOf(children, comparison, pane), pane }
      : null;
  };

  return {
    plugin: definePlugin('splitDiffHighlight', {
      decorate: {
        static: false,
        read: ({ editor, entry: [node, path] }) => {
          const authored = editor.plugin(AuthoredPlugin);

          return 'text' in node && authored.installed
            ? (paintOf(
                authored.read.view().preview,
                editor.read.children()
              )?.paint.texts.get(path.join(',')) ?? [])
            : [];
        },
      },
      inject: {
        isElement: true,
        nodeProps: {
          transformProps: ({ editor, element, path, props }) => {
            const authored = editor.plugin(AuthoredPlugin);
            if (!element || !authored.installed) return props;

            const baseDiffProps = {
              ...props,
              'data-diff-view': 'true',
            };
            const { preview } = authored.read.view();
            const painted = paintOf(preview, editor.read.children());

            if (painted) {
              const block = painted.paint.blocks.get(path?.join(',') ?? '');
              if (!block) return baseDiffProps;

              const changeKind: DiffChangeKind =
                block.kind === 'insert'
                  ? 'insert'
                  : block.kind === 'delete'
                    ? 'delete'
                    : 'edit';
              const summary =
                changeKind === 'edit'
                  ? (effectSummaries.get(block.effectId) ?? null)
                  : null;

              return {
                ...baseDiffProps,
                'data-diff-block-kind': block.kind,
                'data-diff-change-badge': formatChangeBadge(
                  changeKind,
                  summary
                ),
                'data-diff-change-kind': changeKind,
                ...(summary ? { 'data-diff-change-summary': summary } : {}),
                'data-diff-effect-id': block.effectId,
                'data-diff-hunk-id': block.hunkId,
                'data-diff-side': painted.pane,
              };
            }

            if (preview !== undefined) return baseDiffProps;

            const review = authored.read.reviewOf(element);
            if (review.marks.length === 0) return baseDiffProps;

            const changeKind: DiffChangeKind = review.marks.some(
              (mark) => mark.kind === 'insert'
            )
              ? 'insert'
              : review.marks.some((mark) => mark.kind === 'delete')
                ? 'delete'
                : 'edit';
            let summary: string | null = null;

            if (changeKind === 'edit') {
              const keys = new Set<string>(Object.keys(review.accepted));
              for (const mark of review.marks) {
                if (
                  mark.kind === 'format' &&
                  'key' in mark &&
                  typeof mark.key === 'string'
                ) {
                  keys.add(mark.key);
                }
              }

              if (keys.size > 0) {
                const beforeRecord: Record<string, unknown> = {};
                const afterRecord: Record<string, unknown> = {};
                const elementRecord = element as Record<string, unknown>;

                for (const key of keys) {
                  beforeRecord[key] = review.accepted[key];
                  afterRecord[key] = elementRecord[key];
                }
                summary = summarizeBlockPropertyDiff(beforeRecord, afterRecord);
              }

              if (!summary && typeof element.id === 'string') {
                summary = nodeSummaries.get(element.id) ?? null;
              }
            }

            return {
              ...baseDiffProps,
              'data-diff-change-badge': formatChangeBadge(changeKind, summary),
              'data-diff-change-kind': changeKind,
              ...(summary ? { 'data-diff-change-summary': summary } : {}),
            };
          },
        },
      },
    }),
    setComparison: (next: Comparison) => {
      comparison = next;
      effectSummaries = new Map();
      nodeSummaries = new Map();

      const afterTopLevel = splitPaintOf(
        next.after.document.children,
        next,
        'after'
      ).topLevel;
      const beforeTopLevel = splitPaintOf(
        next.before.document.children,
        next,
        'before'
      ).topLevel;

      for (const change of next.changes) {
        for (const effect of change.effects) {
          const summary = summarizeEffect(effect);
          if (!summary) continue;

          effectSummaries.set(effect.id, summary);

          for (const [pane, topLevel] of [
            ['after', afterTopLevel],
            ['before', beforeTopLevel],
          ] as const) {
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

const topLevelBlocksOf = (content: HTMLElement) =>
  Array.from(
    content.querySelectorAll<HTMLElement>(
      '[data-editor-root] > [data-editor-node=element]'
    )
  );

// Pushes each anchor row down to the lower of its two blocks, then measures
// where each spacer's gap ends up. Resets, reads, then writes, so layout runs
// once. A margin is raised past the collapsed gap above it, so it adds exactly.
const alignSplitBlocks = (
  contents: readonly HTMLElement[],
  layout: ReturnType<typeof pairSplitBlocks>
) => {
  const blocks = contents.map(topLevelBlocksOf);

  for (const block of blocks.flat()) block.style.marginTop = '';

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
  }
};

const isTouchedBlock = (block: HTMLElement, selector: string) =>
  block.matches(selector) || block.querySelector(selector) !== null;

const unifiedRowsOf = (contents: readonly HTMLElement[]): FoldRow[] =>
  contents.flatMap(topLevelBlocksOf).map((block) => ({
    blocks: [[block]],
    changed: isTouchedBlock(block, '[data-editor-authored-kind]'),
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

// Folded blocks stay in Plite's DOM and only gain an attribute: the first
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
    '[data-editor-authored-kind], [data-diff-hunk-id]'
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
          left = Math.max(minLeft, contentLeft - 12);
          right = Math.min(maxRight, contentRight + 6);
          top = Math.max(frameTop + 2, top - 3);
          bottom = Math.min(frameBottom - 2, bottom + 3);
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
    let sibling = el.nextSibling;

    while (sibling && sibling !== candidate && isInlineZeroWidth(sibling)) {
      sibling = sibling.nextSibling;
    }
    if (sibling === candidate) return true;

    let prev = candidate.nextSibling;

    while (prev && prev !== el && isInlineZeroWidth(prev)) {
      prev = prev.nextSibling;
    }
    return prev === el;
  });

const collectSplitHunks = (container: HTMLElement, comparison: Comparison) => {
  const painted = diffPanes.map((pane) =>
    Array.from(
      container.querySelectorAll<HTMLElement>(
        `[data-diff-pane="${pane}"] [data-diff-hunk-id]`
      )
    )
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

const unwrapDocumentValue = (value: InitialValue) => {
  if ('children' in value) {
    return value;
  }

  if ('document' in value) {
    return value.document;
  }

  return value;
};

const toDocumentValue = (value: InitialValue): EditorDocumentValue => {
  const unwrapped = unwrapDocumentValue(value);

  return 'children' in unwrapped ? unwrapped : { children: unwrapped };
};

const projectAcceptedDocument = (
  editor: Editor,
  value: InitialValue
): EditorDocumentValue => {
  const document = toDocumentValue(value);
  const projected = projectAuthoredDocument(document, {
    editor,
    projection: 'accepted',
  });

  if (projected.ok) {
    return projected.pending > 0 ? projected.document : document;
  }

  const fallback = projectAuthoredDocument(document, {
    projection: 'accepted',
  });

  return fallback.pending > 0 ? fallback.document : document;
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

const emptyPlugins: readonly PluginReference[] = [];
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
  // The accepted preview is the original document and the proposed preview
  // the modified one, each with its own marks, types, URLs and structure.
  const splitViews = React.useMemo(() => {
    // `plugins` is an erased list, but every preview editor installs
    // `AuthoredPlugin` (`resolvedPlugins` adds it), and only an applied or
    // unchanged import reaches here.
    const reviewed = editor as Editor<Value, readonly [typeof AuthoredPlugin]>;

    return {
      after: createEditorView(reviewed, {
        authored: { preview: 'proposed' },
        readOnly: true,
      }),
      before: createEditorView(reviewed, {
        authored: { preview: 'accepted' },
        readOnly: true,
      }),
    };
  }, [editor]);
  const beforeChildren = useEditorSelector(
    splitViews.before,
    (view) => view.read.children(),
    { dependsOn: ['document', 'authored'] }
  );
  const afterChildren = useEditorSelector(
    splitViews.after,
    (view) => view.read.children(),
    { dependsOn: ['document', 'authored'] }
  );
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
                <EditorContent
                  aria-label={`${label} document`}
                  className={cn(
                    'overflow-x-auto',
                    diffEditorBaseClassName,
                    splitDiffClassName,
                    contentClassName
                  )}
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
      after: InitialValue;
      before: InitialValue;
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
    plugins?: readonly PluginReference[];
    schema?: CreateEditorOptions['schema'];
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
  contextBlocks = 1,
  defaultCollapseUnchanged = false,
  defaultView = 'unified',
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

  const changeView = (next: 'split' | 'unified') => {
    if (next === diffView) return;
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

  const resolvedPlugins = React.useMemo(
    () =>
      stablePlugins.some(({ name }) => name === AuthoredPlugin.name)
        ? stablePlugins
        : [...stablePlugins, AuthoredPlugin],
    [stablePlugins]
  );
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
    after: InitialValue | undefined;
    before: InitialValue | undefined;
    comparison: Comparison | undefined;
    identity: 'authoritative' | 'reconcile' | undefined;
    resolvedPlugins: readonly PluginReference[];
    retryCount: number;
    schema: CreateEditorOptions['schema'];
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
    const previewPlugins = [...resolvedPlugins, highlight.plugin];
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
          ...(schema ? { schema } : {}),
          userId,
        });

        let authored = previewEditor.plugin(AuthoredPlugin);

        if (!providedComparison && authored.installed) {
          if (authored.read.changes({ limit: 1 }).items.length > 0) {
            authored.update.decide({ action: 'reject', all: true });
          }

          if (authored.read.changes({ limit: 1 }).items.length > 0) {
            const cleanBefore = projectAcceptedDocument(
              previewEditor,
              previewEditor.read.value()
            );

            destroyEditor(previewEditor);
            previewEditor = createEditor({
              initialValue: cleanBefore,
              plugins: previewPlugins,
              ...(schema ? { schema } : {}),
              userId,
            });
            authored = previewEditor.plugin(AuthoredPlugin);
          }
        }

        const comparison =
          providedComparison ??
          (await compare({
            after: authored.installed
              ? projectAcceptedDocument(previewEditor, after)
              : unwrapDocumentValue(after),
            before: previewEditor.read.value(),
            ...(identity ? { identity } : {}),
            schema: previewEditor.read.schema,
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
          authored.installed && !touchesNamedRoot(comparison)
            ? authored.api.proposeComparison({ comparison })
            : null;
        const inline =
          imported?.status === 'applied' || imported?.status === 'unchanged';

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
          importedIds: new Set(inline ? imported.ids : []),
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
  const isSplit = diffView === 'split';

  // Each hunk holds one element list per pane, so a split hunk highlights and
  // scrolls on both sides at once.
  const hunksRef = React.useRef<HTMLElement[][][]>([]);
  const [hunks, setHunks] = React.useState<Readonly<{
    active: number;
    count: number;
    /** Change id of each split hunk; inline hunks carry none. */
    ids: ReadonlyArray<string | null>;
    importedIds: ReadonlySet<string>;
    scrollSource: 'mount' | 'user';
  }> | null>(null);

  const importedIds = result?.importedIds;
  const [hunkRoot, setHunkRoot] = React.useState<HTMLDivElement | null>(null);
  const hunkContainerRef = setHunkRoot;

  const collectHunks = React.useCallback(
    (container: HTMLDivElement | null) => {
      if (!container || !importedIds || !comparison) return [];

      if (container.hasAttribute('data-split-diff')) {
        return collectSplitHunks(container, comparison);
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
        const editorChildren = previewEditor?.read.children() ?? [];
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

      const inlineGroups = collectInlineHunks(container, importedIds);
      const inlineIds = mapInlineHunkIds(
        container,
        inlineGroups,
        comparison,
        committedEditor
      );

      return inlineGroups.map((group, index) => ({
        id: inlineIds[index] ?? null,
        panes: [group],
      }));
    },
    [committedEditor, comparison, importedIds]
  );

  // Collects hunks after child island portals commit, keeping the active hunk
  // when only the view mode changed.
  React.useEffect(() => {
    const container = hunkRoot;
    const collected = collectHunks(container);

    hunksRef.current = collected.map(({ panes }) => panes);

    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      if (container && importedIds) {
        const count = hunksRef.current.length;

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
    });

    return () => {
      cancelled = true;
    };
  }, [collectHunks, hunkRoot, importedIds]);

  const [activeOutlineRects, setActiveOutlineRects] = React.useState<
    ReadonlyArray<readonly ActiveOutlineRect[]>
  >(emptyPaneOutlineRects);
  const measureActiveOutlinesRef = React.useRef<(() => void) | null>(null);
  const notifyOutlineLayout = React.useCallback(() => {
    measureActiveOutlinesRef.current?.();
  }, []);

  React.useEffect(() => {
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
    const shouldScroll = !containOnly || scrollOnMount;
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
  }, [collectHunks, hunkRoot, hunks, scrollOnMount]);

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

  const activateHunk = (active: number) => {
    if (!hunks) return;
    setHunks({ ...hunks, active, scrollSource: 'user' });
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

  const selectChange = (changeId: string) => {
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
    activateHunk(index);
  };

  const foldScope = `${comparison?.id ?? ''}:${diffView}:${collapsed}`;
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
    layoutKey: isSplit ? null : (hunkRoot ?? committedEditor ?? null),
    onFoldRuns: reportFoldRuns,
    onLayout: notifyOutlineLayout,
    rowsOf: unifiedRowsOf,
  });

  const containerRef = React.useRef<HTMLDivElement>(null);
  const keyStateRef = React.useRef({ hunks, navigateHunk });

  React.useEffect(() => {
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
      data-slot="document-diff"
      data-variant={variant}
      ref={containerRef}
      tabIndex={-1}
    >
      <div
        className={cn(
          'flex shrink-0 flex-wrap items-center justify-between gap-2',
          isFrameless ? 'min-h-9 border-b bg-muted/20 px-3 py-1.5' : 'min-h-8'
        )}
        data-slot="document-diff-header"
      >
        <span aria-live="polite" className="text-xs text-muted-foreground">
          {result?.error
            ? 'Comparison failed'
            : comparison
              ? visibleChangeCount === 0
                ? 'No changes'
                : `${visibleChangeCount} ${visibleChangeCount === 1 ? 'change' : 'changes'}`
              : 'Comparing…'}
        </span>
        {committedEditor && (
          <div className="flex flex-wrap items-center gap-2">
            <div
              aria-label="Diff view mode"
              className="inline-flex h-7 items-center gap-0.5 rounded-md bg-muted p-0.5"
              data-slot="document-diff-view-toggle"
              role="group"
            >
              {(['unified', 'split'] as const).map((mode) => (
                <button
                  key={mode}
                  aria-pressed={diffView === mode}
                  className="inline-flex h-6 shrink-0 items-center rounded-sm px-2 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                  data-state={diffView === mode ? 'on' : 'off'}
                  onClick={() => changeView(mode)}
                  type="button"
                >
                  {mode === 'unified' ? 'Unified' : 'Split'}
                </button>
              ))}
            </div>
            {comparison &&
              comparison.changes.length > 0 &&
              foldRuns.length > 0 && (
                <Button
                  aria-pressed={collapsed}
                  className="h-7 px-2 text-xs"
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
            {hunks && (
              <div className="inline-flex h-7 items-center rounded-md border bg-background">
                <Button
                  aria-label="Previous inline change"
                  className="size-7 rounded-none rounded-s-md border-0 p-0"
                  onClick={() => navigateHunk(-1)}
                  size="icon-xs"
                  title="Previous change (Shift+F7)"
                  type="button"
                  variant="ghost"
                >
                  <ChevronLeftIcon className="size-3.5" />
                </Button>
                <span className="min-w-10 border-x px-1.5 text-center text-xs text-muted-foreground tabular-nums">
                  {hunks.active + 1} / {hunks.count}
                </span>
                <Button
                  aria-label="Next inline change"
                  className="size-7 rounded-none rounded-e-md border-0 p-0"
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
              editor={committedEditor}
              readOnly
            >
              <EditorContent
                aria-label="Document diff"
                className={cn(
                  isFrameless
                    ? diffEditorFramelessClassName
                    : diffContentClassName,
                  inlineDiffClassName,
                  contentClassName,
                  unifiedContentClassName
                )}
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
