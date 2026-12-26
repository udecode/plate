import type { CompositionSurface } from './ime-synthetic';

export type PreeditEngine = 'chromium' | 'firefox' | 'webkit';

export type PreeditEvent =
  | { onlyWhenChanged?: true; type: 'compositionupdate' }
  | { type: 'compositionend' }
  | {
      cancelable: boolean;
      /** What the default action does to the composing text. */
      draws: 'commit' | 'erase' | 'preedit';
      inputType:
        | 'deleteCompositionText'
        | 'insertCompositionText'
        | 'insertFromComposition';
      inputLater?: true;
      /** `beforeinput`, then the draw and `input` unless it was cancelled. */
      type: 'edit';
    }
  | { inputType: 'insertCompositionText'; type: 'input' };

const PREEDIT_STEP: readonly PreeditEvent[] = [
  { type: 'compositionupdate' },
  {
    cancelable: false,
    draws: 'preedit',
    inputType: 'insertCompositionText',
    type: 'edit',
  },
];

/**
 * The events each engine sends for a preedit step and for the commit, after
 * one `compositionstart`. Chromium's order is a CDP trace of Chromium 149.
 * Firefox's is Gecko's `TextComposition::DispatchCompositionEvent` and
 * `EditorBase::OnCompositionChange` with
 * `dom.input_events.dispatch_before_compositionend` on, and WebKit's is
 * `Editor::setComposition` with its
 * `fast/events/input-events-ime-composition` layout test.
 */
export const PREEDIT_EVENT_ORDER: Record<
  PreeditEngine,
  Readonly<{ commit: readonly PreeditEvent[]; step: readonly PreeditEvent[] }>
> = {
  chromium: {
    commit: [
      { type: 'compositionupdate' },
      {
        cancelable: false,
        draws: 'commit',
        inputType: 'insertCompositionText',
        type: 'edit',
      },
      { type: 'compositionend' },
    ],
    step: PREEDIT_STEP,
  },
  firefox: {
    commit: [
      { onlyWhenChanged: true, type: 'compositionupdate' },
      {
        cancelable: false,
        draws: 'commit',
        inputLater: true,
        inputType: 'insertCompositionText',
        type: 'edit',
      },
      { type: 'compositionend' },
      { inputType: 'insertCompositionText', type: 'input' },
    ],
    step: PREEDIT_STEP,
  },
  webkit: {
    commit: [
      {
        cancelable: false,
        draws: 'erase',
        inputType: 'deleteCompositionText',
        type: 'edit',
      },
      {
        cancelable: true,
        draws: 'commit',
        inputType: 'insertFromComposition',
        type: 'edit',
      },
      { type: 'compositionend' },
    ],
    step: PREEDIT_STEP,
  },
};

const PREEDIT_STATE_KEY = '__EDITOR_BROWSER_PREEDIT__';

export const isPreeditEngine = (
  name: string | undefined
): name is PreeditEngine => !!name && name in PREEDIT_EVENT_ORDER;

export const dispatchPreeditEvents = async (
  surface: CompositionSurface,
  {
    events,
    start,
    text,
  }: { events: readonly PreeditEvent[]; start: boolean; text: string }
) => {
  await surface.evaluate(
    ({ entries, isStart, key, value }) => {
      type Composition = { node: Text; start: number; text: string };
      const state = window as unknown as Record<
        string,
        Composition | undefined
      >;
      const active = document.activeElement as HTMLElement | null;
      const selection = document.getSelection();

      if (!active || !selection || selection.rangeCount === 0) {
        throw new Error('Missing active editable selection for composition');
      }
      if (isStart) {
        state[key] = undefined;
        active.dispatchEvent(
          new CompositionEvent('compositionstart', {
            bubbles: true,
            cancelable: true,
            data: selection.toString(),
          })
        );
      }

      const drawnText = state[key]?.text;
      const targetRange = () => {
        const composition = state[key];

        if (!composition) return selection.getRangeAt(0);

        const range = document.createRange();

        range.setStart(composition.node, composition.start);
        range.setEnd(
          composition.node,
          composition.start + composition.text.length
        );
        return range;
      };
      // The first draw replaces the selection, as the browser's first
      // composition change does.
      const openComposition = (): Composition => {
        const range = selection.getRangeAt(0);

        range.deleteContents();
        if (range.startContainer instanceof Text) {
          return {
            node: range.startContainer,
            start: range.startOffset,
            text: '',
          };
        }

        const node = document.createTextNode('');

        range.insertNode(node);
        return { node, start: 0, text: '' };
      };
      const draw = (data: string) => {
        const composition = state[key] ?? openComposition();

        if (!composition.node.isConnected) {
          throw new Error('The composing text node left the document');
        }
        composition.node.replaceData(
          composition.start,
          composition.text.length,
          data
        );
        composition.text = data;
        state[key] = composition;

        const caret = composition.start + data.length;

        selection.setBaseAndExtent(
          composition.node,
          caret,
          composition.node,
          caret
        );
      };
      const createInputEvent = (
        type: 'beforeinput' | 'input',
        init: InputEventInit,
        range?: Range
      ) => {
        const event = new InputEvent(type, { bubbles: true, ...init });
        const ranges = range ? [new StaticRange(range)] : [];

        Object.defineProperty(event, 'getTargetRanges', {
          value: () => ranges,
        });
        return event;
      };

      for (const entry of entries) {
        if (entry.type === 'compositionupdate') {
          if (!entry.onlyWhenChanged || drawnText !== value) {
            active.dispatchEvent(
              new CompositionEvent('compositionupdate', {
                bubbles: true,
                cancelable: true,
                data: value,
              })
            );
          }
        } else if (entry.type === 'compositionend') {
          state[key] = undefined;
          active.dispatchEvent(
            new CompositionEvent('compositionend', {
              bubbles: true,
              cancelable: true,
              data: value,
            })
          );
        } else if (entry.type === 'input') {
          active.dispatchEvent(
            createInputEvent('input', {
              data: value,
              inputType: entry.inputType,
              isComposing: false,
            })
          );
        } else {
          const data = entry.draws === 'erase' ? null : value;
          const init = { data, inputType: entry.inputType, isComposing: true };
          const beforeInput = createInputEvent(
            'beforeinput',
            { ...init, cancelable: entry.cancelable },
            targetRange()
          );

          active.dispatchEvent(beforeInput);
          if (!beforeInput.defaultPrevented) {
            draw(data ?? '');
            if (!entry.inputLater) {
              active.dispatchEvent(createInputEvent('input', init));
            }
          }
        }
      }
    },
    { entries: events, isStart: start, key: PREEDIT_STATE_KEY, value: text }
  );
};
