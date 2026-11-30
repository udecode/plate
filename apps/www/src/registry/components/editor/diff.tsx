'use client';

import { cn } from 'cn';
import {
  createEditorView,
  type EditorDocumentValue,
  type InitialValue,
  NodeApi,
  type PluginReference,
} from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import {
  type ComparedChange,
  type Comparison,
  type ComparisonEffect,
  compare,
} from 'platejs/diff';
import {
  type CreateEditorOptions,
  createEditor,
  type Editor,
  EditorContent,
  EditorRoot,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';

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

export const inlineDiffClassName = [
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-editor-insert/22',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-foreground',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-editor-delete/22',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-foreground',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through',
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
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:text-primary!',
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
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:bg-editor-insert/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:outline-editor-insert/50',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:bg-editor-delete/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:opacity-70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:outline-editor-delete/50',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-dotted',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-dashed',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-dashed',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-editor-delete/70',
  urlChangeClassName,
].join(' ');

// Both split panes render the same document, so each hides what its side
// lacks. A whole block that exists on one side only stays in the other pane as
// a hatched spacer, which keeps top-level blocks paired row by row.
const splitBeforeClassName = [
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:hidden',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:hidden',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-editor-delete/22',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-foreground',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:underline',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:decoration-editor-delete',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:underline-offset-4',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:px-0.5',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:underline',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:decoration-editor-delete',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:underline-offset-4',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:bg-editor-delete/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]]:outline-editor-delete/50',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-dotted',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-editor-delete/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-dashed',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=unwrap]]:outline-editor-delete/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:pointer-events-none',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:bg-[repeating-linear-gradient(135deg,var(--border)_0_1px,transparent_1px_8px)]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:select-none',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])>*]:invisible',
].join(' ');

const splitAfterClassName = [
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]:not([data-editor-authored-kind~=insert])]:hidden',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]:not([data-editor-authored-kind~=insert])]:hidden',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-editor-insert/22',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-foreground',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:underline',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:decoration-editor-insert',
  '[&_[data-editor-node=text][data-editor-authored-kind~=format]]:underline-offset-4',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:px-0.5',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:text-primary!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:bg-editor-insert/12!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:underline',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:decoration-editor-insert',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:underline-offset-4',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:bg-editor-insert/10',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=insert]]:outline-editor-insert/50',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-dotted',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=format]]:outline-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-1',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-dashed',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=wrap]]:outline-editor-insert/70',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]:not([data-editor-authored-kind~=insert])]:pointer-events-none',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]:not([data-editor-authored-kind~=insert])]:rounded-xs',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]:not([data-editor-authored-kind~=insert])]:bg-[repeating-linear-gradient(135deg,var(--border)_0_1px,transparent_1px_8px)]',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]:not([data-editor-authored-kind~=insert])]:select-none',
  '[&_[data-editor-node=element]:not([data-editor-inline])[data-editor-authored-kind~=delete]:not([data-editor-authored-kind~=insert])>*]:invisible',
  urlChangeClassName,
].join(' ');

const activeHunkClassName =
  '[&_[data-diff-active-hunk=true]]:ring-2 [&_[data-diff-active-hunk=true]]:ring-primary [&_[data-diff-active-hunk=true]]:ring-offset-1';

