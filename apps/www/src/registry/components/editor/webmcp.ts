'use client';

import {
  type Experimental_WebMCPModelContext,
  type Experimental_WebMCPTool,
  type MCPClient,
  createMCPClient,
  Experimental_WebMCPTransport,
} from '@ai-sdk/mcp';
import type { EditorAgent, WebMCPProducerContext } from 'platejs/ai';
import { type UseWebMCPOptions, useWebMCP } from 'platejs/ai/react';
import * as React from 'react';

/**
 * A WebMCP model context that lives in page memory: editor tools register on
 * it like on the browser's, and an in-app agent lists and calls them through
 * `Experimental_WebMCPTransport`.
 */
export type MemoryModelContext = WebMCPProducerContext &
  Experimental_WebMCPModelContext;

type ToolExecute = (
  input: Readonly<Record<string, unknown>>,
  ctx?: Readonly<{ signal?: AbortSignal }>
) => Promise<unknown>;

const ANNOTATION_HINTS = [
  'consequentialHint',
  'debugging',
  'readOnlyHint',
  'untrustedContentHint',
] as const;

const pickAnnotations = (
  annotations: Readonly<Record<string, unknown>> | undefined
): Experimental_WebMCPTool['annotations'] => {
  if (!annotations) return undefined;

  const picked: NonNullable<Experimental_WebMCPTool['annotations']> = {};

  for (const hint of ANNOTATION_HINTS) {
    const value = annotations[hint];

    if (typeof value === 'boolean') picked[hint] = value;
  }

  return picked;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Creates an in-memory WebMCP model context. A name registers once until its
 * signal aborts, a listed tool goes stale when its registration ends, and a
 * handler that throws rejects with an `OperationError`, which the transport
 * returns to the model as a tool error.
 */
export const createMemoryModelContext = (
  explicitOrigin?: string
): MemoryModelContext => {
  // Resolve lazily on the client so an SSR-created instance does not freeze
  // `origin: 'memory:'` after hydration, while keeping one stable source object.
  let cachedOrigin = explicitOrigin;
  let cachedSource: Readonly<{ origin: string }> | undefined;
  const resolveOriginAndSource = () => {
    const origin =
      cachedOrigin ??
      (typeof location === 'undefined' ? 'memory:' : location.origin);

    if (cachedOrigin === undefined && typeof location !== 'undefined') {
      cachedOrigin = origin;
    }
    if (!cachedSource || cachedSource.origin !== origin) {
      cachedSource = Object.freeze({ origin });
    }

    return { origin, source: cachedSource };
  };
  const registrations = new Map<
    string,
    Readonly<{ execute: ToolExecute; tool: Experimental_WebMCPTool }>
  >();

  return {
    executeTool: async (tool, input, options) => {
      const registration = registrations.get(tool.name);

      if (registration?.tool !== tool) {
        throw new DOMException(
          `The tool "${tool.name}" is no longer registered.`,
          'NotFoundError'
        );
      }

      options?.signal?.throwIfAborted();

      let result: unknown;

      try {
        result = await registration.execute(
          isRecord(input) ? input : {},
          options?.signal ? { signal: options.signal } : undefined
        );
      } catch (error) {
        throw new DOMException(
          error instanceof Error ? error.message : 'The tool failed.',
          'OperationError'
        );
      }

      return JSON.stringify(result ?? null);
    },
    getTools: () =>
      Promise.resolve([...registrations.values()].map(({ tool }) => tool)),
    registerTool: (tool, options) => {
      const signal = options?.signal;

      if (signal?.aborted) return;
      if (registrations.has(tool.name)) {
        throw new DOMException(
          `A tool named "${tool.name}" is already registered.`,
          'InvalidStateError'
        );
      }

      const { origin, source } = resolveOriginAndSource();
      const registration = Object.freeze({
        execute: tool.execute,
        tool: {
          annotations: pickAnnotations(tool.annotations),
          description: tool.description,
          inputSchema: { ...tool.inputSchema },
          name: tool.name,
          origin,
          source,
          ...(tool.title !== undefined ? { title: tool.title } : {}),
        },
      });

      registrations.set(tool.name, registration);
      signal?.addEventListener(
        'abort',
        () => {
          if (registrations.get(tool.name) === registration) {
            registrations.delete(tool.name);
          }
        },
        { once: true }
      );
    },
  };
};

const denyAllBrowserTools: UseWebMCPOptions['allow'] = () => false;

/** Options for mounting in-memory and opt-in browser WebMCP registrations. */
export type UseWebMCPToolsOptions = Readonly<{
  allow: UseWebMCPOptions['allow'];
  browser?:
    | false
    | Readonly<{
        allow: UseWebMCPOptions['allow'];
        enabled?: boolean;
        exposedTo?: UseWebMCPOptions['exposedTo'];
        onError?: UseWebMCPOptions['onError'];
      }>;
  enabled?: boolean;
  onError?: UseWebMCPOptions['onError'];
}>;

/**
 * Registers `agent`'s tools on an in-memory WebMCP context for in-app chat,
 * and registers on the browser's `modelContext` only when `browser` is
 * explicitly provided with its own `allow` policy. `getClient` opens one MCP
 * client over the in-memory context and closes it on unmount.
 */
export function useWebMCPTools(
  agent: EditorAgent | null | undefined,
  options: UseWebMCPToolsOptions
) {
  const [memory] = React.useState(() => createMemoryModelContext());
  const clientRef = React.useRef<Promise<MCPClient> | null>(null);
  const { allow, browser = false, enabled, onError } = options;
  const browserOptions = browser || undefined;
  const browserEnabled =
    Boolean(browserOptions) &&
    (enabled ?? true) &&
    (browserOptions?.enabled ?? true);

  useWebMCP(agent, {
    allow,
    ...(enabled !== undefined ? { enabled } : {}),
    modelContext: memory,
    ...(onError !== undefined ? { onError } : {}),
  });
  useWebMCP(agent, {
    allow: browserOptions?.allow ?? denyAllBrowserTools,
    enabled: browserEnabled,
    ...(browserOptions?.exposedTo !== undefined
      ? { exposedTo: browserOptions.exposedTo }
      : {}),
    ...(browserOptions?.onError !== undefined
      ? { onError: browserOptions.onError }
      : onError !== undefined
        ? { onError }
        : {}),
  });

  React.useEffect(
    () => () => {
      const client = clientRef.current;

      clientRef.current = null;
      void client?.then((opened) => opened.close()).catch(() => {});
    },
    []
  );

  const getClient = React.useCallback(() => {
    if (!clientRef.current) {
      const opening = createMCPClient({
        transport: new Experimental_WebMCPTransport({ modelContext: memory }),
      });

      clientRef.current = opening;
      opening.catch(() => {
        if (clientRef.current === opening) clientRef.current = null;
      });
    }

    return clientRef.current;
  }, [memory]);

  return { getClient, modelContext: memory };
}
