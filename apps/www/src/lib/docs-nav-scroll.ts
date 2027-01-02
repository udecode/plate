export const DOCS_NAV_SCROLL_KEY = 'docs-nav-scroll';

type DocsNavScrollState = {
  pathname: string;
  scrollTops: number[];
};

export function saveDocsNavScroll() {
  const scrollers = document.querySelectorAll<HTMLElement>(
    '[data-docs-nav] [data-docs-nav-scroll]'
  );
  const state: DocsNavScrollState = {
    pathname: location.pathname,
    scrollTops: [...scrollers].map((scroller) => scroller.scrollTop),
  };

  try {
    sessionStorage.setItem(DOCS_NAV_SCROLL_KEY, JSON.stringify(state));

    return true;
  } catch {
    return false;
  }
}

export function restoreDocsNavScroll(key: string): boolean {
  const readStoredState = (): DocsNavScrollState | null => {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? 'null');
    } catch {
      return null;
    }
  };

  const findLongestActiveLink = (nav: HTMLElement) =>
    [...nav.querySelectorAll<HTMLElement>('a[data-active="true"]')].sort(
      (a, b) =>
        (b.getAttribute('href') ?? '').length -
        (a.getAttribute('href') ?? '').length
    )[0];

  const nav = document.querySelector<HTMLElement>('[data-docs-nav]');
  const scrollers = nav
    ? [...nav.querySelectorAll<HTMLElement>('[data-docs-nav-scroll]')]
    : [];

  if (!nav || !scrollers[0]?.clientHeight) return false;

  const stored = readStoredState();

  if (
    stored?.pathname === location.pathname &&
    stored.scrollTops.length === scrollers.length
  ) {
    for (const [index, scroller] of scrollers.entries()) {
      scroller.scrollTop = stored.scrollTops[index];
    }

    return true;
  }

  const active =
    nav.querySelector<HTMLElement>('[aria-current="page"]') ??
    findLongestActiveLink(nav);

  if (!active) return false;

  for (const scroller of scrollers.toReversed()) {
    if (!scroller.contains(active)) continue;

    const scrollerRect = scroller.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();

    if (
      activeRect.top < scrollerRect.top ||
      activeRect.bottom > scrollerRect.bottom
    ) {
      scroller.scrollTop +=
        activeRect.top -
        scrollerRect.top -
        (scroller.clientHeight - activeRect.height) / 2;
    }
  }

  return true;
}

export const DOCS_NAV_SCROLL_RESTORE_SCRIPT = `(function () {
  if (!/^\\/(cn\\/)?docs(\\/|$)/.test(location.pathname)) return;
  var run = ${restoreDocsNavScroll.toString()};
  var done = false;
  var observer;
  var disconnect = function () {
    if (observer) observer.disconnect();
  };
  var restore = function () {
    if (done) return;
    if (run(${JSON.stringify(DOCS_NAV_SCROLL_KEY)})) {
      done = true;
      disconnect();
    }
  };
  observer = new MutationObserver(restore);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  restore();
  var scheduleStop = function () {
    restore();
    if (!done) setTimeout(disconnect, 5000);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleStop, { once: true });
  } else {
    scheduleStop();
  }
})()`;
