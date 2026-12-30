/** @jsxRuntime automatic */
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';

import { type Editor, historyOf } from '../core/editor';
import { elementOf, isInline, point, rangeOf, widthOf } from '../core/read';
import { createSignal } from '../core/signal';
import { selectionRoot } from '../core/tree-selection';
import type { EditorState, NodeKey } from '../core/types';
import { caretInto, select } from '../core/verbs';
import { getActiveElement } from '../dom/active';
import { mountedOf } from '../dom/focus';
import { combosOf } from '../dom/hotkeys';
import { mountsOf, UNDO } from '../dom/mount';
import {
  NodeContext,
  type Scope,
  ScopeContext,
  useScope,
  ViewContext,
} from './context';

/** The block around something, or the text before or after that block. */
export type Exit = 'block' | 'before' | 'after';
/** Options controlling keyboard exit and host-undo behavior for nested foreign surfaces. */
export interface ExitOptions {
  /** Where Escape goes. False keeps the key here. */
  readonly exitOnEscape?: Exit | false;
  /** Whether Tab and Shift-Tab go to the text after and before the block. */
  readonly exitOnTab?: boolean;
  /** `host` sends undo to the editor around this, unless input is off there. */
  readonly undo?: 'host' | 'local';
  /** Returns false to stay. */
  readonly onExit?: (to: Exit) => boolean | void;
}

/** Moves the caret out of something that a block holds. */
function leave({ editor, root }: Scope, owner: NodeKey, to: Exit): void {
  editor.update((tx) => {
    const block = elementOf(tx, owner);
    if (!block) return;
    const side = to === 'before' ? -1 : 1;
    const edge = side < 0 ? block.at : block.at + widthOf(tx.state, block.node);
    if (to !== 'block' && isInline(tx.state, block.node)) {
      select(tx, point(edge, block.root));
    } else if (to === 'block' || !caretInto(tx, edge, block.root, side)) {
      select(tx, { kind: 'node', keys: [owner] });
    }
  });
  mountedOf(editor, { root })?.view.focus();
}
const combosIn = ({ nativeEvent }: KeyboardEvent) =>
  nativeEvent.isComposing ? [] : combosOf(nativeEvent);
/** The keys that leave something inside of a block, or that undo runs in the editor around it. */
function exitsOf(
  options: ExitOptions | null,
  outer: Scope | null,
  isOuterReadOnly: boolean,
  owner: NodeKey | undefined,
  isHere: (event: KeyboardEvent) => boolean
) {
  const exit = (to: Exit = 'block') => {
    if (!outer || !owner || options?.onExit?.(to) === false) return;
    leave(outer, owner, to);
  };
  return {
    exit,
    props: {
      onKeyDownCapture(event: KeyboardEvent) {
        if (options?.undo !== 'host' || !outer || !isHere(event)) return;
        const step = combosIn(event)
          .map((name) => UNDO[name])
          .find(Boolean);
        const history = historyOf(outer.editor);
        // Where the text around cannot change, undo stays with the field.
        const isLocked = isOuterReadOnly || outer.editor.readOnly;
        if (!step || !history || isLocked) return;
        // native-override: the editor around this one runs the undo, not the field in it
        event.preventDefault();
        event.stopPropagation();
        history.turn(step);
      },
      onKeyDown(event: KeyboardEvent) {
        // Whatever stands here does with a key comes first.
        if (!options || event.isDefaultPrevented() || !isHere(event)) return;
        const { exitOnEscape = 'block', exitOnTab } = options;
        const [name = ''] = combosIn(event);
        const to =
          name === 'escape'
            ? exitOnEscape
            : exitOnTab && (name === 'tab' || name === 'shift+tab')
              ? name === 'tab'
                ? 'after'
                : 'before'
              : false;
        if (!to || !outer || !owner) return;
        // native-override: the key moves the caret out of the block instead of to the next control
        event.preventDefault();
        event.stopPropagation();
        exit(to);
      },
    },
  };
}
/** Something inside of a block that takes its own input, such as a field, a code editor or a menu elsewhere on the page. */
export function useForeignSurface(options: ExitOptions = {}) {
  const scope = useScope();
  const owner = useContext(NodeContext)?.key;
  const { mounted, readOnly = false } = useContext(ViewContext) ?? {};
  const foreign = mounted?.foreign;
  /** The `ref` of the element that holds it. */
  const attach = useCallback(
    (element: Element | null) =>
      element && owner && foreign
        ? foreign.register(element, owner)
        : undefined,
    [foreign, owner]
  );
  const { exit, props } = exitsOf(options, scope, readOnly, owner, () => true);
  return {
    attach,
    exit,
    surfaceProps: {
      'data-editor-foreign-surface': '',
      ...props,
    },
  };
}

