'use client';

import React, { type ComponentType, useEffect } from 'react';

import {
  decorationFacet,
  definePlugin,
  type Editor,
  editorOf,
  keymap,
  lifecycleFacet,
  type NodeKey,
  pluginStoreFacet,
  provide,
  type Transaction,
} from '../../core';
import { domEvents, type Mounted } from '../../dom';
import {
  slotView,
  useEditorReadOnly,
  usePluginStore,
  type WidgetProps,
  widgetView,
} from '../../react';
import {
  COPILOT,
  type CopilotCaret,
  copilotIn,
  type CopilotOptions,
  type CopilotState,
  copilotState,
  mountCopilot,
  storeOf,
} from './copilot';

type Target = Editor | Transaction;
type Command = (tx: Transaction) => boolean;
const isTransaction = (target: Target): target is Transaction =>
  'step' in target;

/** Runs a command in a transaction, or in one of its own. */
function change(
  target: Target,
  run: Command,
  options?: Parameters<Editor['update']>[1]
): boolean {
  if (isTransaction(target)) return run(target);
  let isDone = false;
  const receipt = target.update((tx) => {
    isDone = run(tx);
  }, options);
  return isDone && receipt !== null;
}

/** Puts the whole completion into the document. False when there is none. */
export const copilotAccept = (target: Target): boolean =>
  change(target, (tx) => copilotIn(editorOf(target))?.accept(tx) ?? false, {
    merge: false,
  });
/** Puts the next word of the completion into the document. False when there is none yet. */
export const copilotAcceptNextWord = (target: Target): boolean =>
  change(
    target,
    (tx) => copilotIn(editorOf(target))?.accept(tx, true) ?? false,
    { merge: false }
  );
/** Drops the completion and what is still coming in of it. False when there is none. */
export const copilotReject = (target: Target): boolean =>
  change(target, (tx) => copilotIn(editorOf(target))?.reject(tx) ?? false, {
    save: false,
  });
/** Shows a line of Markdown as a completion: at the caret, at `at`, or at the end of the block with the key. */
export const copilotSetBlockSuggestion = (
  target: Target,
  options: Readonly<{ at?: CopilotCaret; key?: NodeKey | null; text: string }>
): boolean =>
  change(
    target,
    (tx) => copilotIn(editorOf(target))?.set(tx, options) ?? false,
    { save: false }
  );
/** Ends the request that is out or about to go out, and drops the completion. */
export const copilotStop = (editor: Editor): void => copilotIn(editor)?.stop();
/** Asks for a completion at the caret or at `at`. False when none came or something ended it. */
export const copilotTriggerSuggestion = (
  editor: Editor,
  at?: CopilotCaret
): Promise<boolean> => copilotIn(editor)?.trigger(at) ?? Promise.resolve(false);

const WIDGET = 'copilot-ghost';
/** What hides the completion. Its element is in the page that an input method writes into, and this is set around it. */
const HIDDEN = '--copilot-ghost';

function GhostText(_: WidgetProps) {
  const Ghost = usePluginStore(
    CopilotPlugin,
    'renderGhostText'
  ) as ComponentType | null;
  return Ghost ? (
    <span
      contentEditable={false}
      data-copilot-ghost-host=""
      style={{ display: `var(${HIDDEN}, inline)` }}
    >
      <Ghost />
    </span>
  ) : null;
}
/** A view that only reads asks for nothing, also when it could be written in a moment ago. */
function StopWhenReadOnly({ editor }: Readonly<{ editor: Editor }>) {
  const isReadOnly = useEditorReadOnly();
  useEffect(() => {
    if (isReadOnly) copilotStop(editor);
  }, [editor, isReadOnly]);
  useEffect(() => () => copilotStop(editor), [editor]);
  return null;
}

const drop = ({ editor }: Readonly<{ editor: Editor }>): void => {
  copilotReject(editor);
  copilotStop(editor);
};
const compose =
  (isOn: boolean) =>
  ({ editor, mounted }: Readonly<{ editor: Editor; mounted: Mounted }>) => {
    const { style } = mounted.host;
    if (isOn) style.setProperty(HIDDEN, 'none');
    else style.removeProperty(HIDDEN);
    copilotIn(editor)?.compose(isOn);
  };

const stateFrom = (options: CopilotOptions): CopilotState => ({
  ...copilotState,
  // An option that is set to undefined is one that is omitted.
  ...(Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined)
  ) as CopilotOptions),
});

/** Completes what a person writes with a text at the caret, which a key accepts whole or word by word. */
export const CopilotPlugin =
  /*#__PURE__*/
  definePlugin({
    key: COPILOT,
    options: {} as CopilotOptions,
    build: ({ options }) => [
      provide(pluginStoreFacet, {
        initialState: stateFrom(options),
        key: COPILOT,
      }),
      keymap(COPILOT, {
        accept: {
          handler: ({ editor }) => copilotAccept(editor),
          keys: 'tab',
          priority: 20,
        },
        acceptNextWord: {
          handler: ({ editor }) => copilotAcceptNextWord(editor),
          keys: [],
        },
        reject: {
          handler: ({ editor }) => copilotReject(editor),
          keys: 'escape',
        },
        triggerSuggestion: {
          handler({ editor }) {
            void copilotTriggerSuggestion(editor);
          },
          keys: [],
        },
      }),
      provide(lifecycleFacet, {
        key: COPILOT,
        mount: ({ editor }) => mountCopilot(editor),
      }),
      provide(decorationFacet, {
        decorate({ editor, state }) {
          const at = copilotIn(editor)?.at(state);
          return at
            ? [{ at, block: false, key: `${WIDGET}:`, kind: 'widget' }]
            : [];
        },
        observe: ({ editor, refresh }) =>
          storeOf(editor).subscribe((now, last) => {
            if (
              now.suggestionNodeKey !== last.suggestionNodeKey ||
              (now.suggestionNodes.length === 0) !==
                (last.suggestionNodes.length === 0)
            ) {
              refresh();
            }
          }),
        pluginKey: COPILOT,
      }),
      widgetView({ component: GhostText, name: WIDGET }),
      slotView('afterEditable', StopWhenReadOnly),
      domEvents({
        blur: drop,
        compositionend: compose(false),
        compositionstart: compose(true),
        mousedown: drop,
      }),
    ],
  });
