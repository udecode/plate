import { type Editor, getViewPresentation } from '../../facade';

type OverlayFreezeRecord = {
  active: boolean;
  listeners: Set<() => void>;
};

const OVERLAY_FREEZE_RECORDS = new WeakMap<object, OverlayFreezeRecord>();

export const isInkDrawOverlayActive = (editor: Editor): boolean =>
  OVERLAY_FREEZE_RECORDS.get(getViewPresentation(editor))?.active ?? false;

export const setInkDrawOverlayActive = (
  editor: Editor,
  active: boolean
): void => {
  const presentation = getViewPresentation(editor);
  let record = OVERLAY_FREEZE_RECORDS.get(presentation);

  if (!record) {
    if (!active) return;
    record = { active: false, listeners: new Set() };
    OVERLAY_FREEZE_RECORDS.set(presentation, record);
  }
  if (record.active === active) return;
  record.active = active;
  for (const listener of record.listeners) {
    listener();
  }
};

export const subscribeInkDrawOverlayActive = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const presentation = getViewPresentation(editor);
  let record = OVERLAY_FREEZE_RECORDS.get(presentation);

  if (!record) {
    record = { active: false, listeners: new Set() };
    OVERLAY_FREEZE_RECORDS.set(presentation, record);
  }
  record.listeners.add(listener);

  return () => {
    record.listeners.delete(listener);
  };
};
