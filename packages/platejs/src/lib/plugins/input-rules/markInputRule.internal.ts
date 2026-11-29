import type { Point } from '../../../facade';
import { defineInputRule } from './defineInputRule';
import {
  MARK_INPUT_RULE_META,
  NON_WHITESPACE,
  resolveMarkKeys,
} from './inputRules.internal';
import {
  getInputRuleVetos,
  hasUnclosedLiteralMarkOpener,
  rangeHasVetoedMark,
  resolveInputRuleEditor,
} from './inputRuleVeto.internal';
import type {
  InsertTextInputRule,
  InsertTextInputRuleReadContext,
  MarkInputRuleConfig,
  MarkInputRuleMatch,
} from './types';

export type MarkSpanAcceptor = (span: {
  content: string;
  context: InsertTextInputRuleReadContext;
  previousChar: string;
  start: Point;
}) => boolean;

export const resolveMarkSpan = (
  context: InsertTextInputRuleReadContext,
  config: Pick<
    MarkInputRuleConfig,
    'end' | 'mark' | 'marks' | 'start' | 'trim'
  >,
  acceptSpan?: MarkSpanAcceptor
): MarkInputRuleMatch | undefined => {
  const { editor } = context;
  const selection = editor.read.selection();

  if (!selection || !editor.read.selection.isCollapsed()) return undefined;

  const markKeys = resolveMarkKeys(editor, config, context.plugin);

  if (!markKeys) return undefined;
  if (hasUnclosedLiteralMarkOpener(context, config.start)) return undefined;

  let beforeEndMatchPoint: Point | undefined = selection.anchor;

  if (config.end) {
    beforeEndMatchPoint = editor.read.points.before(selection, {
      matchString: config.end,
    });
  }

  if (!beforeEndMatchPoint) return undefined;

  const afterStartMatchPoint = editor.read.points.before(beforeEndMatchPoint, {
    afterMatch: true,
    matchString: config.start,
    skipInvalid: true,
  });
  const beforeStartMatchPoint = editor.read.points.before(beforeEndMatchPoint, {
    matchString: config.start,
    skipInvalid: true,
  });

  if (!afterStartMatchPoint || !beforeStartMatchPoint) return undefined;

  if (
    rangeHasVetoedMark(editor, {
      anchor: beforeStartMatchPoint,
      focus: afterStartMatchPoint,
    }) ||
    (config.end &&
      rangeHasVetoedMark(editor, {
        anchor: beforeEndMatchPoint,
        focus: selection.anchor,
      }))
  ) {
    return undefined;
  }

  const liveEditor = resolveInputRuleEditor(editor);
  const vetoedMarks = liveEditor ? getInputRuleVetos(liveEditor).marks : [];
  const targetsVetoedMark =
    vetoedMarks.length > 0 && markKeys.some((key) => vetoedMarks.includes(key));

  if (
    targetsVetoedMark &&
    rangeHasVetoedMark(editor, {
      anchor: beforeStartMatchPoint,
      focus: selection.anchor,
    })
  ) {
    return undefined;
  }

  const pointBeforeStart = editor.read.points.before(beforeStartMatchPoint);
  const previousText = pointBeforeStart
    ? editor.read.text.string({
        anchor: pointBeforeStart,
        focus: beforeStartMatchPoint,
      })
    : '';
  const matchText = editor.read.text.string({
    anchor: afterStartMatchPoint,
    focus: beforeEndMatchPoint,
  });

  if (
    acceptSpan
      ? !acceptSpan({
          content: matchText,
          context,
          previousChar: previousText,
          start: beforeStartMatchPoint,
        })
      : NON_WHITESPACE.test(previousText)
  ) {
    return undefined;
  }

  if (config.trim !== 'allow' && matchText.trim() !== matchText) {
    return undefined;
  }

  return {
    afterStartMatchPoint,
    beforeEndMatchPoint,
    beforeStartMatchPoint,
    end: config.end,
  };
};

export const createMarkInputRuleInternal = (
  config: MarkInputRuleConfig,
  acceptSpan?: MarkSpanAcceptor
): InsertTextInputRule<MarkInputRuleMatch> => {
  const rule = defineInputRule({
    enabled: config.enabled,
    priority: config.priority,
    target: 'insertText',
    trigger: config.trigger,
    resolve: (context) =>
      context.text === config.trigger
        ? resolveMarkSpan(context, config, acceptSpan)
        : undefined,
    apply: ({ decline, editor, plugin, tx }, match) => {
      const markKeys = resolveMarkKeys(editor, config, plugin);

      if (!markKeys) return decline();

      const selection = tx.selection();

      if (selection && match.end) {
        tx.text.delete({
          at: {
            anchor: match.beforeEndMatchPoint,
            focus: selection.anchor,
          },
        });
      }

      tx.selection.set({
        anchor: match.afterStartMatchPoint,
        focus: match.beforeEndMatchPoint,
      });

      markKeys.forEach((key) => {
        tx.marks.add(key, config.value === undefined ? true : config.value);
      });

      tx.selection.collapse({ edge: 'end' });

      markKeys.forEach((key) => {
        tx.marks.remove(key);
      });
      tx.text.delete({
        at: {
          anchor: match.beforeStartMatchPoint,
          focus: match.afterStartMatchPoint,
        },
      });

      return undefined;
    },
  });

  Object.defineProperty(rule, MARK_INPUT_RULE_META, {
    enumerable: true,
    value: Object.freeze({
      mark: config.mark,
      marks: config.marks,
      start: config.start,
      trim: config.trim,
      trigger: config.trigger,
    }),
  });

  return rule;
};
