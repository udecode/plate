/** How long rows for paper stay once the page has the styles of a screen and no event said why. */
const WAIT = 500;

/**
 * Says when the page is for paper, and when it is for the screen again. The result says whether it is for paper now. Not
 * every way to print sends both events, and Firefox sends the last one while the page still has the styles of paper. A
 * preview that is open keeps them, so it is over once they are gone and either the last event came or nothing did for a
 * while.
 */
export function onPaper(
  win: Window,
  signal: AbortSignal,
  set: (isOn: boolean) => void
) {
  const paper = win.matchMedia('print');
  let isOn = paper.matches;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hear = ({ type }: { readonly type: string }) => {
    clearTimeout(timer);
    const isWaiting =
      !paper.matches && (type === 'beforeprint' || (isOn && type === 'change'));
    if (isWaiting) timer = setTimeout(hear, WAIT, { type: 'late' });
    const isNext = isWaiting || paper.matches;
    if (isNext !== isOn) set((isOn = isNext));
  };
  win.addEventListener('beforeprint', hear, { signal });
  win.addEventListener('afterprint', hear, { signal });
  paper.addEventListener('change', hear, { signal });
  return isOn;
}
