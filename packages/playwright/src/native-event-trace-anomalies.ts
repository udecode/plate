import type {
  BrowserNativeEventTraceAnomaly,
  BrowserNativeEventTraceEntry,
} from './types';

// Self-contained factory embedded into startBrowserNativeEventTrace; keep all
// helpers inside so Playwright serializes it with zero external closures.
export function createNativeTraceAnomalyDetector(
  anomalies: BrowserNativeEventTraceAnomaly[]
) {
  let lastBeforeInput: BrowserNativeEventTraceEntry | null = null;
  let lastComposition: BrowserNativeEventTraceEntry | null = null;

  const addAnomaly = (
    type: BrowserNativeEventTraceAnomaly['type'],
    detail: string
  ) => {
    anomalies.push({ detail, type });
  };

  const detectInputAnomalies = (entry: BrowserNativeEventTraceEntry) => {
    if (!lastBeforeInput || entry.timestamp - lastBeforeInput.timestamp > 100) {
      addAnomaly(
        'missing-beforeinput',
        `inputType=${entry.inputType ?? 'unknown'}`
      );
      return;
    }

    if (
      lastBeforeInput.inputType &&
      entry.inputType &&
      lastBeforeInput.inputType !== entry.inputType
    ) {
      addAnomaly(
        'inputtype-mismatch',
        `${lastBeforeInput.inputType} -> ${entry.inputType}`
      );
    }

    if (
      lastBeforeInput.data &&
      entry.data &&
      !lastBeforeInput.data.includes(entry.data) &&
      !entry.data.includes(lastBeforeInput.data)
    ) {
      addAnomaly(
        'data-content-mismatch',
        `beforeinput="${lastBeforeInput.data}" input="${entry.data}"`
      );
    }

    const beforeAnchor = lastBeforeInput.selection.anchor;
    const inputAnchor = entry.selection.anchor;

    if (beforeAnchor?.path && inputAnchor?.path) {
      if (beforeAnchor.path !== inputAnchor.path) {
        addAnomaly(
          'parent-mismatch',
          `${beforeAnchor.path} -> ${inputAnchor.path}`
        );
      } else if (
        lastBeforeInput.inputType?.startsWith('insert') &&
        lastBeforeInput.data &&
        lastBeforeInput.selection.anchorOffset != null &&
        entry.selection.anchorOffset != null
      ) {
        const expected =
          lastBeforeInput.selection.anchorOffset + lastBeforeInput.data.length;
        const delta = Math.abs(entry.selection.anchorOffset - expected);

        if (delta > 4) {
          addAnomaly(
            'selection-jump',
            `expected offset ${expected}, got ${entry.selection.anchorOffset}`
          );
        }
      }
    }

    if (
      beforeAnchor?.nodeName &&
      inputAnchor?.nodeName &&
      beforeAnchor.nodeName !== inputAnchor.nodeName
    ) {
      addAnomaly(
        'node-type-change',
        `${beforeAnchor.nodeName} -> ${inputAnchor.nodeName}`
      );
    }

    if (entry.domDelta?.textNodes.some((node) => node.type === 'added')) {
      addAnomaly('sibling-created', 'input created a new text node');
    }
  };

  const detectCompositionAnomalies = (entry: BrowserNativeEventTraceEntry) => {
    if (
      lastComposition?.data &&
      entry.data &&
      !lastComposition.data.includes(entry.data) &&
      !entry.data.includes(lastComposition.data)
    ) {
      addAnomaly(
        'composition-mismatch',
        `composition="${lastComposition.data}" event="${entry.data}"`
      );
    }
  };

  const observe = (entry: BrowserNativeEventTraceEntry) => {
    if (entry.type === 'input') {
      detectInputAnomalies(entry);
    } else if (entry.type === 'beforeinput') {
      lastBeforeInput = entry;
    } else if (entry.type.startsWith('composition')) {
      detectCompositionAnomalies(entry);
      lastComposition = entry;
    }
  };

  const reset = () => {
    lastBeforeInput = null;
    lastComposition = null;
  };

  return {
    observe,
    reset,
  };
}
