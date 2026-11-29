import { ElementApi, PathApi, type Point, TextApi } from '../../../facade';
import { defineInputRule } from './defineInputRule';
import { NON_WHITESPACE } from './inputRules.internal';
import { rangeHasVetoedMark } from './inputRuleVeto.internal';
import { createMarkInputRuleInternal } from './markInputRule.internal';
import type {
  BlockFenceInputRuleConfig,
  BlockFenceInputRuleMatch,
  BlockStartInputRuleMatch,
  DelimitedInlineInputRuleMatch,
  InsertTextInputRule,
  MarkInputRuleConfig,
  MarkInputRuleMatch,
  MatchBlockFenceOptions,
  MatchBlockStartOptions,
  MatchDelimitedInlineOptions,
  SelectionInputRuleContext,
  TextSubstitutionInputRuleConfig,
  TextSubstitutionMatch,
  TextSubstitutionPattern,
} from './types';

/** Create an inline mark input rule triggered by closing delimiters. */
export const createMarkInputRule = (
  config: MarkInputRuleConfig
): InsertTextInputRule<MarkInputRuleMatch> =>
  createMarkInputRuleInternal(config);

/** Match a block-start prefix pattern before a collapsed selection. */
export const matchBlockStart = <
  TMatch extends object = {},
  TContext extends SelectionInputRuleContext = SelectionInputRuleContext,
>(
  context: TContext,
  config: MatchBlockStartOptions<TMatch, TContext>
) => {
  if (!context.isCollapsed) return undefined;

  const pattern =
    typeof config.match === 'function' ? config.match(context) : config.match;

  if (!pattern) return undefined;

  const range = context.getBlockStartRange();
  const blockText = context.getBlockStartText();

  if (!range || blockText === undefined) return undefined;

  const baseMatch: BlockStartInputRuleMatch = {
    range,
    text: blockText,
  };

  if (typeof pattern === 'string') {
    if (blockText !== pattern) return undefined;

    if (config.resolveMatch) {
      const resolved = config.resolveMatch({
        match: pattern,
        range,
        text: blockText,
      });

      if (resolved === undefined) return undefined;

      return {
        ...baseMatch,
        ...resolved,
      } as BlockStartInputRuleMatch & TMatch;
    }

    return baseMatch as BlockStartInputRuleMatch & TMatch;
  }

  const regexMatch = blockText.match(pattern);

  if (!regexMatch) return undefined;

  if (config.resolveMatch) {
    const resolved = config.resolveMatch({
      match: regexMatch,
      range,
      text: blockText,
    });

    if (resolved === undefined) return undefined;

    return {
      ...baseMatch,
      ...resolved,
    } as BlockStartInputRuleMatch & TMatch;
  }

  return baseMatch as BlockStartInputRuleMatch & TMatch;
};

const matchBlockFence = <TMatch = BlockFenceInputRuleMatch>(
  context: SelectionInputRuleContext,
  config: MatchBlockFenceOptions<TMatch>
) => {
  const { editor } = context;
  const selection = editor.read.selection();

  if (!context.isCollapsed || !selection) return undefined;

  const blockEntry = context.getBlockEntry();

  if (!blockEntry) return undefined;

  const [blockNode, path] = blockEntry;
  const endPoint = editor.read.points.end(path);

  if (config.block) {
    const plugin = editor.plugin(config.block);
    if (!plugin.installed || !plugin.schema || !('type' in plugin.schema)) {
      return undefined;
    }

    const blockType = plugin.schema.type;

    if (blockNode.type !== blockType) return undefined;
  }
  if (!endPoint || !editor.read.points.isEnd(selection.focus, path)) {
    return undefined;
  }

  const range = context.getBlockStartRange();
  const blockText = context.getBlockStartText();

  if (!range || blockText === undefined || blockText !== config.fence) {
    return undefined;
  }

  return config.resolveMatch
    ? config.resolveMatch({
        fence: config.fence,
        path,
        range,
        text: blockText,
      })
    : ({ path, range, text: blockText } as TMatch);
};

