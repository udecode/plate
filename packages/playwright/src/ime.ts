import type { Page } from '@playwright/test';

import {
  dispatchPreeditEvents,
  isPreeditEngine,
  PREEDIT_EVENT_ORDER,
} from './ime-preedit';
import {
  commitSyntheticCompositionText,
  type CompositionSurface,
  startSyntheticComposition,
  updateSyntheticComposition,
} from './ime-synthetic';

export {
  commitSyntheticCompositionText,
  dispatchSyntheticCompositionEvent,
  enableCompositionKeyEvents,
  startSyntheticComposition,
  updateSyntheticComposition,
} from './ime-synthetic';

export const composeText = async (
  page: Page,
  surface: CompositionSurface,
  steps: readonly string[],
  committedText: string,
  {
    beforeCommit,
    transport = 'native',
  }: {
    beforeCommit?: () => Promise<void>;
    transport?: 'native' | 'preedit' | 'synthetic';
  } = {}
) => {
  const browserName = page.context().browser()?.browserType().name();

  if (transport === 'preedit') {
    if (!isPreeditEngine(browserName)) {
      throw new Error(`No preedit event order for ${browserName}`);
    }
    const order = PREEDIT_EVENT_ORDER[browserName];

    for (const [index, text] of steps.entries()) {
      await dispatchPreeditEvents(surface, {
        events: order.step,
        start: index === 0,
        text,
      });
    }
    await beforeCommit?.();
    await dispatchPreeditEvents(surface, {
      events: order.commit,
      start: steps.length === 0,
      text: committedText,
    });

    return;
  }
  if (browserName !== 'chromium' || transport === 'synthetic') {
    await startSyntheticComposition(surface, steps[0] ?? '');

    for (const text of steps) {
      await updateSyntheticComposition(surface, text);
    }

    await beforeCommit?.();
    await commitSyntheticCompositionText(surface, committedText);

    return;
  }

  const client = await page.context().newCDPSession(page);

  try {
    for (const text of steps) {
      await client.send('Input.imeSetComposition', {
        selectionStart: text.length,
        selectionEnd: text.length,
        text,
      });
    }

    await beforeCommit?.();
    await client.send('Input.insertText', {
      text: committedText,
    });
  } finally {
    await client.detach().catch(() => {});
  }
};

export const composeTextDirect = async (page: Page, committedText: string) => {
  await page.keyboard.insertText(committedText);
};
