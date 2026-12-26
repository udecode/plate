import { readEditorNodePath } from './dom-eval-helpers';
import { createNativeTraceAnomalyDetector } from './native-event-trace-anomalies';
import { createNativeTraceDomTools } from './native-event-trace-dom';
import { composePageEvaluator } from './page-evaluator';
import type {
  BrowserNativeEventTraceAnomaly,
  BrowserNativeEventTraceEntry,
  BrowserNativeEventTraceOptions,
  BrowserNativeEventTraceSnapshot,
  BrowserNativeEventTraceTextNodeSnapshot,
  BrowserNativeEventTraceType,
  EditorRoot,
} from './types';

const NATIVE_EVENT_TRACE_KEY = '__EDITOR_BROWSER_NATIVE_EVENT_TRACE__';

type NativeTraceInstallArg = {
  key: string;
  options: BrowserNativeEventTraceOptions;
};

type NativeTraceDeps = {
  createAnomalies: typeof createNativeTraceAnomalyDetector;
  createDom: typeof createNativeTraceDomTools;
  readPath: typeof readEditorNodePath;
};

function executeInstallNativeEventTrace(
  deps: NativeTraceDeps,
  element: HTMLElement,
  { key, options: innerOptions }: NativeTraceInstallArg
): void {
  const previous = (element as Record<string, any>)[key] as
    | { stop?: () => void }
    | undefined;
  previous?.stop?.();

  const innerMaxEntries = innerOptions.maxEntries ?? 100;
  const enabledEvents = new Set<BrowserNativeEventTraceType>(
    innerOptions.events ?? [
      'selectionchange',
      'beforeinput',
      'input',
      'compositionstart',
      'compositionupdate',
      'compositionend',
    ]
  );
  const entries: BrowserNativeEventTraceEntry[] = [];
  const anomalies: BrowserNativeEventTraceAnomaly[] = [];
  let beforeInputTextNodes: BrowserNativeEventTraceTextNodeSnapshot[] | null =
    null;
  let lastSeq = 0;

  const dom = deps.createDom(element, deps.readPath);
  const anomalyDetector = deps.createAnomalies(anomalies);

  const pushEntry = (entry: BrowserNativeEventTraceEntry) => {
    lastSeq += 1;
    entry.seq = lastSeq;
    entries.push(entry);
    if (entries.length > innerMaxEntries) {
      entries.splice(0, entries.length - innerMaxEntries);
    }
  };

  const record = (event: Event) => {
    const type = event.type as BrowserNativeEventTraceType;
    if (!enabledEvents.has(type)) return;

    const inputEvent =
      event instanceof InputEvent ? event : (null as InputEvent | null);
    const compositionEvent =
      event instanceof CompositionEvent
        ? event
        : (null as CompositionEvent | null);
    const keyboardEvent =
      event instanceof KeyboardEvent ? event : (null as KeyboardEvent | null);
    const pointerEvent =
      event instanceof PointerEvent ? event : (null as PointerEvent | null);

    if (type === 'beforeinput') {
      beforeInputTextNodes = dom.snapshotTextNodes();
    }

    const entry: BrowserNativeEventTraceEntry = {
      cancelable: event.cancelable,
      clientX: pointerEvent?.clientX ?? null,
      clientY: pointerEvent?.clientY ?? null,
      data: inputEvent?.data ?? compositionEvent?.data ?? null,
      domDelta:
        type === 'input'
          ? dom.diffTextNodes(beforeInputTextNodes, dom.snapshotTextNodes())
          : null,
      inputType: inputEvent?.inputType ?? null,
      isComposing:
        inputEvent?.isComposing ?? keyboardEvent?.isComposing ?? null,
      isTrusted: event.isTrusted,
      key: keyboardEvent?.key ?? null,
      keyCode: keyboardEvent?.keyCode ?? null,
      selection: dom.takeSelection(),
      seq: 0,
      targetRanges: inputEvent ? dom.takeTargetRanges(inputEvent) : [],
      timestamp: Date.now(),
      type,
    };

    anomalyDetector.observe(entry);
    pushEntry(entry);
  };

  const eventTypes: BrowserNativeEventTraceType[] = [
    'keydown',
    'beforeinput',
    'input',
    'compositionstart',
    'compositionupdate',
    'compositionend',
  ];

  eventTypes.forEach((type) => {
    element.addEventListener(type, record, { capture: true });
  });
  dom.ownerDocument.addEventListener('selectionchange', record);
  // Touches on toolbars outside the editor still belong to touch proof.
  dom.ownerDocument.addEventListener('pointerdown', record, { capture: true });

  (element as Record<string, any>)[key] = {
    anomalies,
    entries,
    reset() {
      entries.length = 0;
      anomalies.length = 0;
      beforeInputTextNodes = null;
      anomalyDetector.reset();
    },
    stop() {
      eventTypes.forEach((type) => {
        element.removeEventListener(type, record, { capture: true });
      });
      dom.ownerDocument.removeEventListener('selectionchange', record);
      dom.ownerDocument.removeEventListener('pointerdown', record, {
        capture: true,
      });
    },
  };
}

