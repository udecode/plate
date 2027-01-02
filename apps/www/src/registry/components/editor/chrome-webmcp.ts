'use client';

import {
  type AgentAction,
  createAgent,
  registerTools,
} from '@ui-sdk/react/agent';
import * as React from 'react';

export type ChromeWebMCPAllow = (
  step: AgentAction,
  context: { signal: AbortSignal }
) => boolean | Promise<boolean>;

export type ChromeWebMCPOptions = Readonly<{
  allow: ChromeWebMCPAllow;
  enabled?: boolean;
  timeout?: number;
}>;

let sharedAgent: ReturnType<typeof createAgent> | null = null;

/**
 * Returns the page-wide UI SDK agent singleton. Call before or during initial
 * render so the observer captures `@ui-sdk/react` primitives as they mount.
 */
export function getChromeWebMCPAgent(options?: { timeout?: number }) {
  if (!sharedAgent) {
    sharedAgent = createAgent(options);
  }

  return sharedAgent;
}

/**
 * Registers `@ui-sdk/react`'s page chrome tools (`snapshot`, `query`, `act`)
 * on `document.modelContext` beside Plate's `registerEditorTools` document
 * tools. `allow` is required and gates every browser-agent step.
 */
export function registerChromeWebMCP(options: ChromeWebMCPOptions) {
  const agent = getChromeWebMCPAgent(
    options.timeout === undefined ? undefined : { timeout: options.timeout }
  );

  return registerTools(agent, { allow: options.allow });
}

/**
 * Opt-in hook that installs the UI SDK observer on initial render and
 * registers `@ui-sdk/react`'s WebMCP chrome tools (`snapshot`, `query`, `act`)
 * on `document.modelContext`.
 */
export function useChromeWebMCP({
  allow,
  enabled = true,
  timeout,
}: ChromeWebMCPOptions) {
  const allowRef = React.useRef(allow);

  React.useLayoutEffect(() => {
    allowRef.current = allow;
  });

  if (enabled && typeof window !== 'undefined') {
    getChromeWebMCPAgent(timeout === undefined ? undefined : { timeout });
  }

  React.useEffect(() => {
    if (!enabled) return undefined;

    return registerChromeWebMCP({
      allow: (step, context) => allowRef.current(step, context),
      timeout,
    });
  }, [enabled, timeout]);
}
