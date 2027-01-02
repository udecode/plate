export const HAS_HOOK_TOKEN_RE = /\buse[A-Z0-9]/u;

const HAS_ASYNC_RE = /\basync\b/u;
const HAS_AWAIT_RE = /\bawait\b/u;
const HAS_CUSTOM_HOOK_TOKEN_RE =
  /\buse(?!(?:State|Effect|Ref|Memo|Callback|Context|Reducer|Id|Transition|DeferredValue|SyncExternalStore|LayoutEffect|InsertionEffect|ImperativeHandle|DebugValue|ActionState|FormStatus|Optimistic|EffectEvent)\b)[A-Z0-9]/u;
const HAS_LOCAL_CUSTOM_HOOK_RE =
  /(?:function\s+use[A-Z0-9]|\buse[A-Z0-9]\w*\s*[:=])/u;
const HAS_EMPTY_DEFAULT_RE =
  /[=]\s*(?:\/\*[\s\S]*?\*\/\s*)?(?:\{\s*(?:\/\*[\s\S]*?\*\/\s*)?\}|\[\s*(?:\/\*[\s\S]*?\*\/\s*)?\])/u;
const HAS_COMPONENT_OR_HOOK_DECL_RE =
  /(?:function|const|let|var)\s+(?:[A-Z]|use[A-Z0-9])/u;