const effectLabels: Record<ComparisonEffect['kind'], string> = {
  delete: 'Deletion',
  insert: 'Insertion',
  join: 'Join',
  'node-type': 'Type change',
  placement: 'Move',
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
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const scrollToElement = (element: Element | null | undefined) => {
  element?.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block: 'nearest',
  });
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
      <div className={cn('whitespace-pre-wrap', style.text)}>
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
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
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
  if (effect.kind === 'placement') {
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
  className,
  comparison,
  onSelectionChange,
}: {
  className?: string;
  comparison: Comparison;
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
  const activeChangeId = visibleChanges.some(
    ({ id }) => id === selectedChangeId
  )
    ? selectedChangeId
    : (visibleChanges[0]?.id ?? null);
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

    setSelectedChangeId(next.id);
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
          <NativeSelect
            aria-label="Filter comparison effects"
            onChange={(event) => {
              const next = event.target.value;

              setFilterDraft({
                comparisonId: comparison.id,
                kind:
                  next === 'all'
                    ? 'all'
                    : (effectKinds.find((kind) => kind === next) ?? 'all'),
              });
            }}
            size="sm"
            value={activeFilter}
          >
            <NativeSelectOption value="all">All effects</NativeSelectOption>
            {effectKinds.map((kind) => (
              <NativeSelectOption key={kind} value={kind}>
                {effectLabels[kind]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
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
                    onClick={() => setSelectedChangeId(change.id)}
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

  for (const element of marked) {
    let ancestor = element.parentElement;

    while (ancestor && ancestor !== container) {
      if (markedSet.has(ancestor)) {
        hasMarkedDescendant.add(ancestor);
      }
      ancestor = ancestor.parentElement;
    }
  }

  const leafMarked = new Set(
    marked.filter((element) => {
      const isBlock =
        element.getAttribute('data-editor-node') === 'element' &&
        !element.hasAttribute('data-editor-inline');

      return !isBlock || !hasMarkedDescendant.has(element);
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
    let sibling = current?.at(-1)?.nextSibling ?? null;

    while (sibling && sibling !== element && isInlineZeroWidth(sibling)) {
      sibling = sibling.nextSibling;
    }

    if (current && sibling === element) {
      current.push(element);
    } else {
      hunks.push([element]);
    }
  }

  return hunks;
};

type DiffPane = 'after' | 'before';

// What each split pane leaves out: the original has no insertions and the
// modified document has no deletions.
const absentFromPane: Record<DiffPane, string> = {
  after:
    '[data-editor-authored-kind~=delete]:not([data-editor-authored-kind~=insert])',
  before:
    '[data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])',
};

const diffPanes = ['before', 'after'] as const;

const topLevelBlocksOf = (container: HTMLElement, pane: DiffPane) =>
  Array.from(
    container.querySelectorAll<HTMLElement>(
      `[data-diff-pane="${pane}"] [data-editor-root] > [data-editor-node=element]`
    )
  );

// Both panes render the same document, so their hunks pair one to one. Each
// hunk holds one element list per pane, keeping only what that pane shows.
const collectSplitHunks = (
  container: HTMLElement,
  changeIds: ReadonlySet<string>
) => {
  const [before, after] = diffPanes.map((pane) => {
    const paneElement = container.querySelector<HTMLElement>(
      `[data-diff-pane="${pane}"]`
    );

    return paneElement
      ? collectInlineHunks(paneElement, changeIds).map((group) =>
          group.filter((element) => !element.closest(absentFromPane[pane]))
        )
      : [];
  });

  return before
    .map((group, index) => [group, after[index] ?? []])
    .filter((hunk) => hunk.some((group) => group.length > 0));
};

// Marks one-sided top-level blocks as spacers and gives each block pair the
// taller block's height. Writes, then reads, then writes, so layout runs once.
const alignSplitBlocks = (container: HTMLElement) => {
  const [before, after] = diffPanes.map((pane) => {
    const blocks = topLevelBlocksOf(container, pane);

    for (const block of blocks) {
      block.style.minHeight = '';
      if (block.matches(absentFromPane[pane])) {
        block.setAttribute('data-diff-spacer', 'true');
      } else {
        block.removeAttribute('data-diff-spacer');
      }
    }

    return blocks;
  });
  const rows = before.flatMap((block, index) =>
    after[index] ? [[block, after[index]]] : []
  );
  const heights = rows.map((row) =>
    row.map((block) => block.getBoundingClientRect().height)
  );

  rows.forEach((row, index) => {
    const tallest = Math.max(...heights[index]);

    row.forEach((block, side) => {
      if (heights[index][side] < tallest) {
        block.style.minHeight = `${tallest}px`;
      }
    });
  });
};

const resetSplitBlocks = (container: HTMLElement) => {
  for (const pane of diffPanes) {
    for (const block of topLevelBlocksOf(container, pane)) {
      block.style.minHeight = '';
      block.removeAttribute('data-diff-spacer');
    }
  }
};

const touchesNamedRoot = ({ change, changes }: Comparison) =>
  change.createRoots.size > 0 ||
  change.deleteRoots.size > 0 ||
  changes.some(({ after, before }) =>
    [...before, ...after].some(({ root }) => root !== null)
  );

const unwrapDocumentValue = (value: InitialValue) => {
  if (
    !Array.isArray(value) &&
    typeof value === 'object' &&
    value !== null &&
    'document' in value &&
    !('children' in value)
  ) {
    return value.document;
  }

  return value;
};

const toDocumentValue = (value: InitialValue): EditorDocumentValue => {
  const unwrapped = unwrapDocumentValue(value);

  return Array.isArray(unwrapped) ? { children: unwrapped } : unwrapped;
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
    defaultView?: 'split' | 'unified';
    onSelectionChange?: (
      changeIds: readonly string[],
      comparison: Comparison
    ) => void;
    onViewChange?: (view: 'split' | 'unified') => void;
    /** Isolated schema and render plugins (omit live sync or suggestion-toast kits). */
    plugins?: readonly PluginReference[];
    schema?: CreateEditorOptions['schema'];
    showInspector?: boolean;
    userId?: string;
    /** Controlled view mode; pair it with `onViewChange`. */
    view?: 'split' | 'unified';
  }>;

/**
 * Compares two documents (or renders a pre-computed `Comparison`) inline as
 * read-only suggestion marks, falling back to the structured `<Diff>` when the
 * comparison cannot be shown inline. `PersistedDocument` inputs are unwrapped
 * and validated structurally against the preview schema so snapshots saved
 * without `AuthoredPlugin` compare cleanly, and pending authored suggestions on
 * `before` and `after` are projected to their accepted state before diffing.
 * The split view shows the original and modified documents side by side as
 * two read-only views of the same preview editor.
 */
export function DocumentDiff({
  after,
  afterLabel = 'Modified',
  before,
  beforeLabel = 'Original',
  className,
  comparison: providedComparison,
  defaultView = 'unified',
  identity,
  onSelectionChange,
  onViewChange,
  plugins = emptyPlugins,
  schema,
  showInspector = false,
  userId = 'diff',
  view: controlledView,
}: DocumentDiffProps) {
  const [uncontrolledView, setUncontrolledView] = React.useState(defaultView);
  const diffView = controlledView ?? uncontrolledView;

  const changeView = (next: 'split' | 'unified') => {
    if (next === diffView) return;
    if (controlledView === undefined) setUncontrolledView(next);
    onViewChange?.(next);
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
    schema: CreateEditorOptions['schema'];
    userId: string;
  }> | null>(null);

  React.useEffect(() => {
    const prev = completedInputsRef.current;

    if (
      prev &&
      prev.after === after &&
      prev.before === before &&
      prev.comparison === providedComparison &&
      prev.identity === identity &&
      prev.resolvedPlugins === resolvedPlugins &&
      prev.schema === schema &&
      prev.userId === userId
    ) {
      return undefined;
    }

    const controller = new AbortController();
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
          plugins: resolvedPlugins,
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
              plugins: resolvedPlugins,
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

  const isSplit = diffView === 'split';
  const splitViews = React.useMemo(
    () =>
      committedEditor && isSplit
        ? {
            after: createEditorView(committedEditor, { readOnly: true }),
            before: createEditorView(committedEditor, { readOnly: true }),
          }
        : null,
    [committedEditor, isSplit]
  );

  // Each hunk holds one element list per pane, so a split hunk highlights and
  // scrolls on both sides at once.
  const hunksRef = React.useRef<HTMLElement[][][]>([]);
  const splitContainerRef = React.useRef<HTMLDivElement | null>(null);
  const [hunks, setHunks] = React.useState<Readonly<{
    active: number;
    count: number;
    importedIds: ReadonlySet<string>;
  }> | null>(null);

  const importedIds = result?.importedIds;
  // Collects hunks once the unified or split content is in the DOM, keeping
  // the active hunk when only the view mode changed.
  const hunkContainerRef = React.useCallback(
    (container: HTMLDivElement | null) => {
      const split = container?.hasAttribute('data-split-diff')
        ? container
        : null;

      splitContainerRef.current = split;
      hunksRef.current =
        container && importedIds
          ? split
            ? collectSplitHunks(split, importedIds)
            : collectInlineHunks(container, importedIds).map((group) => [group])
          : [];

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
                importedIds,
              }
            : null
        );
      } else if (container) {
        setHunks(null);
      }
    },
    [importedIds]
  );

  React.useLayoutEffect(() => {
    const container = splitContainerRef.current;

    if (!splitViews || !container) return undefined;

    const align = () => alignSplitBlocks(container);

    align();

    if (typeof ResizeObserver === 'undefined') {
      return () => resetSplitBlocks(container);
    }

    // Realigning in the next frame keeps the height change it causes out of
    // the current observation, which would otherwise report a resize loop.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(align);
    });

    for (const root of container.querySelectorAll('[data-editor-root]')) {
      observer.observe(root);
    }

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resetSplitBlocks(container);
    };
  }, [splitViews]);

  React.useEffect(() => {
    hunksRef.current.forEach((hunk, index) => {
      for (const element of hunk.flat()) {
        if (index === hunks?.active) {
          element.setAttribute('data-diff-active-hunk', 'true');
        } else {
          element.removeAttribute('data-diff-active-hunk');
        }
      }
    });
  }, [hunks]);

  const navigateHunk = (direction: -1 | 1) => {
    if (!hunks) return;
    const active = (hunks.active + direction + hunks.count) % hunks.count;

    setHunks({ ...hunks, active });
    for (const group of hunksRef.current[active] ?? []) {
      scrollToElement(group[0]);
    }
  };

  const comparison = result?.comparison ?? null;
  const changeCount = comparison?.changes.length ?? 0;
  const visibleChangeCount =
    committedEditor && hunks ? hunks.count : changeCount;
  const handleSelectionChange =
    onSelectionChange && comparison
      ? (changeIds: readonly string[]) =>
          onSelectionChange(changeIds, comparison)
      : undefined;

  return (
    <div
      className={cn('min-w-0 space-y-2', className)}
      data-slot="document-diff"
    >
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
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
              className="flex items-center gap-0.5 rounded-md border p-0.5"
              data-slot="document-diff-view-toggle"
              role="group"
            >
              {(['unified', 'split'] as const).map((mode) => (
                <Button
                  key={mode}
                  aria-pressed={diffView === mode}
                  data-state={diffView === mode ? 'on' : 'off'}
                  onClick={() => changeView(mode)}
                  size="xs"
                  type="button"
                  variant={diffView === mode ? 'secondary' : 'ghost'}
                >
                  {mode === 'unified' ? 'Unified' : 'Split'}
                </Button>
              ))}
            </div>
            {hunks && (
              <div className="flex items-center gap-1">
                <Button
                  aria-label="Previous inline change"
                  onClick={() => navigateHunk(-1)}
                  size="sm"
                  variant="outline"
                >
                  Previous
                </Button>
                <span className="min-w-12 text-center text-xs text-muted-foreground tabular-nums">
                  {hunks.active + 1} / {hunks.count}
                </span>
                <Button
                  aria-label="Next inline change"
                  onClick={() => navigateHunk(1)}
                  size="sm"
                  variant="outline"
                >
                  Next
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {result?.error ? (
        <p className="min-h-28 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-foreground">
          {result.error}
        </p>
      ) : comparison && splitViews ? (
        <div
          key="split"
          ref={hunkContainerRef}
          className={cn('grid grid-cols-2 gap-3', activeHunkClassName)}
          data-slot="document-diff-split"
          data-split-diff={comparison.id}
        >
          {diffPanes.map((pane) => {
            const label = pane === 'before' ? beforeLabel : afterLabel;

            return (
              <section
                key={pane}
                aria-label={label}
                className="min-w-0 space-y-1.5"
                data-diff-pane={pane}
              >
                <div
                  className={cn('text-xs font-medium', textSides[pane].title)}
                >
                  {label}
                </div>
                <EditorRoot editor={splitViews[pane]} readOnly>
                  <EditorContent
                    aria-label={`${label} document`}
                    className={cn(
                      'min-h-28 rounded-md border p-3 text-sm outline-none',
                      pane === 'before'
                        ? splitBeforeClassName
                        : splitAfterClassName
                    )}
                  />
                </EditorRoot>
              </section>
            );
          })}
        </div>
      ) : comparison && committedEditor ? (
        <div
          key="unified"
          ref={hunkContainerRef}
          className={activeHunkClassName}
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
                'min-h-28 rounded-md border p-3 text-sm outline-none',
                inlineDiffClassName
              )}
            />
          </EditorRoot>
        </div>
      ) : comparison ? (
        <Diff
          comparison={comparison}
          onSelectionChange={handleSelectionChange}
        />
      ) : (
        <p className="min-h-28 rounded-md border p-3 text-sm text-muted-foreground">
          Comparing documents…
        </p>
      )}

      {showInspector && comparison && committedEditor && (
        <details className="rounded-md border">
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground select-none hover:text-foreground">
            Inspect structured diff ({changeCount}{' '}
            {changeCount === 1 ? 'group' : 'groups'})
          </summary>
          <div className="border-t p-3">
            <Diff
              comparison={comparison}
              onSelectionChange={handleSelectionChange}
            />
          </div>
        </details>
      )}
    </div>
  );
}
