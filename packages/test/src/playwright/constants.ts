export const READY_TIMEOUT_MS = 20_000;

const FAST_POLL_INTERVAL_TEMPLATE = [5, 10, 20, 40, 80, 150] as const;

// Playwright's pollAgainstDeadline mutates intervals via .pop()/.shift(), so
// every poll/toPass call needs a fresh array to avoid falling back to 1000ms.
export const getFastPollIntervals = (): number[] => [
  ...FAST_POLL_INTERVAL_TEMPLATE,
];

export const FAST_POLL_OPTIONS: { readonly intervals: number[] } = {
  get intervals() {
    return getFastPollIntervals();
  },
};

export { BROWSER_HANDLE_KEY } from 'platejs/testing';
