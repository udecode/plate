const PAPER_COPY = 'editor-paper-copy';

/**
 * Says that a copy of the page is made for paper, or that it is gone. Whatever
 * draws over the page and only draws what is near the screen draws all of it
 * before this returns, so that the copy has it.
 */
export const announcePaperCopy = (page: Window, isOn: boolean): void => {
  page.dispatchEvent(new CustomEvent(PAPER_COPY, { detail: isOn }));
};

/** Hears of each copy of the page for paper. Returns what stops it. */
export const onPaperCopy = (
  page: Window,
  hear: (isOn: boolean) => void
): (() => void) => {
  const listener = (event: Event) => hear((event as CustomEvent).detail);
  page.addEventListener(PAPER_COPY, listener);
  return () => page.removeEventListener(PAPER_COPY, listener);
};
