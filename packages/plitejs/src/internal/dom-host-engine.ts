type DOMRootEngine = 'blink' | 'gecko' | 'unknown' | 'webkit';
type DOMRootPlatform = 'android' | 'apple' | 'other';

export type DOMRootQuirk =
  | 'android-beforeinput-delete-is-uncancelable'
  | 'compositionend-precedes-final-input'
  | 'line-motion-enters-scroll-container-at-end'
  | 'shadow-selection-needs-composed-range'
  | 'unrendered-caret-needs-rewrite'
  | 'webkit-contextmenu-focus'
  | 'webkit-table-cell-selection-paint';

export type ResolvedDOMRootFacts = Readonly<{
  beforeInput: boolean;
  engine: DOMRootEngine;
  language: string;
  platform: DOMRootPlatform;
  quirks: ReadonlySet<DOMRootQuirk>;
}>;

export type DOMRootFactOverrides = Partial<ResolvedDOMRootFacts>;

type NavigatorLike = Readonly<{
  language?: string;
  maxTouchPoints?: number;
  platform?: string;
  userAgent?: string;
}>;

type InputEventConstructorLike = Readonly<{
  prototype?: { getTargetRanges?: unknown };
}>;

type RealmLike = Readonly<{
  InputEvent?: InputEventConstructorLike;
  navigator?: NavigatorLike;
}>;

type DocumentLike = Readonly<{
  defaultView?: RealmLike | null;
  nodeType?: number;
}>;

export type DOMRootLike = Readonly<{
  defaultView?: RealmLike | null;
  nodeType?: number;
  ownerDocument?: DocumentLike | null;
}>;

const APPLE_PLATFORM_RE = /Mac|iPad|iPhone|iPod/;
const ANDROID_USER_AGENT_RE = /\bAndroid\b/i;
const BLINK_USER_AGENT_RE =
  /\b(?:Chrome|Chromium|Edg|EdgA|HeadlessChrome|OPR|UCBrowser)\//i;
const FIREFOX_USER_AGENT_RE = /\bFirefox\//i;
const IOS_USER_AGENT_RE = /\b(?:iPad|iPhone|iPod)\b/i;
const WECHAT_USER_AGENT_RE = /\bWechat\b/i;
const MAC_WECHAT_USER_AGENT_RE = /\bMacWechat\b/i;
const NON_BROWSER_DOM_USER_AGENT_RE = /\bjsdom\//i;
const UC_USER_AGENT_RE = /\bUCBrowser\b/i;
const WEBKIT_USER_AGENT_RE = /\bAppleWebKit\//i;

const DOM_ROOT_FACTS_BY_REALM = new WeakMap<object, ResolvedDOMRootFacts>();

const throwImmutableFacts = () => {
  throw new TypeError('DOM root facts are immutable.');
};

const createReadonlySet = <T>(values: Iterable<T>): ReadonlySet<T> => {
  const set = new Set(values);
  const readonlySet = Object.create(Set.prototype) as Set<T>;

  Object.defineProperties(readonlySet, {
    add: { value: throwImmutableFacts },
    clear: { value: throwImmutableFacts },
    delete: { value: throwImmutableFacts },
    entries: { value: set.entries.bind(set) },
    forEach: { value: set.forEach.bind(set) },
    has: { value: set.has.bind(set) },
    keys: { value: set.keys.bind(set) },
    size: { get: () => set.size },
    values: { value: set.values.bind(set) },
    [Symbol.iterator]: { value: set[Symbol.iterator].bind(set) },
  });

  return Object.freeze(readonlySet);
};

const freezeDOMRootFacts = ({
  beforeInput,
  engine,
  language,
  platform,
  quirks,
}: ResolvedDOMRootFacts): ResolvedDOMRootFacts =>
  Object.freeze({
    beforeInput,
    engine,
    language,
    platform,
    quirks: createReadonlySet(quirks),
  });

const getRootDocument = (root: DOMRootLike): DocumentLike | null | undefined =>
  root.nodeType === 9 ? root : root.ownerDocument;