/** Create a fenced-block input rule triggered on match or Enter. */
export function createBlockFenceInputRule<TMatch = BlockFenceInputRuleMatch>(
  config: BlockFenceInputRuleConfig<TMatch>
) {
  if (config.on === 'break') {
    return defineInputRule({
      priority: config.priority,
      target: 'insertBreak',
      enabled: config.enabled,
      resolve: (context) =>
        matchBlockFence(context, {
          block: config.block,
          fence: config.fence,
          resolveMatch: config.resolveMatch,
        }),
      apply: config.apply,
    });
  }

  const trigger = config.fence.at(-1);

  if (!trigger) {
    throw new Error('createBlockFenceInputRule requires a non-empty fence.');
  }

  return defineInputRule({
    priority: config.priority,
    target: 'insertText',
    enabled: config.enabled,
    trigger,
    resolve: (context) => {
      if (context.text !== trigger) return undefined;

      return matchBlockFence(context, {
        block: config.block,
        fence: config.fence.slice(0, -trigger.length),
        resolveMatch: config.resolveMatch,
      });
    },
    apply: config.apply,
  });
}

const findPointBeforeUtf16 = (
  context: SelectionInputRuleContext,
  focus: Point,
  distance: number
): Point | undefined => {
  const blockEntry = context.getBlockEntry();

  if (!blockEntry) return undefined;

  const [block, blockPath] = blockEntry;
  const { schema } = context.editor.read;
  const relFocusPath = focus.path.slice(blockPath.length);
  const leaves: Array<{ length: number; path: number[] }> = [];

  const collect = (node: unknown, relPath: number[]): boolean => {
    if (TextApi.isText(node)) {
      const isFocus = PathApi.equals(relPath, relFocusPath);

      leaves.push({
        length: isFocus ? focus.offset : node.text.length,
        path: [...blockPath, ...relPath],
      });

      return isFocus;
    }

    if (!ElementApi.isElement(node)) return false;
    if (relPath.length > 0 && schema.isVoid(node)) return false;

    for (let index = 0; index < node.children.length; index += 1) {
      if (collect(node.children[index], [...relPath, index])) {
        return true;
      }
    }

    return false;
  };

  if (!collect(block, [])) return undefined;

  let remaining = distance;

  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    const leaf = leaves[i];

    if (remaining <= leaf.length) {
      return {
        offset: leaf.length - remaining,
        path: leaf.path,
        ...(focus.root ? { root: focus.root } : {}),
      };
    }

    remaining -= leaf.length;
  }

  return undefined;
};

/** Match a delimited inline span before a collapsed selection within one inline container. */
export const matchDelimitedInline = (
  context: SelectionInputRuleContext,
  {
    boundaryRe,
    close,
    followRe,
    open,
    requireClosingDelimiter = true,
    rejectRepeatedOpen = true,
    trim = 'reject',
  }: MatchDelimitedInlineOptions
): DelimitedInlineInputRuleMatch | undefined => {
  if (!context.isCollapsed) return undefined;

  const blockRange = context.getBlockStartRange();
  const textBefore = context.getBlockStartText();

  if (!blockRange || textBefore === undefined) return undefined;

  const openingDelimiter = open;
  const closingDelimiter = close ?? open;
  const beforeClose = requireClosingDelimiter
    ? (() => {
        const closeLength = closingDelimiter.length;

        if (textBefore.length < closeLength) return undefined;
        if (!textBefore.endsWith(closingDelimiter)) return undefined;

        return textBefore.slice(0, -closeLength);
      })()
    : textBefore;

  if (!beforeClose) return undefined;

  const openIndex = beforeClose.lastIndexOf(openingDelimiter);

  if (openIndex === -1) return undefined;

  const prefix = beforeClose.slice(0, openIndex);
  const content = beforeClose.slice(openIndex + openingDelimiter.length);

  if (!content) return undefined;
  if (trim === 'reject' && content.trim() !== content) return undefined;
  if (
    rejectRepeatedOpen &&
    openingDelimiter === closingDelimiter &&
    prefix.endsWith(openingDelimiter)
  ) {
    return undefined;
  }

  const previousChar = prefix.at(-1);

  if (previousChar && boundaryRe && !boundaryRe.test(previousChar)) {
    return undefined;
  }

  const nextChar = context.getCharAfter();

  if (nextChar && followRe && !followRe.test(nextChar)) return undefined;

  const startPoint = findPointBeforeUtf16(
    context,
    blockRange.focus,
    textBefore.length - openIndex
  );

  if (!startPoint) return undefined;

  const containerPath = PathApi.parent(blockRange.focus.path);

  if (!PathApi.equals(PathApi.parent(startPoint.path), containerPath)) {
    return undefined;
  }

  const deleteRange = {
    anchor: startPoint,
    focus: blockRange.focus,
  };

  if (
    context.editor.read.nodes.some({
      at: deleteRange,
      match: (node, path) =>
        path.length > containerPath.length &&
        ElementApi.isElement(node) &&
        context.editor.read.schema.isInline(node),
    }) ||
    rangeHasVetoedMark(context.editor, deleteRange)
  ) {
    return undefined;
  }

  return {
    content,
    deleteRange,
  };
};

