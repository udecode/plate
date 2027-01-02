/** How long rows for paper stay before the page is asked again whether it has the styles of paper. */
const WAIT = 500;

/**
 * Says when the page is for paper, and when it is for the screen again. The result says whether it is for paper now. Not
 * every way to print sends both events, and Firefox sends the last one while the page still has the styles of paper. A
 * preview that is open keeps them, so it is over once they are gone and either the last event came or nothing did for a
 * while.
 */
export function onPaper(
  win: Pick<Window, 'addEventListener' | 'matchMedia'>,
  signal: AbortSignal,
  set: (isOn: boolean) => void
) {
  const paper = win.matchMedia('print');
  let isOn = paper.matches;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hear = ({ type }: { readonly type: string }) => {
    clearTimeout(timer);
    const isNext =
      paper.matches || type === 'beforeprint' || (isOn && type === 'change');
    // Firefox does not say that the styles went when they were there for less than a frame.
    if (isNext) timer = setTimeout(hear, WAIT, { type: 'late' });
    if (isNext !== isOn) set((isOn = isNext));
  };
  win.addEventListener('beforeprint', hear, { signal });
  win.addEventListener('afterprint', hear, { signal });
  paper.addEventListener('change', hear, { signal });
  return isOn;
}