const resolveRealmDOMRootFacts = (root: DOMRootLike): ResolvedDOMRootFacts => {
  const document = getRootDocument(root);
  const realm = document?.defaultView;
  const cached = realm && DOM_ROOT_FACTS_BY_REALM.get(realm);

  if (cached) return cached;

  // All browser identity reads live here. Callers resolve through a mounted
  // root or event instead of consulting the process-global realm.
  const hostNavigator = realm?.navigator;
  const platformName = hostNavigator?.platform ?? '';
  const userAgent = hostNavigator?.userAgent ?? '';
  const isAndroid = ANDROID_USER_AGENT_RE.test(userAgent);
  const isMobileApple =
    IOS_USER_AGENT_RE.test(userAgent) ||
    (platformName === 'MacIntel' && (hostNavigator?.maxTouchPoints ?? 0) > 1);
  const platform: DOMRootPlatform = isAndroid
    ? 'android'
    : APPLE_PLATFORM_RE.test(platformName) || userAgent.includes('Mac OS X')
      ? 'apple'
      : 'other';
  const engine: DOMRootEngine = NON_BROWSER_DOM_USER_AGENT_RE.test(userAgent)
    ? 'unknown'
    : isMobileApple
      ? 'webkit'
      : FIREFOX_USER_AGENT_RE.test(userAgent)
        ? 'gecko'
        : WEBKIT_USER_AGENT_RE.test(userAgent)
          ? BLINK_USER_AGENT_RE.test(userAgent)
            ? 'blink'
            : 'webkit'
          : BLINK_USER_AGENT_RE.test(userAgent)
            ? 'blink'
            : 'unknown';
  const InputEventConstructor = realm?.InputEvent;
  const beforeInput =
    !!InputEventConstructor &&
    typeof InputEventConstructor.prototype?.getTargetRanges === 'function';
  const quirks = new Set<DOMRootQuirk>();

  if (isAndroid) {
    quirks.add('android-beforeinput-delete-is-uncancelable');
  }
  if (
    isMobileApple ||
    UC_USER_AGENT_RE.test(userAgent) ||
    (WECHAT_USER_AGENT_RE.test(userAgent) &&
      !MAC_WECHAT_USER_AGENT_RE.test(userAgent))
  ) {
    quirks.add('compositionend-precedes-final-input');
  }
  // In Firefox, a vertical arrow press that enters a scroll container, such as
  // a code block with `overflow-x: auto`, lands at the end of that container's
  // content instead of on its nearest line.
  if (engine === 'gecko') {
    quirks.add('line-motion-enters-scroll-container-at-end');
  }
  if (engine === 'webkit') {
    quirks.add('shadow-selection-needs-composed-range');
    quirks.add('unrendered-caret-needs-rewrite');
    quirks.add('webkit-contextmenu-focus');
    quirks.add('webkit-table-cell-selection-paint');
  }

  const facts = freezeDOMRootFacts({
    beforeInput,
    engine,
    language: hostNavigator?.language ?? '',
    platform,
    quirks,
  });

  if (realm) {
    DOM_ROOT_FACTS_BY_REALM.set(realm, facts);
  }

  return facts;
};

export const resolveDOMRootFacts = (
  root: DOMRootLike,
  testOverrides?: DOMRootFactOverrides
): ResolvedDOMRootFacts => {
  const facts = resolveRealmDOMRootFacts(root);

  if (!testOverrides) return facts;

  return freezeDOMRootFacts({
    beforeInput: testOverrides.beforeInput ?? facts.beforeInput,
    engine: testOverrides.engine ?? facts.engine,
    language: testOverrides.language ?? facts.language,
    platform: testOverrides.platform ?? facts.platform,
    quirks: testOverrides.quirks ?? facts.quirks,
  });
};

const getEventTarget = (event: unknown): unknown => {
  if (!event || typeof event !== 'object') return null;

  const candidate = event as {
    currentTarget?: unknown;
    nativeEvent?: unknown;
    target?: unknown;
    view?: unknown;
  };

  return (
    candidate.currentTarget ??
    candidate.target ??
    (candidate.nativeEvent && candidate.nativeEvent !== event
      ? getEventTarget(candidate.nativeEvent)
      : null) ??
    candidate.view
  );
};

const getDOMRoot = (source: unknown): DOMRootLike | null => {
  if (!source || typeof source !== 'object') return null;

  const candidate = source as {
    defaultView?: RealmLike | null;
    document?: DocumentLike;
    getRootNode?: () => DOMRootLike | null | undefined;
    nodeType?: number;
    ownerDocument?: DocumentLike | null;
  };

  if (candidate.nodeType === 9) return candidate;
  if (candidate.ownerDocument) return candidate.ownerDocument;
  if (
    candidate.nodeType === 11 &&
    'host' in (source as Record<PropertyKey, unknown>)
  ) {
    return candidate;
  }
  if (typeof candidate.getRootNode === 'function') {
    const root = candidate.getRootNode();

    if (
      root?.nodeType === 9 ||
      (root?.nodeType === 11 &&
        'host' in (root as unknown as Record<PropertyKey, unknown>))
    ) {
      return root;
    }
  }
  if (candidate.document?.nodeType === 9) return candidate.document;

  return null;
};

export const resolveDOMSourceFacts = (source: unknown) => {
  const root = getDOMRoot(source) ?? getDOMRoot(getEventTarget(source));

  return root ? resolveDOMRootFacts(root) : null;
};

/** @internal */
export const isGeckoDOMHost = (source: unknown): boolean =>
  resolveDOMSourceFacts(source)?.engine === 'gecko';