const HAS_EFFECT_RESOURCE_RE =
  /\b(?:setInterval|setTimeout|WebSocket|EventSource|BroadcastChannel|RTCPeerConnection)\b|(?:\.|\[)\s*(?:subscribe|addEventListener|addListener|on|watch|listen|sub|observe)\b/u;
const HAS_LISTENER_METHOD_RE =
  /(?:\.|\[)\s*(?:subscribe|addEventListener|addListener|on|watch|listen|sub)\b/u;
const HAS_TRANSITION_OR_DURATION_RE = /transition|duration-/iu;
const HAS_SCALE_RE = /scale/iu;
const HAS_FORM_CONTROL_TAG_RE = /<(?:input|textarea|select)\b/u;
const HAS_MUTABLE_DEP_RE =
  /\b(?:useRef|location|window|document|navigator|history|screen|performance)\b/u;
const HAS_NEW_DATE_RE = /\bnew\s+Date\b/u;
const HAS_EVAL_TOKEN_RE = /\b(?:eval|Function|setTimeout|setInterval)\b/u;
const HAS_BOUNCE_EASING_RE =
  /bounce|elastic|wobble|jiggle|spring|cubic-bezier/iu;
const HAS_DURATION_OR_ANIM_RE = /transition|animation|duration/iu;
const HAS_LEGACY_LIFECYCLE_RE = /componentWill|UNSAFE_/u;
const HAS_LEGACY_CONTEXT_RE = /childContextTypes|contextTypes|getChildContext/u;
const HAS_SCRIPT_TAG_RE = /<[sS]cript\b/u;
const HAS_TABLE_TAG_RE = /<(?:table|thead|tbody|tfoot|tr|td|th)\b/u;
const HAS_DYNAMIC_IMPORT_LIB_RE =
  /monaco|codemirror|chart\.js|echarts|recharts|d3|three|pdfjs|xlsx|mermaid|leaflet|mapbox/iu;
const HAS_REACT19_DEPRECATED_RE =
  /\b(?:propTypes|defaultProps|forwardRef|createFactory|useFormState)\b|ReactDOM\.render|\bProvider\b/u;
const HAS_GRAY_TEXT_RE =
  /\btext-(?:gray|slate|zinc|neutral|stone)-(?:[4-9]00|950)\b/u;
const HAS_COLORED_BG_RE =
  /\bbg-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:[5-9]00|950)\b/u;
const HAS_STORE_IMPORT_RE =
  /(?:zustand|redux|jotai|valtio|mobx|nanostores|@xstate\/store)/u;
const HAS_URL_HOOK_RE = /\buse(?:SearchParams|Params|Pathname)\b/u;
const HAS_CONTINUOUS_HOOK_RE =
  /\buse(?:Window(?:Width|Height|Dimensions)|Scroll(?:Position|Y|X)|MousePosition|ResizeObserver|IntersectionObserver)\b/u;
const HAS_INTERACTIVE_HTML_RE =
  /<(?:a|button|input|select|textarea|details|summary|label|audio|video|iframe|embed|object)\b|\b(?:role|tabIndex)\s*=/u;
const HAS_ROUTE_HANDLER_EXPORT_RE =
  /\bexport\s+(?:async\s+)?function\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/u;
const HAS_CAPITALIZED_CALL_RE = /\b[A-Z]\w*\s*\(/u;
const HAS_CAPITALIZED_JSX_RE = /<[A-Z]/u;
const HAS_RENDER_CALL_RE = /\brender[A-Z]\w*\s*\(/u;
const HAS_LAYOUT_ANIM_RE = /motion|Motion|<m\.|animate/u;

const BASENAME_RE = /[^/\\]+$/u;
const ERROR_FILE_RE = /^error\.[cm]?[jt]sx?$/u;
const GLOBAL_ERROR_FILE_RE = /^global-error\.[cm]?[jt]sx?$/u;
const PAGE_FILE_RE = /^page\.[cm]?[jt]sx?$/u;
const ROUTE_FILE_RE = /^route\.[cm]?[jt]sx?$/u;
const PAGE_OR_LAYOUT_FILE_RE = /^(?:page|layout)\.[cm]?[jt]sx?$/u;

const createFileScan = (text, filename) => {
  const memo = Object.create(null);
  const check = (key, compute) => {
    if (key in memo) return memo[key];
    const value = compute();
    memo[key] = value;
    return value;
  };
  const basename = () =>
    check('basename', () => BASENAME_RE.exec(filename ?? '')?.[0] ?? '');

  return {
    basename,
    check,
    filename,
    hasAnyDepsHook: () =>
      check(
        'anyDepsHook',
        () =>
          text.includes('useEffect') ||
          text.includes('useLayoutEffect') ||
          text.includes('useMemo') ||
          text.includes('useCallback')
      ),
    hasAnyEffect: () =>
      check(
        'anyEffect',
        () => text.includes('useEffect') || text.includes('useLayoutEffect')
      ),
    hasComponentOrHookDecl: () =>
      check('compOrHookDecl', () => HAS_COMPONENT_OR_HOOK_DECL_RE.test(text)),
    hasCustomHookToken: () =>
      check('customHookToken', () => HAS_CUSTOM_HOOK_TOKEN_RE.test(text)),
    hasEmptyDefault: () =>
      check('emptyDefault', () => HAS_EMPTY_DEFAULT_RE.test(text)),
    hasLocalCustomHook: () =>
      check('localCustomHook', () => HAS_LOCAL_CUSTOM_HOOK_RE.test(text)),
    hasUseEffect: () => check('useEffect', () => text.includes('useEffect')),
    hasUseState: () => check('useState', () => text.includes('useState')),
    text,
  };
};

let lastText = null;
let lastFilename = null;
let lastScan = null;

export const getFileScan = (context) => {
  const text = context.sourceCode?.text;
  const filename = context.filename ?? '';
  if (typeof text !== 'string') return null;
  if (text === lastText && filename === lastFilename && lastScan) {
    return lastScan;
  }
  lastText = text;
  lastFilename = filename;
  lastScan = createFileScan(text, filename);
  return lastScan;
};

export const NEVER_RUN = () => false;

export const RULE_GUARDS = {
  'activity-wraps-effect-heavy-subtree': (s) => s.text.includes('Activity'),
  'advanced-event-handler-refs': (s) =>
    s.hasAnyEffect() &&
    s.check('listenerMethod', () => HAS_LISTENER_METHOD_RE.test(s.text)),
  'async-defer-await': (s) => s.check('await', () => HAS_AWAIT_RE.test(s.text)),
  'async-parallel': (s) => s.check('await', () => HAS_AWAIT_RE.test(s.text)),
  'auth-token-in-web-storage': (s) =>
    s.text.includes('localStorage') || s.text.includes('sessionStorage'),
  'client-localstorage-no-version': (s) =>
    s.text.includes('localStorage') && s.text.includes('setItem'),
  'dialog-has-accessible-name': (s) =>
    s.text.includes('dialog') ||
    s.text.includes('Dialog') ||
    s.text.includes('aria-modal'),
  'effect-needs-cleanup': (s) =>
    s.check('effectResource', () => HAS_EFFECT_RESOURCE_RE.test(s.text)),
  'hooks-no-nan-in-deps': (s) => s.text.includes('NaN'),
  'html-no-invalid-paragraph-child': (s) => s.text.includes('<p'),
  'html-no-invalid-table-nesting': (s) =>
    s.check('tableTag', () => HAS_TABLE_TAG_RE.test(s.text)),
  'html-no-nested-interactive': (s) =>
    s.check('interactiveHtml', () => HAS_INTERACTIVE_HTML_RE.test(s.text)),
  'js-async-reduce-without-awaited-acc': (s) =>
    s.text.includes('reduce') &&
    s.check('async', () => HAS_ASYNC_RE.test(s.text)),
  'js-batch-dom-css': (s) => s.text.includes('.style'),
  'js-cache-storage': (s) => s.text.includes('getItem'),
  'js-early-exit': (s) => s.text.includes('if'),
  'js-hoist-regexp': (s) => s.text.includes('RegExp'),
  'js-index-maps': (s) =>
    s.text.includes('.find(') || s.text.includes('.findIndex('),
  'js-min-max-loop': (s) => s.text.includes('.sort('),
  'nextjs-async-client-component': (s) =>
    s.text.includes('use client') &&
    s.check('async', () => HAS_ASYNC_RE.test(s.text)),
  'nextjs-error-boundary-missing-use-client': (s) =>
    ERROR_FILE_RE.test(s.basename()),
  'nextjs-global-error-missing-html-body': (s) =>
    GLOBAL_ERROR_FILE_RE.test(s.basename()),
  'nextjs-image-missing-sizes': (s) => s.text.includes('<Image'),
  'nextjs-inline-script-missing-id': (s) => s.text.includes('<Script'),
  'nextjs-missing-metadata': (s) => PAGE_OR_LAYOUT_FILE_RE.test(s.basename()),
  'nextjs-no-a-element': (s) => s.text.includes('<a'),
  'nextjs-no-css-link': (s) => s.text.includes('<link'),
  'nextjs-no-default-export-in-route-handler': (s) =>
    ROUTE_FILE_RE.test(s.basename()),
  'nextjs-no-font-link': (s) => s.text.includes('<link'),
  'nextjs-no-google-analytics-script': (s) =>
    s.check('scriptTag', () => HAS_SCRIPT_TAG_RE.test(s.text)),
  'nextjs-no-head-import': (s) => s.text.includes('next/head'),
  'nextjs-no-native-script': (s) =>
    s.check('scriptTag', () => HAS_SCRIPT_TAG_RE.test(s.text)),
  'nextjs-no-polyfill-script': (s) =>
    s.check('scriptTag', () => HAS_SCRIPT_TAG_RE.test(s.text)),
  'nextjs-no-redirect-in-try-catch': (s) => s.text.includes('next/navigation'),
  'nextjs-no-script-in-head': (s) => s.text.includes('<Script'),
  'nextjs-no-side-effect-in-get-handler': (s) =>
    ROUTE_FILE_RE.test(s.basename()),
  'nextjs-no-vercel-og-import': (s) => s.text.includes('@vercel/og'),
  'no-adjust-state-on-prop-change': (s) => s.hasUseEffect(),
  'no-array-index-as-key': (s) => s.text.includes('key='),
  'no-async-effect-callback': (s) => s.hasAnyEffect(),
  'no-call-component-as-function': (s) =>
    (s.check('capJsx', () => HAS_CAPITALIZED_JSX_RE.test(s.text)) ||
      s.text.includes('createElement')) &&
    s.check('capCall', () => HAS_CAPITALIZED_CALL_RE.test(s.text)),
  'no-cascading-set-state': NEVER_RUN,
  'no-chain-state-updates': (s) => s.hasAnyEffect(),
  'no-create-context-in-render': (s) => s.text.includes('createContext'),
  'no-create-ref-in-function-component': (s) => s.text.includes('createRef'),
  'no-create-store-in-render': (s) =>
    s.check('storeImport', () => HAS_STORE_IMPORT_RE.test(s.text)),
  'no-derived-state': (s) => s.hasUseState(),
  'no-derived-state-effect': (s) => s.hasUseState() && s.hasAnyEffect(),
  'no-derived-useState': (s) => s.hasUseState(),
  'no-direct-state-mutation': (s) => s.hasUseState(),
  'no-disabled-zoom': (s) => s.text.includes('viewport'),
  'no-document-start-view-transition': (s) =>
    s.text.includes('startViewTransition'),
  'no-document-write': (s) =>
    s.text.includes('document') && s.text.includes('write'),
  'no-dynamic-import-path': (s) => s.text.includes('import('),
  'no-effect-chain': (s) => s.hasUseState() && s.hasAnyEffect(),
  'no-effect-event-handler': (s) => s.hasAnyEffect(),
  'no-effect-event-in-deps': (s) => s.text.includes('useEffectEvent'),
  'no-effect-with-fresh-deps': (s) => s.hasAnyDepsHook(),
  'no-eval': (s) => s.check('evalToken', () => HAS_EVAL_TOKEN_RE.test(s.text)),
  'no-event-handler': (s) => s.hasAnyEffect(),
  'no-event-trigger-state': (s) => s.hasUseState() && s.hasAnyEffect(),
  'no-flush-sync': (s) => s.text.includes('flushSync'),
  'no-full-lodash-import': (s) => s.text.includes('lodash'),
  'no-global-css-variable-animation': (s) => s.text.includes('setProperty'),
  'no-gray-on-colored-background': (s) =>
    s.check('grayText', () => HAS_GRAY_TEXT_RE.test(s.text)) &&
    s.check('coloredBg', () => HAS_COLORED_BG_RE.test(s.text)),
  'no-img-lazy-with-high-fetchpriority': (s) =>
    s.text.includes('fetchPriority'),
  'no-initialize-state': (s) => s.hasAnyEffect(),
  'no-inline-bounce-easing': (s) =>
    s.check('bounceEasing', () => HAS_BOUNCE_EASING_RE.test(s.text)),
  'no-inline-exhaustive-style': (s) => s.text.includes('style='),
  'no-inline-prop-on-memo-component': (s) => s.text.includes('memo'),
  'no-jsx-element-type': (s) =>
    s.text.includes('JSX') && s.text.includes('Element'),
  'no-large-animated-blur': (s) => s.text.includes('blur'),
  'no-layout-property-animation': (s) =>
    s.check('layoutAnim', () => HAS_LAYOUT_ANIM_RE.test(s.text)),
  'no-layout-transition-inline': (s) => s.text.includes('transition'),
  'no-legacy-class-lifecycles': (s) =>
    s.check('legacyLifecycle', () => HAS_LEGACY_LIFECYCLE_RE.test(s.text)),
  'no-legacy-context-api': (s) =>
    s.check('legacyContext', () => HAS_LEGACY_CONTEXT_RE.test(s.text)),
  'no-long-transition-duration': (s) =>
    s.check('durationOrAnim', () => HAS_DURATION_OR_ANIM_RE.test(s.text)),
  'no-mirror-prop-effect': (s) => s.hasUseState(),
  'no-moment': (s) => s.text.includes('moment'),
  'no-mutable-in-deps': (s) =>
    s.hasAnyDepsHook() &&
    s.check('mutableDep', () => HAS_MUTABLE_DEP_RE.test(s.text)),
  'no-mutating-reducer-state': (s) => s.text.includes('useReducer'),
  'no-nested-component-definition': (s) =>
    s.hasComponentOrHookDecl() && s.text.includes('<'),
  'no-outline-none': (s) => s.text.includes('outline'),
  'no-permanent-will-change': (s) =>
    s.text.includes('will-change') || s.text.includes('willChange'),
  'no-polymorphic-children': (s) => s.text.includes('Children'),
  'no-prevent-default': (s) => s.text.includes('preventDefault'),
  'no-prop-callback-in-effect': (s) => s.hasAnyEffect(),
  'no-random-key': (s) => s.text.includes('key='),
  'no-react-dom-deprecated-apis': (s) => s.text.includes('react-dom'),
  'no-react19-deprecated-apis': (s) =>
    s.check('react19Deprecated', () => HAS_REACT19_DEPRECATED_RE.test(s.text)),
  'no-render-in-render': (s) =>
    s.text.includes('{') &&
    s.check('renderCall', () => HAS_RENDER_CALL_RE.test(s.text)),
  'no-reset-all-state-on-prop-change': (s) => s.hasAnyEffect(),
  'no-scale-from-zero': (s) =>
    s.check('scale', () => HAS_SCALE_RE.test(s.text)),
  'no-self-updating-effect': (s) => s.hasUseState(),
  'no-set-state-in-render': (s) => s.hasUseState(),
  'no-string-false-on-boolean-attribute': (s) =>
    s.text.includes('"false"') || s.text.includes("'false'"),
  'no-sync-xhr': (s) => s.text.includes('XMLHttpRequest'),
  'no-tiny-text': (s) =>
    s.text.includes('text-[') || s.text.includes('fontSize'),
  'no-transition-all': (s) =>
    s.check('transitionOrDuration', () =>
      HAS_TRANSITION_OR_DURATION_RE.test(s.text)
    ),
  'no-uncontrolled-input': (s) =>
    s.text.includes('value') &&
    s.check('formControlTag', () => HAS_FORM_CONTROL_TAG_RE.test(s.text)),
  'no-undeferred-third-party': (s) =>
    s.check('scriptTag', () => HAS_SCRIPT_TAG_RE.test(s.text)),
  'no-usememo-simple-expression': (s) => s.text.includes('useMemo'),
  'prefer-dynamic-import': (s) =>
    s.check('dynamicImportLib', () => HAS_DYNAMIC_IMPORT_LIB_RE.test(s.text)),
  'prefer-explicit-variants': (s) =>
    s.hasComponentOrHookDecl() && s.text.includes('?') && s.text.includes('<'),
  'prefer-html-dialog': (s) =>
    s.text.includes('dialog') ||
    s.text.includes('Dialog') ||
    s.text.includes('aria-modal'),
  'prefer-module-scope-pure-function': (s) => s.hasComponentOrHookDecl(),
  'prefer-module-scope-static-value': (s) =>
    s.hasComponentOrHookDecl() &&
    (s.text.includes('{') || s.text.includes('[')),
  'prefer-stable-empty-fallback': (s) => s.text.includes('memo'),
  'prefer-use-effect-event': (s) => s.hasAnyEffect(),
  'prefer-use-sync-external-store': (s) => s.hasUseState() && s.hasAnyEffect(),
  'rendering-animate-svg-wrapper': (s) => s.text.includes('<svg'),
  'rendering-conditional-render': (s) =>
    s.text.includes('&&') && s.text.includes('<'),
  'rendering-hoist-jsx': (s) =>
    s.hasComponentOrHookDecl() &&
    s.text.includes('const ') &&
    s.text.includes('<'),
  'rendering-hydration-mismatch-time': (s) =>
    (s.text.includes('Date') &&
      (s.check('newDate', () => HAS_NEW_DATE_RE.test(s.text)) ||
        s.text.includes('now'))) ||
    (s.text.includes('Math') && s.text.includes('random')) ||
    (s.text.includes('performance') && s.text.includes('now')) ||
    s.text.includes('randomUUID'),
  'rendering-hydration-no-flicker': (s) => s.hasAnyEffect(),
  'rendering-script-defer-async': (s) =>
    s.check('scriptTag', () => HAS_SCRIPT_TAG_RE.test(s.text)),
  'rendering-usetransition-loading': (s) => s.hasUseState(),
  'rerender-defer-reads-hook': (s) =>
    s.check('urlHook', () => HAS_URL_HOOK_RE.test(s.text)),
  'rerender-dependencies': (s) => s.hasAnyDepsHook(),
  'rerender-derived-state-from-hook': (s) =>
    s.check('continuousHook', () => HAS_CONTINUOUS_HOOK_RE.test(s.text)),
  'rerender-functional-setstate': (s) => s.hasUseState(),
  'rerender-lazy-ref-init': (s) => s.text.includes('useRef'),
  'rerender-lazy-state-init': (s) => s.hasUseState(),
  'rerender-memo-before-early-return': (s) => s.text.includes('useMemo'),
  'rerender-state-only-in-handlers': (s) => s.hasUseState(),
  'rerender-transitions-scroll': (s) => s.text.includes('addEventListener'),
  'server-after-nonblocking': (s) => s.text.includes('use server'),
  'server-auth-actions': (s) => s.text.includes('use server'),
  'server-cache-with-object-literal': (s) => s.text.includes('cache'),
  'server-dedup-props': (s) =>
    !s.text.includes('use client') && s.text.includes('<'),
  'server-fetch-without-revalidate': (s) =>
    PAGE_FILE_RE.test(s.basename()) || ROUTE_FILE_RE.test(s.basename()),
  'server-hoist-static-io': (s) =>
    s.filename.includes('pages/api') ||
    s.check('routeHandlerExport', () =>
      HAS_ROUTE_HANDLER_EXPORT_RE.test(s.text)
    ),
  'server-no-mutable-module-state': (s) => s.text.includes('use server'),
  'server-sequential-independent-await': (s) =>
    s.check('await', () => HAS_AWAIT_RE.test(s.text)),
  'use-lazy-motion': (s) =>
    s.text.includes('framer-motion') || s.text.includes('motion/react'),
  'zod-v4-no-deprecated-error-apis': (s) => s.text.includes('zod'),
  'zod-v4-no-deprecated-error-customization': (s) => s.text.includes('zod'),
  'zod-v4-no-deprecated-schema-apis': (s) => s.text.includes('zod'),
  'zod-v4-prefer-top-level-string-formats': (s) => s.text.includes('zod'),
};
