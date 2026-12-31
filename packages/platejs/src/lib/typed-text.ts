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
  mountedRegistry,
  mountedViewsOf,
} from '../core/mounted';

const TYPED_INPUT_TYPES = new Set([
  '',
  'insertCompositionText',
  'insertReplacementText',
  'insertText',
]);

function extractTypedInsertion(
  receipt: Receipt
): Readonly<{ range: Span; text: string }> | null {
  const sel = receipt.after.selection;
  if (
    receipt.change.origin !== 'user' ||
    sel?.kind !== 'text' ||
    !isCollapsed(sel.range)
  ) {
    return null;
  }
  const sb = receipt.before.selection;
  if (sb?.kind === 'text' && !isCollapsed(sb.range)) return null;
  const caret = sel.range.focus;
  const { root } = caret;
  const replaces = receipt.change.steps.filter((s) => s.kind === 'replace');
  if (replaces.length === 1) {
    const { from, root: stepRoot } = ends(replaces[0].range);
    if (
      stepRoot === root &&
      replaces[0].insert.value.children.length > 0 &&
      caret.pos > from
    ) {
      const text = textOf(receipt.after, span(from, caret.pos, root));
      if (text.length > 0) return { range: span(from, caret.pos, root), text };
    }
  }
  if (sb?.kind === 'text') {
    const { from, to, root: beforeRoot } = ends(sb.range);
    if (beforeRoot === root && caret.pos > from) {
      const text = textOf(receipt.after, span(from, caret.pos, root));
      const delta =
        receipt.after.doc.size(root) - receipt.before.doc.size(root);
      if (text.length > 0 && delta === text.length - (to - from)) {
        return { range: span(from, caret.pos, root), text };
      }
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

const closestHost = (target: unknown): unknown => {
  if (typeof target !== 'object' || target === null) return null;
  const el = target as StructuralEl;
  return (
    el.closest?.('[data-editor="true"]') ??
    el.parentElement?.closest?.('[data-editor="true"]') ??
    null
  );
};

function eventHost(editor: Editor, event: StructuralEvent): HostElement | null {
  const views = mountedViewsOf(editor);
  if (views.size === 0) return null;
  const path = event.composedPath?.() ?? [];
  const { target } = event;
  const closestEditable = closestHost(target);
  for (const { host } of views) {
    if (closestEditable && closestEditable !== host) continue;
    if (
      path.includes(host) ||
      target === host ||
      (typeof target === 'object' &&
        target !== null &&
        (host as unknown as StructuralEl).contains?.(target))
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
  let set = mountedRegistry.get(editor);
  if (!set) mountedRegistry.set(editor, (set = new Set()));
  let listeners = mountListeners.get(editor);
  if (!listeners) mountListeners.set(editor, (listeners = new Set()));
  listeners.add(onMount);
  if (!hookedSets.has(set)) {
    hookedSets.add(set);
    const origAdd = set.add.bind(set);
    set.add = (mounted: MountedHost) => {
      const result = origAdd(mounted);
      for (const fn of mountListeners.get(editor) ?? []) fn(mounted);
      return result;
    };
  }
  for (const mounted of set) onMount(mounted);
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
    pendingHost = null;
    if (clearTimer !== null) globalThis.clearTimeout(clearTimer);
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
        const type = typeof event.inputType === 'string' ? event.inputType : '';
        clearPending();
        if (!TYPED_INPUT_TYPES.has(type)) return;
        pendingHost = host;
        clearTimer = globalThis.setTimeout(clearPending, 0);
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
