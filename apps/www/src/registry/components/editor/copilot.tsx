'use client';

import { type Descendant, ElementApi, PLUGINS, TextApi } from 'platejs';
import { CopilotPlugin } from 'platejs/ai/react';
import { useEditor, useElement, usePluginStore } from 'platejs/react';
import * as React from 'react';

import { aiVisibilityFilter, getAIConfig } from './ai-config';

export function GhostText() {
  const editor = useEditor();
  const element = useElement();

  const isSuggested = usePluginStore(
    CopilotPlugin,
    'isSuggested',
    editor.key(element)
  );

  if (!isSuggested) return null;

  return <GhostTextContent />;
}

function renderGhostLeaf(node: Descendant & { text: string }): React.ReactNode {
  const leaf = node as Readonly<Record<string, unknown>> & { text: string };
  let content: React.ReactNode = leaf.text;

  if (leaf.code === true) {
    content = (
      <code className="rounded-md bg-muted/60 px-[0.3em] py-[0.2em] font-mono text-[0.9em]">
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

function getGhostNodeBaseKey(node: Descendant): string {
  if (TextApi.isText(node)) {
    return `t:${node.text}`;
  }
  if (!ElementApi.isElement(node)) return 'other';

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
            : typeof record.identifier === 'string'
              ? record.identifier
              : '';

  return `e:${node.type}:${detail}`;
}

function renderGhostNodes(nodes: readonly Descendant[]): React.ReactNode {
  const seen = new Map<string, number>();

  return nodes.map((node) => {
    const baseKey = getGhostNodeBaseKey(node);
    const count = seen.get(baseKey) ?? 0;

    seen.set(baseKey, count + 1);

    return (
      <React.Fragment key={`${baseKey}:${count}`}>
        {renderGhostNode(node)}
      </React.Fragment>
    );
  });
}

function renderGhostNode(node: Descendant): React.ReactNode {
  if (TextApi.isText(node)) {
    return renderGhostLeaf(node);
  }

  if (!ElementApi.isElement(node)) return null;

  const record = node as Readonly<Record<string, unknown>>;

  if (node.type === PLUGINS.link || node.type === 'a') {
    return (
      <span className="underline decoration-current underline-offset-4">
        {renderGhostNodes(node.children)}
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

  if (node.type === PLUGINS.footnote) {
    const id =
      typeof record.identifier === 'string'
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

  return <span>{renderGhostNodes(node.children)}</span>;
}

function GhostTextContent() {
  const suggestionNodes = usePluginStore(CopilotPlugin, 'suggestionNodes');

  if (suggestionNodes.length === 0) return null;

  return (
    <span
      className="pointer-events-none text-muted-foreground/70 max-sm:hidden"
      contentEditable={false}
      data-copilot-ghost=""
    >
      {renderGhostNodes(suggestionNodes)}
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

export const CopilotKit = [
  CopilotPlugin.configure({
    initialState: {
      completeOptions: {
        api: '/api/ai/copilot',
        body: () => {
          const { apiKey, model } = getAIConfig();

          return {
            ...(apiKey ? { apiKey } : {}),
            ...(model ? { model } : {}),
            system: COPILOT_SYSTEM_PROMPT,
          };
        },
      },
      debounceDelay: 500,
      filter: aiVisibilityFilter,
      renderGhostText: GhostText,
    },
    shortcuts: {
      accept: {
        keys: 'tab',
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
