import type { AnyBasePlugin, Editor } from '../../lib';

export type StaticPresentationPeers = Readonly<Record<string, AnyBasePlugin>>;

export type StaticDrawnFeature = 'render' | 'slots';

type StaticPresentation = Readonly<{
  missing: Map<string, Set<StaticDrawnFeature>>;
  peers?: StaticPresentationPeers;
}>;

export type StaticPendingMediaEntry = Readonly<{
  author: string;
  kind?: string;
  urlAfter?: string;
}>;

type StaticPendingMediaMap = Readonly<{
  byChildKey: Map<string, StaticPendingMediaEntry>;
  byId: Map<string, StaticPendingMediaEntry>;
  byTypeUrl: Map<string, StaticPendingMediaEntry>;
}>;

export type StaticViewState = Readonly<{
  inertRemoteMedia: boolean;
  pendingMedia?: StaticPendingMediaMap;
  presentation?: StaticPresentation;
}>;

const EMPTY_STATIC_VIEW_STATE: StaticViewState = Object.freeze({
  inertRemoteMedia: false,
});

const staticViewStates = new WeakMap<Editor, StaticViewState>();

export const getStaticViewState = (
  editor: Editor
): StaticViewState | undefined => staticViewStates.get(editor);

export const updateStaticViewState = (
  editor: Editor,
  patch: Partial<StaticViewState>
): StaticViewState => {
  const current = staticViewStates.get(editor) ?? EMPTY_STATIC_VIEW_STATE;
  const next: StaticViewState = Object.freeze({
    ...current,
    ...patch,
  });

  staticViewStates.set(editor, next);

  return next;
};

export const inheritStaticViewState = (
  source: Editor,
  target: Editor,
  overrides?: Partial<StaticViewState>
): void => {
  const inherited = staticViewStates.get(source);

  if (!inherited && !overrides) return;

  const base = inherited ?? EMPTY_STATIC_VIEW_STATE;
  const next: StaticViewState = overrides
    ? Object.freeze({
        ...base,
        ...overrides,
        inertRemoteMedia: overrides.inertRemoteMedia ?? base.inertRemoteMedia,
      })
    : base;

  staticViewStates.set(target, next);
};

export const isSameStaticViewState = (left: Editor, right: Editor): boolean => {
  const leftState = staticViewStates.get(left);
  const rightState = staticViewStates.get(right);

  if (leftState === rightState) return true;

  return (
    leftState?.presentation?.peers === rightState?.presentation?.peers &&
    Boolean(leftState?.inertRemoteMedia) ===
      Boolean(rightState?.inertRemoteMedia) &&
    leftState?.pendingMedia === rightState?.pendingMedia
  );
};

export const sameStaticElementProps = (
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>
): boolean => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (key === 'children') continue;
    if (!Object.hasOwn(right, key)) return false;
    const a = left[key];
    const b = right[key];

    if (Object.is(a, b)) continue;
    if (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => Object.is(item, b[index]))
    ) {
      continue;
    }

    return false;
  }

  return true;
};