/** The scope that had focus last. All roots under one outermost scope share it. */
interface Active {
  read(): Scope;
  readonly subscribe: (listener: () => void) => () => void;
  enter(scope: Scope, event: Event): void;
  /** A root is gone, or works on another editor. */
  leave(scope: Scope): void;
}
function createActive(home: Scope): Active {
  const { tell, subscribe } = createSignal();
  let current = home;
  let last: Event | undefined;
  const move = (next: Scope) => {
    if (current === next) return;
    current = next;
    tell();
  };
  return {
    read: () => current,
    subscribe,
    enter(next, event) {
      // The innermost root hears of it first, and the ones around it after that.
      if (event === last) return;
      last = event;
      move(next);
    },
    leave(scope) {
      if (current === scope) move(home);
    },
  };
}
const ActiveContext =
  /*#__PURE__*/
  createContext<Active | null>(null);
/** The editor and the root that had focus last, for a toolbar that serves all of them. */
export function useActiveRoot(): Scope {
  const scope = useScope();
  const active = useContext(ActiveContext);
  const read = () => active?.read() ?? scope;
  return useSyncExternalStore(active?.subscribe ?? never, read, read);
}
const never = () => () => {};

function rootOf({ doc, selection }: EditorState): string | undefined {
  const key =
    selection?.kind === 'node'
      ? selection.keys[0]
      : selection?.kind === 'grid'
        ? selection.table
        : undefined;
  const range = rangeOf(selection);
  return key
    ? doc.node(key)?.at.root
    : range
      ? selectionRoot(range)
      : undefined;
}
/** Moves focus along when the selection goes to another root, as undo can do. */
const follow = (editor: Editor) =>
  editor.subscribe(({ before, after }) => {
    if (!after.selection || before.selection === after.selection) return;
    const root = rootOf(after);
    const focused = [...mountsOf(editor)].find(
      ({ host }) => getActiveElement(host.ownerDocument) === host
    );
    if (focused && focused.root !== root) {
      queueMicrotask(() => mountedOf(editor, { root })?.view.focus());
    }
  });

/** Props configuring an `<EditorRoot>` view boundary and optional named root. */
export interface EditorRootProps {
  /** The editor around this one when omitted. */
  readonly editor?: Editor | undefined;
  /** A named root of the document. Views and hooks inside work on it. */
  readonly root?: string | undefined;
  /** Stops input in the views inside. */
  readonly readOnly?: boolean | undefined;
  /** For a root inside of a block of another one: how the caret gets out. */
  readonly nested?: ExitOptions | boolean | undefined;
  readonly children?: ReactNode;
}
/** Gives an editor, or one root of it, to the views, toolbars and hooks inside. Roots can stand inside each other. */
export function EditorRoot({
  editor: own,
  root,
  readOnly: ownReadOnly,
  nested = false,
  children,
}: EditorRootProps) {
  const outer = useContext(ScopeContext);
  const owner = useContext(NodeContext)?.key;
  const around = useContext(ViewContext);
  const editor = own ?? outer?.editor;
  if (!editor) throw new Error('Pass an editor to the outermost <EditorRoot>');
  const scope = useMemo<Scope>(
    () => ({ editor, ...(outer ? { parent: outer } : {}), root }),
    [editor, outer, root]
  );
  const readOnly = ownReadOnly ?? !!around?.readOnly;
  const view = useMemo(() => ({ mounted: null, readOnly }), [readOnly]);
  const shared = useContext(ActiveContext);
  const ownActive = useMemo(() => createActive(scope), [scope]);
  const active = shared ?? ownActive;
  useLayoutEffect(() => () => active.leave(scope), [active, scope]);
  const isInner = outer?.editor === editor;
  useLayoutEffect(
    () => (isInner ? undefined : follow(editor)),
    [editor, isInner]
  );
  useLayoutEffect(() => {
    // The row of the block stays on the page while this root has focus.
    const host = mountedOf(editor, { root })?.host;
    return host && owner && around?.mounted?.foreign.register(host, owner);
  });
  const { props } = exitsOf(
    nested === true ? {} : nested || null,
    outer,
    !!around?.readOnly,
    owner,
    ({ target }) => target === mountedOf(editor, { root })?.host
  );
  return (
    <ScopeContext value={scope}>
      <ActiveContext value={active}>
        <ViewContext value={view}>
          <div
            {...props}
            style={{ display: 'contents' }}
            onFocus={({ nativeEvent }) => active.enter(scope, nativeEvent)}
          >
            {children}
          </div>
        </ViewContext>
      </ActiveContext>
    </ScopeContext>
  );
}
