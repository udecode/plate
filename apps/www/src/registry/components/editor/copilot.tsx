'use client';

import {
  FootnotePlugin,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  pluginElementType,
  PLUGINS,
} from 'platejs';
import { CopilotPlugin } from 'platejs/ai/react';
import { useOptionalEditor, usePluginStore } from 'platejs/react';
import * as React from 'react';

import {
  aiVisibilityLens,
  DEFAULT_AI_MODEL_ID,
  getAIConfig,
  resolveAiGatewayModelId,
  setAIConfig,
} from './ai-config';

export function GhostText() {
  return <GhostTextContent />;
}

function renderGhostLeaf(node: NodeJSON & { text: string }): React.ReactNode {
  const leaf = node as Readonly<Record<string, unknown>> & { text: string };
  let content: React.ReactNode = leaf.text;

  if (leaf.code === true) {
    content = (
      <code className='rounded-md border border-border/40 bg-muted/60 px-[0.25em] py-[0.15em] font-mono [font-feature-settings:"liga"_0,"calt"_0] text-sm whitespace-pre-wrap [font-variant-ligatures:none]'>
        {content}
      </code>
    );
  }
  if (leaf.kbd === true) {
    content = (
      <kbd className="rounded border border-border bg-muted/60 px-1 py-0.5 font-mono text-[0.85em]">
        {content}
      </kbd>
    );
  }
  if (leaf.highlight === true) {
    content = <mark className="bg-muted/60 text-inherit">{content}</mark>;
  }
  if (leaf.script === 'sub') {
    content = <sub>{content}</sub>;
  } else if (leaf.script === 'sup') {
    content = <sup>{content}</sup>;
  }
  if (leaf.strikethrough === true) {
    content = <s>{content}</s>;
  }
  if (leaf.underline === true) {
    content = <u>{content}</u>;
  }
  if (leaf.italic === true) {
    content = <em>{content}</em>;
  }
  if (leaf.bold === true) {
    content = <strong>{content}</strong>;
  }

  return content;
}

function getGhostNodeBaseKey(node: NodeJSON): string {
  if (isTextNode(node)) {
    return `t:${node.text}`;
  }
  if (!isElementNode(node)) return 'other';

  const record = node as Readonly<Record<string, unknown>>;
  const detail =
    typeof record.url === 'string'
      ? record.url
      : typeof record.latex === 'string'
        ? record.latex
        : typeof record.value === 'string'
          ? record.value
          : typeof record.label === 'string'
            ? record.label
            : typeof record.ref === 'string'
              ? record.ref
              : typeof record.identifier === 'string'
                ? record.identifier
                : '';

  return `e:${node.type}:${detail}`;
}

function renderGhostNodes(
  nodes: readonly NodeJSON[],
  footnoteType = 'footnoteReference'
): React.ReactNode {
  const seen = new Map<string, number>();

  return nodes.map((node) => {
    const baseKey = getGhostNodeBaseKey(node);
    const count = seen.get(baseKey) ?? 0;

    seen.set(baseKey, count + 1);

    return (
      <React.Fragment key={`${baseKey}:${count}`}>
        {renderGhostNode(node, footnoteType)}
      </React.Fragment>
    );
  });
}

function renderGhostNode(
  node: NodeJSON,
  footnoteType = 'footnoteReference'
): React.ReactNode {
  if (isTextNode(node)) {
    return renderGhostLeaf(node);
  }

  if (!isElementNode(node)) return null;

  const record = node as Readonly<Record<string, unknown>>;

  if (node.type === PLUGINS.link || node.type === 'a') {
    return (
      <span className="underline decoration-current underline-offset-4">
        {renderGhostNodes(node.children, footnoteType)}
      </span>
    );
  }

  if (node.type === PLUGINS.inlineEquation) {
    const latex =
      typeof record.latex === 'string'
        ? record.latex
        : typeof record.texExpression === 'string'
          ? record.texExpression
          : '';

    return (
      <span className="inline-block rounded-sm bg-muted/60 px-1 font-mono text-[0.9em]">
        {latex}
      </span>
    );
  }

  if (node.type === PLUGINS.date) {
    const value =
      typeof record.value === 'string'
        ? record.value
        : typeof record.date === 'string'
          ? record.date
          : '';

    return (
      <span className="inline-block rounded-sm bg-muted/60 px-1">{value}</span>
    );
  }

  if (node.type === PLUGINS.mention) {
    const label =
      typeof record.label === 'string' && record.label.length > 0
        ? record.label
        : typeof record.ref === 'string'
          ? record.ref
          : '';

    return (
      <span className="inline-block rounded-md bg-muted/60 px-1.5 py-0.5 font-medium">
        @{label}
      </span>
    );
  }

  if (
    node.type === footnoteType ||
    node.type === 'footnoteReference' ||
    node.type === PLUGINS.footnote
  ) {
    const id =
      typeof record.ref === 'string'
        ? record.ref
        : typeof record.identifier === 'string'
          ? record.identifier
          : typeof record.label === 'string'
            ? record.label
            : '';

    return <sup className="font-mono text-[0.8em]">[{id}]</sup>;
  }

  if (node.type === 'field') {
    const label =
      typeof record.label === 'string'
        ? record.label
        : typeof record.name === 'string'
          ? record.name
          : '';

    return (
      <span className="inline-block rounded-sm bg-muted/60 px-1">{label}</span>
    );
  }

  return <span>{renderGhostNodes(node.children, footnoteType)}</span>;
}

