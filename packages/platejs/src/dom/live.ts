/**
 * Asks what to say each time that `on` changes and then rests for `wait` milliseconds. It stands in an element behind the
 * view that nobody sees, and null leaves the last words there. Nobody hears a hidden page, or an editor without the focus,
 * which another editor in it can have. The result stops it.
 */
export function speakFrom(
  host: HTMLElement,
  on: { subscribe(listener: () => void): () => void },
  wait: number,
  say: (isHeard: boolean) => string | null
) {
  const page = host.ownerDocument;
  const live = page.createElement('div');
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');
  live.style.cssText =
    'position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
  host.after(live);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    const { activeElement } = host.getRootNode() as Document | ShadowRoot;
    const text = say(
      page.visibilityState === 'visible' &&
        activeElement?.closest('[data-editor="true"]') === host
    );
    if (text === null) return;
    // The same words again would be no change.
    if (live.textContent === text) live.textContent = '';
    live.textContent = text;
  };
  const stop = on.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(look, wait);
  });
  return () => {
    clearTimeout(timer);
    stop();
    live.remove();
  };
}