const installNativeEventTrace = composePageEvaluator<
  NativeTraceDeps,
  [HTMLElement, NativeTraceInstallArg],
  void
>(
  'installNativeEventTrace',
  {
    createAnomalies: createNativeTraceAnomalyDetector,
    createDom: createNativeTraceDomTools,
    readPath: readEditorNodePath,
  },
  executeInstallNativeEventTrace
);

/** Start native event tracing for a editor browser root. */
export const startBrowserNativeEventTrace = async (
  root: EditorRoot,
  options: BrowserNativeEventTraceOptions = {}
) => {
  const maxEntries = options.maxEntries ?? 100;
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
    throw new TypeError('maxEntries must be a positive integer.');
  }
  await root.evaluate(installNativeEventTrace, {
    key: NATIVE_EVENT_TRACE_KEY,
    options: { ...options, maxEntries },
  });
};

/** Clear the current native event trace for a editor browser root. */
export const resetBrowserNativeEventTrace = async (root: EditorRoot) => {
  await root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      (element as Record<string, any>)[key]?.reset?.();
    },
    { key: NATIVE_EVENT_TRACE_KEY }
  );
};

/** Stop native event tracing for a editor browser root. */
export const stopBrowserNativeEventTrace = async (root: EditorRoot) => {
  await root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      (element as Record<string, any>)[key]?.stop?.();
      delete (element as Record<string, any>)[key];
    },
    { key: NATIVE_EVENT_TRACE_KEY }
  );
};

/** Read only the newest trace entry's `seq`, or 0 before any entry. */
export const readBrowserNativeEventTraceSeq = async (root: EditorRoot) =>
  root.evaluate(
    (element: HTMLElement, { key }: { key: string }) =>
      ((element as Record<string, any>)[key]?.entries?.at(-1)?.seq as
        | number
        | undefined) ?? 0,
    { key: NATIVE_EVENT_TRACE_KEY }
  );

/** Read the native event trace captured for a editor browser root. */
export const takeBrowserNativeEventTrace = async (
  root: EditorRoot
): Promise<BrowserNativeEventTraceSnapshot> =>
  root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      const trace = (element as Record<string, any>)[key];
      return {
        anomalies:
          trace?.anomalies?.map((anomaly: BrowserNativeEventTraceAnomaly) => ({
            ...anomaly,
          })) ?? [],
        entries:
          trace?.entries?.map((entry: BrowserNativeEventTraceEntry) => ({
            ...entry,
            domDelta: entry.domDelta
              ? {
                  textNodes: entry.domDelta.textNodes.map((node) => ({
                    after: node.after ? { ...node.after } : null,
                    before: node.before ? { ...node.before } : null,
                    type: node.type,
                  })),
                }
              : null,
            selection: {
              ...entry.selection,
              anchor: entry.selection.anchor
                ? { ...entry.selection.anchor }
                : null,
              focus: entry.selection.focus
                ? { ...entry.selection.focus }
                : null,
            },
            targetRanges: entry.targetRanges.map((range) => ({
              ...range,
              end: { ...range.end },
              rects: range.rects.map((rect) => ({ ...rect })),
              start: { ...range.start },
            })),
          })) ?? [],
      } satisfies BrowserNativeEventTraceSnapshot;
    },
    { key: NATIVE_EVENT_TRACE_KEY }
  );