function GhostTextContent() {
  const editor = useOptionalEditor();
  const suggestionNodes = usePluginStore(CopilotPlugin, (state) =>
    Array.isArray(state.suggestionNodes)
      ? (state.suggestionNodes as readonly NodeJSON[])
      : []
  );

  if (suggestionNodes.length === 0) return null;
  const footnoteType =
    editor &&
    hasPlugin(editor, FootnotePlugin) &&
    typeof pluginElementType(editor, FootnotePlugin) === 'string'
      ? pluginElementType(editor, FootnotePlugin)
      : 'footnoteReference';

  return (
    <span
      className="pointer-events-none text-muted-foreground/70"
      contentEditable={false}
      data-copilot-ghost=""
    >
      {renderGhostNodes(suggestionNodes, footnoteType)}
    </span>
  );
}

const COPILOT_SYSTEM_PROMPT = `You are an inline AI writing assistant. Predict and stream the immediate next continuation at the cursor.

The prompt wraps text before the cursor in <prefix>...</prefix> and optional following text in <suffix>...</suffix>.

Rules:
- Continue immediately after the end of <prefix> up to the next punctuation mark (., ,, ;, :, ?, or !).
- Maintain style, tone, and inline Markdown formatting (bold, italic, inline code, links, inline math) when appropriate.
- Do not repeat <prefix> or <suffix>, and never output <prefix> or <suffix> tags.
- CRITICAL: Stay in the same block on a single line. Never output newlines or block syntax (>, #, -, 1., \`\`\`).
- If no context is provided or no continuation makes sense, return an empty response without explanation.`;

export function parseCopilotRetryAfterMs(
  headerValue: string | null,
  now = Date.now()
) {
  const value = headerValue?.trim();

  if (!value) return null;

  const ms = /^\d+$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - now;

  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

type CopilotCooldownStorage = Pick<
  Storage,
  'getItem' | 'removeItem' | 'setItem'
>;

const getSessionStorage = () => {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
};

const createSilentCompletionResponse = () => Response.json({ text: '' });

export function createCopilotRateLimitController({
  baseBackoffMs = 30_000,
  maxBackoffMs = 300_000,
  minRetryAfterMs = 5000,
  now = () => Date.now(),
  storage,
  storageKey = 'copilot:cooldown',
}: {
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  minRetryAfterMs?: number;
  now?: () => number;
  storage?: CopilotCooldownStorage | null;
  storageKey?: string;
} = {}) {
  let blockedUntil = 0;
  let consecutiveBackoffs = 0;

  const resolveStorage = () =>
    storage === undefined ? getSessionStorage() : storage;

  const readBlockedUntil = () => {
    try {
      const stored = Number(resolveStorage()?.getItem(storageKey) ?? 0);

      return Number.isFinite(stored)
        ? Math.max(blockedUntil, stored)
        : blockedUntil;
    } catch {
      return blockedUntil;
    }
  };

  const writeBlockedUntil = (value: number) => {
    blockedUntil = value;

    try {
      if (value > 0) {
        resolveStorage()?.setItem(storageKey, String(value));
      } else {
        resolveStorage()?.removeItem(storageKey);
      }
    } catch {
      // Restricted storage still keeps the in-memory cooldown.
    }
  };

  const isCoolingDown = () => now() < readBlockedUntil();

  const recordRateLimit = (response: Pick<Response, 'headers'>) => {
    consecutiveBackoffs += 1;

    const retryAfterMs = parseCopilotRetryAfterMs(
      response.headers.get('Retry-After'),
      now()
    );
    const delayMs =
      retryAfterMs === null
        ? Math.min(maxBackoffMs, baseBackoffMs * 2 ** (consecutiveBackoffs - 1))
        : Math.min(maxBackoffMs, Math.max(minRetryAfterMs, retryAfterMs));

    writeBlockedUntil(now() + delayMs);

    return delayMs;
  };

  const recordSuccess = () => {
    consecutiveBackoffs = 0;
    writeBlockedUntil(0);
  };

  return {
    isCoolingDown,
    recordRateLimit,
    recordSuccess,
    reset: recordSuccess,
    wrapFetch:
      (baseFetch?: typeof fetch) =>
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (getAIConfig().copilotEnabled === false || isCoolingDown()) {
          return createSilentCompletionResponse();
        }

        const response = await (baseFetch ?? globalThis.fetch)(input, init);

        if (
          response.status === 400 ||
          response.status === 429 ||
          response.status === 503
        ) {
          if (
            response.status === 400 &&
            getAIConfig().model !== DEFAULT_AI_MODEL_ID
          ) {
            const errText = await response
              .clone()
              .text()
              .catch(() => '');

            if (/not allowed|model/i.test(errText)) {
              setAIConfig({ model: DEFAULT_AI_MODEL_ID });
            }
          }
          recordRateLimit(response);
          void response.body?.cancel().catch(() => {});

          return createSilentCompletionResponse();
        }
        if (response.ok) recordSuccess();

        return response;
      },
  };
}

const copilotRateLimit = createCopilotRateLimitController();

export const CopilotKit = [
  CopilotPlugin.configure({
    initialState: {
      completeOptions: {
        api: '/api/ai/copilot',
        body: () => {
          const { apiKey, model } = getAIConfig();

          return {
            ...(apiKey ? { apiKey } : {}),
            model: resolveAiGatewayModelId(model),
            system: COPILOT_SYSTEM_PROMPT,
          };
        },
        fetch: copilotRateLimit.wrapFetch(),
      },
      debounceDelay: 500,
      lens: aiVisibilityLens,
      renderGhostText: GhostText,
    },
    shortcuts: {
      accept: {
        keys: 'tab',
        priority: 100,
      },
      acceptNextWord: {
        keys: 'mod+right',
      },
      reject: {
        keys: 'escape',
      },
      triggerSuggestion: {
        keys: 'ctrl+space',
      },
    },
  }),
];
