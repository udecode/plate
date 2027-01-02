import type { HistoryCoordinator, HistoryRevealHandler } from './coordinator';

/** The part of a coordinator that tells when an editor is there. */
export type HistoryAttachmentTarget = Pick<
  HistoryCoordinator,
  'getActiveKey' | 'getRetainedKeys' | 'matchesEditorId' | 'subscribe'
>;
interface WaitOptions {
  readonly signal?: AbortSignal | undefined;
  /** Eight seconds when omitted. */
  readonly timeoutMs?: number | undefined;
}

/**
 * Waits until an editor with kept undo steps is on the page again. False when its steps are gone, or when it takes too
 * long.
 */
export function waitForHistoryCoordinatorAttachment(
  coordinator: HistoryAttachmentTarget,
  key: string,
  { signal, timeoutMs = 8000 }: WaitOptions = {}
): Promise<boolean> {
  const read = () => {
    if (
      coordinator.getActiveKey() === key ||
      coordinator.matchesEditorId(key)
    ) {
      return true;
    }
    return signal?.aborted || !coordinator.getRetainedKeys().includes(key)
      ? false
      : null;
  };
  const known = read();
  if (known !== null) return Promise.resolve(known);
  return new Promise((resolve) => {
    const finish = (isThere: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', check);
      stop();
      resolve(isThere);
    };
    const check = () => {
      const now = read();
      if (now !== null) finish(now);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const stop = coordinator.subscribe(check);
    signal?.addEventListener('abort', check);
  });
}
/** For `ensureMounted`: waits for the editor when its document is open, and opens the document otherwise. */
export const createCrossPageRevealHandler =
  ({
    coordinator,
    currentDocumentId,
    navigateToDocument,
    ...options
  }: Readonly<{
    coordinator: HistoryAttachmentTarget;
    currentDocumentId: string | undefined;
    navigateToDocument: (documentId: string) => void;
  }> &
    WaitOptions): HistoryRevealHandler =>
  (key) => {
    if (currentDocumentId === key) {
      return waitForHistoryCoordinatorAttachment(coordinator, key, options);
    }
    navigateToDocument(key);
    return 'revealed';
  };
