import {
  decorationFacet,
  definePlugin,
  type Editor,
  elementOf,
  ends,
  getPluginStore,
  isCollapsed,
  lifecycleFacet,
  type NodeKey,
  pluginStoreFacet,
  provide,
  type Span,
} from '../../../core';

interface NavigationFlashTargetOptions {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly duration?: number;
  readonly key?: NodeKey;
  readonly range?: Span;
}

interface FlashState {
  readonly attrs: Readonly<Record<string, string>>;
  readonly key: NodeKey | null;
  readonly pulse: number;
  readonly range: Span | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const RESERVED_ATTRS = new Set([
  'contenteditable',
  'data-editor',
  'data-editor-node-key',
  'data-editor-root',
  'data-node-key',
  'id',
  'tabindex',
]);

const ACTIVE_FLASH = new WeakMap<Editor, FlashState>();

function sanitizeFlashAttrs(
  raw: Readonly<Record<string, string | undefined>> | undefined,
  pulse: number,
  duration: number,
  kind: 'element' | 'range'
): Readonly<Record<string, string>> | null {
  const attrs: Record<string, string> = {
    'data-nav-target': 'true',
    'data-nav-target-kind': kind,
    'data-navigation-flash': 'true',
    'data-navigation-flash-duration': String(duration),
    'data-navigation-flash-kind': kind,
    'data-navigation-flash-pulse': String(pulse),
  };
  if (raw) {
    for (const [name, value] of Object.entries(raw)) {
      if (value === undefined) continue;
      if (RESERVED_ATTRS.has(name.toLowerCase())) return null;
      if (
        name !== 'style' &&
        name !== 'className' &&
        !/^(aria|data)-[\w-]+$/.test(name)
      ) {
        return null;
      }
      attrs[name === 'className' ? 'class' : name] = value;
    }
  }
  return attrs;
}

function clearFlashState(editor: Editor, refresh: boolean): boolean {
  const active = ACTIVE_FLASH.get(editor);
  if (!active) return false;
  if (active.timer !== null) {
    clearTimeout(active.timer);
    active.timer = null;
  }
  ACTIVE_FLASH.delete(editor);
  if (refresh) editor.refresh();
  return true;
}

/** Clears any active navigation target highlight flash on `editor`. */
export function navigationFeedbackClear(editor: Editor): boolean {
  return clearFlashState(editor, true);
}

/** Temporarily highlights a navigated element or text range on `editor`. */
export function navigationFeedbackFlashTarget(
  editor: Editor,
  target: NavigationFlashTargetOptions
): boolean {
  const configured = getPluginStore(editor, NavigationFeedbackPlugin).get(
    'duration'
  );
  const duration =
    target.duration ?? (typeof configured === 'number' ? configured : 1600);
  if (!Number.isFinite(duration) || duration < 0) {
    throw new RangeError(
      'Flash duration must be a finite non-negative number.'
    );
  }

  let key: NodeKey | null = null;
  let range: Span | null = null;
  if (target.range) {
    if (target.key !== undefined || isCollapsed(target.range)) return false;
    const { from, to, root } = ends(target.range);
    range = {
      anchor: { assoc: 1, pos: from, ...(root ? { root } : {}) },
      focus: { assoc: -1, pos: to, ...(root ? { root } : {}) },
    };
  } else if (target.key !== undefined) {
    if (!elementOf(editor, target.key)) return false;
    ({ key } = target);
  } else {
    return false;
  }

  const prev = ACTIVE_FLASH.get(editor);
  const pulse = (prev?.pulse ?? 0) + 1;
  clearFlashState(editor, false);

  const attrs = sanitizeFlashAttrs(
    target.attributes,
    pulse,
    duration,
    range ? 'range' : 'element'
  );
  if (!attrs) return false;

  const state: FlashState = {
    attrs,
    key,
    pulse,
    range,
    timer: null,
  };
  state.timer = setTimeout(() => {
    if (ACTIVE_FLASH.get(editor) === state) {
      clearFlashState(editor, true);
    }
  }, duration);

  ACTIVE_FLASH.set(editor, state);
  editor.refresh();
  return true;
}

/** Plugin highlighting navigated targets with a temporary visual flash decoration. */
export const NavigationFeedbackPlugin = definePlugin({
  build: ({ options }) => [
    provide(pluginStoreFacet, {
      initialState: { duration: options.duration ?? 1600 },
      key: 'navigation_feedback',
    }),
    provide(decorationFacet, {
      decorate: ({ editor, state }) => {
        const active = ACTIVE_FLASH.get(editor);
        if (!active) return [];
        if (active.key !== null) {
          if (!state.doc.node(active.key)) return [];
          return [{ attrs: active.attrs, kind: 'node', node: active.key }];
        }
        if (active.range) {
          return [
            {
              kind: 'mark',
              range: active.range,
              spec: { attrs: active.attrs, tag: 'span' },
            },
          ];
        }
        return [];
      },
      pluginKey: 'navigation_feedback',
    }),
    provide(lifecycleFacet, {
      key: 'navigation_feedback',
      mount:
        ({ editor }) =>
        () => {
          clearFlashState(editor, false);
        },
      onCommit: ({ editor, receipt }) => {
        const active = ACTIVE_FLASH.get(editor);
        if (!active) return;
        if (active.key !== null && !elementOf(receipt.after, active.key)) {
          clearFlashState(editor, true);
        }
      },
    }),
  ],
  key: 'navigation_feedback',
  options: { duration: 1600 },
});