/** Create an insertText input rule that applies literal or paired text substitutions. */
export const createTextSubstitutionInputRule = ({
  enabled,
  patterns,
  priority,
}: TextSubstitutionInputRuleConfig) => {
  const patternsByTrigger = new Map<
    string,
    Array<{
      end: string;
      pattern: TextSubstitutionPattern;
      start: string;
    }>
  >();

  for (const pattern of patterns) {
    const matches = Array.isArray(pattern.match)
      ? pattern.match
      : [pattern.match];
    const isPaired = Array.isArray(pattern.format);

    for (const match of matches) {
      const triggers = pattern.trigger
        ? Array.isArray(pattern.trigger)
          ? [...pattern.trigger]
          : [pattern.trigger]
        : [match.slice(-1)];
      const compiled = {
        end: isPaired ? '' : pattern.trigger ? match : match.slice(0, -1),
        pattern,
        start: isPaired ? match : '',
      };

      for (const trigger of triggers) {
        const list = patternsByTrigger.get(trigger);

        if (list) {
          list.push(compiled);
        } else {
          patternsByTrigger.set(trigger, [compiled]);
        }
      }
    }
  }

  for (const candidates of patternsByTrigger.values()) {
    candidates.sort(
      (a, b) => b.start.length + b.end.length - (a.start.length + a.end.length)
    );
  }

  const triggers = Array.from(patternsByTrigger.keys());

  return defineInputRule({
    enabled,
    priority,
    target: 'insertText',
    trigger: triggers,
    resolve: ({ editor, text }) => {
      const selection = editor.read.selection();

      if (!selection || !editor.read.selection.isCollapsed()) {
        return undefined;
      }

      const candidates = patternsByTrigger.get(text);

      if (!candidates) return undefined;

      for (const { end, pattern, start } of candidates) {
        let beforeEndMatchPoint: Point | undefined = selection.anchor;

        if (end) {
          beforeEndMatchPoint = editor.read.points.before(selection, {
            matchString: end,
          });

          if (!beforeEndMatchPoint) continue;
          if (
            rangeHasVetoedMark(editor, {
              anchor: beforeEndMatchPoint,
              focus: selection.anchor,
            })
          ) {
            continue;
          }
        }

        let afterStartMatchPoint: Point | undefined;
        let beforeStartMatchPoint: Point | undefined;

        if (start) {
          afterStartMatchPoint = editor.read.points.before(
            beforeEndMatchPoint,
            {
              afterMatch: true,
              matchString: start,
              skipInvalid: true,
            }
          );
          beforeStartMatchPoint = editor.read.points.before(
            beforeEndMatchPoint,
            {
              matchString: start,
              skipInvalid: true,
            }
          );

          if (!afterStartMatchPoint || !beforeStartMatchPoint) continue;
          if (
            rangeHasVetoedMark(editor, {
              anchor: beforeStartMatchPoint,
              focus: afterStartMatchPoint,
            })
          ) {
            continue;
          }

          const pointBeforeStart = editor.read.points.before(
            beforeStartMatchPoint
          );
          const previousText = pointBeforeStart
            ? editor.read.text.string({
                anchor: pointBeforeStart,
                focus: beforeStartMatchPoint,
              })
            : '';

          if (previousText && NON_WHITESPACE.test(previousText)) continue;
        }

        return {
          end,
          pattern,
          points: {
            afterStartMatchPoint,
            beforeEndMatchPoint,
            beforeStartMatchPoint,
          },
        };
      }

      return undefined;
    },
    apply: ({ tx }, match: TextSubstitutionMatch) => {
      const selection = tx.selection();

      if (!selection) return;

      if (match.end) {
        tx.text.delete({
          at: {
            anchor: match.points.beforeEndMatchPoint,
            focus: selection.anchor,
          },
        });
      }

      const formatEnd = Array.isArray(match.pattern.format)
        ? match.pattern.format[1]
        : match.pattern.format;

      tx.text.insert(formatEnd);

      if (
        match.points.beforeStartMatchPoint &&
        match.points.afterStartMatchPoint
      ) {
        const formatStart = Array.isArray(match.pattern.format)
          ? match.pattern.format[0]
          : match.pattern.format;

        tx.text.delete({
          at: {
            anchor: match.points.beforeStartMatchPoint,
            focus: match.points.afterStartMatchPoint,
          },
        });
        tx.text.insert(formatStart, {
          at: match.points.beforeStartMatchPoint,
        });
      }
    },
  });
};
