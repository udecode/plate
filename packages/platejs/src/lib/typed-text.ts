import {
  type Editor,
  ends,
  hasEdits,
  isCollapsed,
  point,
  type Point,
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

type TypedInsertion = Readonly<{
  caret: Point;
  insertStart: Point;
  length: number;
  range: Span;
  root?: string;
  text: string;
}>;

const TYPED_ORIGINS = new Set(['user']);
const TYPED_INPUT_TYPES = new Set([
  '',
  'insertCompositionText',
  'insertReplacementText',
  'insertText',
]);

function extractTypedInsertion(
  receipt: Receipt,
  options?: Readonly<{
    allowNonCollapsedBefore?: boolean;
    origins?: ReadonlySet<string>;
  }>
): TypedInsertion | null {
  const sel = receipt.after.selection;
  if (
    !(options?.origins ?? TYPED_ORIGINS).has(receipt.change.origin) ||
    sel?.kind !== 'text' ||
    !isCollapsed(sel.range)
  ) {
    return null;
  }
  const sb = receipt.before.selection;
  if (
    !options?.allowNonCollapsedBefore &&
    sb?.kind === 'text' &&
    !isCollapsed(sb.range)
  ) {
    return null;
  }
  const caret = sel.range.focus;
  const { root } = caret;
  const make = (from: number, text: string): TypedInsertion => ({
    caret,
    insertStart: point(from, root, 1),
    length: text.length,
    range: span(from, caret.pos, root),
    ...(root !== undefined ? { root } : {}),
    text,
  });
  const replaces = receipt.change.steps.filter((s) => s.kind === 'replace');
  if (replaces.length === 1) {
    const { from, root: stepRoot } = ends(replaces[0].range);
    if (
      stepRoot === root &&
      replaces[0].insert.value.children.length > 0 &&
      caret.pos > from
    ) {
      const inserted = textOf(receipt.after, span(from, caret.pos, root));
      if (inserted.length > 0) return make(from, inserted);
    }
  }
  if (sb?.kind === 'text') {
    const { from, to, root: beforeRoot } = ends(sb.range);
    if (beforeRoot === root && caret.pos > from) {
      const inserted = textOf(receipt.after, span(from, caret.pos, root));
      const delta =
        receipt.after.doc.size(root) - receipt.before.doc.size(root);
      if (inserted.length > 0 && delta === inserted.length - (to - from)) {
        return make(from, inserted);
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
  let clearScheduled = false;
  const ac = new AbortController();
  const attached = new WeakSet<HostElement>();
  const attachHost = ({ host }: MountedHost) => {
    if (attached.has(host)) return;
    attached.add(host);
    host.addEventListener(
      'beforeinput',
      (raw: Event) => {
        const event = raw as unknown as StructuralEvent;
        if (eventHost(editor, event) !== host) return;
        const type = typeof event.inputType === 'string' ? event.inputType : '';
        pendingHost = TYPED_INPUT_TYPES.has(type) ? host : null;
        if (!pendingHost || clearScheduled) return;
        clearScheduled = true;
        queueMicrotask(() => {
          clearScheduled = false;
          pendingHost = null;
        });
      },
      { capture: true, signal: ac.signal }
    );
    host.addEventListener(
      'input',
      (raw: Event) => {
        if (pendingHost === host && eventHost(editor, raw) === host) {
          pendingHost = null;
        }
      },
      { signal: ac.signal }
    );
  };
  const stopObserve = observeMountedHosts(editor, attachHost);
  const unsubscribe = editor.subscribe((receipt) => {
    if (mountedViewsOf(editor).size > 0 && pendingHost === null) return;
    const editable = pendingHost;
    if (hasEdits(receipt)) pendingHost = null;
    const inserted = extractTypedInsertion(receipt);
    if (inserted) {
      fn({
        ...(editable ? { editable } : {}),
        range: inserted.range,
        text: inserted.text,
      });
    }
  });
  return () => {
    stopObserve();
    ac.abort();
    pendingHost = null;
    unsubscribe();
  };
}
