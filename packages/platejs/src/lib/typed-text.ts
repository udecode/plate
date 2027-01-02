import {
  type Editor,
  ends,
  hasEdits,
  isCollapsed,
  type Receipt,
  span,
  type Span,
  textOf,
} from '../core';
import {
  type HostElement,
  type MountedHost,
  mountedViewsOf,
} from '../core/mounted';
import { hostOf } from '../core/reader';
import { recall } from '../core/recall';

const TYPED_INPUT_TYPE = /^(?:insert(?:Composition|Replacement)?Text)?$/;

function extractTypedInsertion(
  receipt: Receipt
): Readonly<{ range: Span; text: string }> | null {
  const sel = receipt.after.selection;
  const sb = receipt.before.selection;
  if (
    receipt.change.origin !== 'user' ||
    sel?.kind !== 'text' ||
    !isCollapsed(sel.range) ||
    (sb?.kind === 'text' && !isCollapsed(sb.range))
  ) {
    return null;
  }
  const caret = sel.range.focus;
  const { root } = caret;
  const replaces = receipt.change.steps.filter((s) => s.kind === 'replace');
  const read = (from: number) =>
    caret.pos > from ? textOf(receipt.after, span(from, caret.pos, root)) : '';
  if (replaces.length === 1) {
    const { from, root: stepRoot } = ends(replaces[0].range);
    const text =
      stepRoot === root && replaces[0].insert.value.children.length > 0
        ? read(from)
        : '';
    if (text) return { range: span(from, caret.pos, root), text };
  }
  if (sb?.kind === 'text') {
    const { from, to, root: beforeRoot } = ends(sb.range);
    const text = beforeRoot === root ? read(from) : '';
    const delta = receipt.after.doc.size(root) - receipt.before.doc.size(root);
    if (text && delta === text.length - (to - from)) {
      return { range: span(from, caret.pos, root), text };
    }
  }
  return null;
}

type StructuralEl = Readonly<{
  closest?: (selector: string) => unknown;
  contains?: (other: unknown) => boolean;
  parentElement?: StructuralEl | null;
}>;
type StructuralEvent = Readonly<{
  composedPath?: () => readonly unknown[];
  inputType?: unknown;
  target: unknown;
}>;

function eventHost(editor: Editor, event: StructuralEvent): HostElement | null {
  const path = event.composedPath?.() ?? [];
  const { target } = event;
  const el =
    target && typeof target === 'object' ? (target as StructuralEl) : null;
  const closestEditable =
    el?.closest?.('[data-editor="true"]') ??
    el?.parentElement?.closest?.('[data-editor="true"]') ??
    null;
  for (const { host } of mountedViewsOf(editor)) {
    if (closestEditable && closestEditable !== host) continue;
    if (
      path.includes(host) ||
      target === host ||
      (el && (host as unknown as StructuralEl).contains?.(target))
    ) {
      return host;
    }
  }
  return null;
}

type MountListener = (mounted: MountedHost) => void;
const mountListeners = new WeakMap<Editor, Set<MountListener>>();
const hookedSets = new WeakSet<Set<MountedHost>>();

function observeMountedHosts(
  editor: Editor,
  onMount: MountListener
): () => void {
  const set = hostOf(editor).mounted;
  const listeners = recall(mountListeners, editor, () => new Set());
  listeners.add(onMount);
  if (!hookedSets.has(set)) {
    hookedSets.add(set);
    const origAdd = set.add.bind(set);
    set.add = (mounted: MountedHost) => {
      const result = origAdd(mounted);
      for (const fn of listeners) fn(mounted);
      return result;
    };
  }
  set.forEach(onMount);
  return () => void listeners.delete(onMount);
}

/** Subscribes to typed-text notifications from edits on `editor`. */
export function subscribeTypedText(
  editor: Editor,
  fn: (p: {
    readonly editable?: unknown;
    readonly range: Span;
    readonly text: string;
  }) => void
): () => void {
  let pendingHost: HostElement | null = null;
  let clearTimer: ReturnType<typeof setTimeout> | null = null;
  const ac = new AbortController();
  const attached = new WeakSet<HostElement>();
  const clearPending = () => {
    if (clearTimer !== null) clearTimeout(clearTimer);
    pendingHost = null;
    clearTimer = null;
  };
  const stopObserve = observeMountedHosts(editor, ({ host }) => {
    if (attached.has(host)) return;
    attached.add(host);
    host.addEventListener(
      'beforeinput',
      (raw: Event) => {
        const event = raw as unknown as StructuralEvent;
        if (eventHost(editor, event) !== host) return;
        clearPending();
        const type = typeof event.inputType === 'string' ? event.inputType : '';
        if (!TYPED_INPUT_TYPE.test(type)) return;
        pendingHost = host;
        clearTimer = setTimeout(clearPending, 0);
      },
      { capture: true, signal: ac.signal }
    );
  });
  const unsubscribe = editor.subscribe((receipt) => {
    if (mountedViewsOf(editor).size > 0 && pendingHost === null) return;
    const editable = pendingHost;
    if (hasEdits(receipt)) clearPending();
    const inserted = extractTypedInsertion(receipt);
    if (inserted) fn({ ...(editable ? { editable } : {}), ...inserted });
  });
  return () => {
    stopObserve();
    ac.abort();
    clearPending();
    unsubscribe();
  };
}
