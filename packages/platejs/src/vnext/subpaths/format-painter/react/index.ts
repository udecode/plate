import { definePlugin, type Range } from '../../../core';
import { toReactPlugin } from '../../react';

/** Opaque captured formatting snapshot applied by `FormatPainterPlugin`. */
export type CapturedFormat = Readonly<Record<string, unknown>>;

/** Anchor tracking the source range a format painter brush copied from. */
export type FormatPainterRangeAnchor = {
  readonly release: () => void;
  readonly resolve: (editor?: unknown) => Range | null;
  readonly [key: string]: unknown;
};

/**
 * One view's format painter. An armed brush always holds the look it copied
 * and an anchor on the range it copied from; `once` puts the brush down after
 * one paint, `sticky` keeps it up until disarmed.
 */
export type FormatPainterViewState =
  | Readonly<{
      armed: 'once' | 'sticky';
      copied: CapturedFormat;
      source: FormatPainterRangeAnchor;
    }>
  | Readonly<{
      armed: 'off';
      copied: CapturedFormat | null;
      source: null;
    }>;

const initialFormatPainterState = (): FormatPainterViewState => ({
  armed: 'off',
  copied: null,
  source: null,
});

/**
 * Copy the look of one piece of text onto another. Arm the brush on a
 * selection, then make a pointer selection: the brush paints it, or the word
 * under a click or tap, and a once brush goes down.
 */
export const FormatPainterPlugin = toReactPlugin(
  definePlugin({
    api: ({ editor, state }) => {
      const capture = (): {
        copied: CapturedFormat;
        source: FormatPainterRangeAnchor;
      } | null => {
        const marks = editor.read.marks();
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return null;
        const range: Range = { anchor: sel.anchor, focus: sel.focus };
        const copied: CapturedFormat = { ...marks };
        const handle = editor.createRangeAnchor(
          range.anchor,
          range.focus,
          sel.root
        );
        const source: FormatPainterRangeAnchor = {
          release: () => {
            handle.destroy();
          },
          resolve: () => handle.read(),
        };
        return { copied, source };
      };

      const arm = ({
        sticky = false,
      }: Readonly<{ sticky?: boolean }> = {}): boolean => {
        if (editor.read.view?.isReadOnly?.()) return false;
        const captured = capture();
        if (!captured) return false;
        const prevSource = state.get('source');
        prevSource?.release();
        state.set('armed', sticky ? 'sticky' : 'once');
        state.set('copied', captured.copied);
        state.set('source', captured.source);
        return true;
      };

      const copy = (): boolean => {
        const captured = capture();
        if (!captured) return false;
        const prevSource = state.get('source');
        if (prevSource) {
          prevSource.release();
          state.set('source', captured.source);
        } else {
          captured.source.release();
        }
        state.set('copied', captured.copied);
        return true;
      };

      const disarm = (): boolean => {
        const prevSource = state.get('source');
        if (!prevSource) return false;
        prevSource.release();
        state.set('armed', 'off');
        state.set('source', null);
        return true;
      };

      const paste = (): boolean => {
        const copied = state.get('copied');
        if (!copied || editor.read.view?.isReadOnly?.()) return false;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        return (
          editor.tx((tx) => {
            for (const [key, value] of Object.entries(copied)) {
              if (value === undefined) continue;
              tx.setLeafMarks(sel.anchor.path, { [key]: value }, sel.root);
            }
          }) !== null
        );
      };

      return { arm, copy, disarm, paste };
    },
    key: 'format_painter',
    shortcuts: {
      Escape: ({ state }) => {
        const prevSource = state.get('source');
        if (!prevSource) return false;
        prevSource.release();
        state.set('armed', 'off');
        state.set('source', null);
        return true;
      },
      'Mod+Alt+c': ({ editor, state }) => {
        const marks = editor.read.marks();
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        state.set('copied', { ...marks });
        return true;
      },
      'Mod+Alt+v': ({ editor, state }) => {
        const copied = state.get('copied');
        const sel = editor.read.selection();
        if (!copied || !sel || sel.kind !== 'text') return false;
        return (
          editor.tx((tx) => {
            for (const [key, value] of Object.entries(copied)) {
              if (value === undefined) continue;
              tx.setLeafMarks(sel.anchor.path, { [key]: value }, sel.root);
            }
          }) !== null
        );
      },
    },
    stateFields: initialFormatPainterState,
  })
);
