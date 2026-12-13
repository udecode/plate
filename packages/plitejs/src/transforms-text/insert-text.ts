import { createScopedAnchor } from '../core/anchor';
import { jsonEqual } from '../core/change/json';
import {
  getCurrentMarks,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getPublicSelection,
  getTypedMarks,
  samePlace,
  setCurrentMarks,
  setTypedMarks,
  syncImplicitTargetToCurrentSelection,
  withEditorUpdateRootChildren,
} from '../core/draft-selection';
import { getEditorRuntimeOwner, getEditorSchema } from '../core/editor-runtime';
import {
  getChildren as editorGetChildren,
  isInline as editorIsInline,
  isVoid as editorIsVoid,
  range as editorRange,
  void as editorVoid,
} from '../core/editor-static-api';
import {
  getEditorUpdateRoot,
  withEditorUpdateRoot,
  withHistoryTextInsertIntent,
} from '../core/owner-store';
import {
  expandsAtEnd,
  expandsAtStart,
  textPropertyExpandOf,
} from '../core/schema-compiler';
import { getSelectionMarks } from '../core/state-selection-queries';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import { preservesSelectionForExplicitTarget } from '../core/update-root-selection';
import {
  canApplyRawWholeBlockLanding,
  getActiveLandingContext,
  getFullBlockTextReplacement,
  getFullySelectedSiblingBlocks,
  LINE_BREAK_PATTERN,
  readRangeLanding,
  takesText,
  typesInPlace,
  writeFullBlockTextReplacement,
  writeWholeBlockLanding,
} from '../core/whole-block-landing';
import { isWritablePoint } from '../core/writable-text';
import {
  elementReadOnly,
  readOnlyInlineAt,
  refusesReadOnlyWrite,
} from '../editor/element-read-only';
import {
  type Element,
  ElementApi,
  LocationApi,
  NodeApi,
  type Path,
  PathApi,
  type Point,
  RangeApi,
  SelectionApi,
  type Text,
  TextApi,
  type Value,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import type {
  TextInsertTextOptions,
  TextMutationMethods,
} from '../interfaces/transforms/text';
import {
  getConsistentRangeTextMarks,
  type TextMarks,
  withoutUnheldDefaultsBeside,
} from '../internal/range-text-marks';
import { getLocationRoot } from '../internal/root-location';
import { insertNodes } from '../transforms-node/insert-nodes';
import { deselect } from '../transforms-selection/deselect';
import { setSelection } from '../transforms-selection/set-selection';
import { getDefaultInsertLocation } from '../utils';
import { refuseMemberCrossing, removeText } from './delete-text';
import { getHighestNonEditable } from './delete-text-plan';
import { isFullDocumentRange } from './full-document-range';

const EXPLICIT_REPLACEMENT_MARKS = new WeakMap<object, TextMarks>();

/**
 * Attaches explicit replacement marks to one specific `insertText` options
 * object so only that invocation applies them after any `insertText` handlers
 * delegate to it.
 *
 * @internal
 */
export const setExplicitReplacementMarks = (
  options: object,
  marks: TextMarks
) => {
  EXPLICIT_REPLACEMENT_MARKS.set(options, marks);
};

/** @internal */
export const getExplicitReplacementMarks = (
  options: object | null | undefined
): TextMarks | undefined =>
  options ? EXPLICIT_REPLACEMENT_MARKS.get(options) : undefined;

/** @internal */
export const copyExplicitReplacementMarks = (
  from: object | null | undefined,
  to: object | null | undefined
) => {
  if (!from || !to) return;

  const marks = EXPLICIT_REPLACEMENT_MARKS.get(from);

  if (marks !== undefined) {
    EXPLICIT_REPLACEMENT_MARKS.set(to, marks);
  }
};

/**
 * New text takes the marks of the text it replaces or the marks set for it,
 * without the properties the schema drops on copy, such as review marks.
 */
const createTypedText = (
  editor: Editor,
  text: string,
  marks: TextMarks | null,
  path: Path,
  root = getEditorUpdateRoot(editor)
) =>
  marks
    ? (getEditorSchema(editor).copyNodeAt(
        { text, ...withoutUnheldDefaultsBeside(editor, marks, path, root) },
        path,
        root
      ) as Text)
    : { text };

/**
 * Text typed into an empty text replaces it, so it keeps that text's own
 * properties under the marks set for it: canonical form leaves an empty text
 * only metadata and site values, which a copy may drop.
 */
const continueEmptyText = (
  editor: Editor,
  typed: Text,
  path: Path,
  root = getEditorUpdateRoot(editor)
): Text => {
  const empty = NodeApi.has(editor, path) ? NodeApi.get(editor, path) : null;

  if (!TextApi.isText(empty) || empty.text !== '') return typed;

  const schema = getEditorSchema(editor);
  const parentPath = path.length > 1 ? PathApi.parent(path) : null;
  const parentNode = parentPath ? NodeApi.get(editor, parentPath) : null;
  const ancestors: Element[] = [];

  if (parentPath) {
    for (let depth = 1; depth < parentPath.length; depth++) {
      const ancestor = NodeApi.get(editor, parentPath.slice(0, depth));

      if (ElementApi.isElement(ancestor)) ancestors.unshift(ancestor);
    }
  }
  const dropsFromEmptyText = schema.emptyTextDrops({
    ancestors,
    parent: ElementApi.isElement(parentNode) ? parentNode : undefined,
    root,
  });
  const emptyProps = Object.fromEntries(
    Object.entries(NodeApi.extractProps(empty)).filter(
      ([key, value]) => !dropsFromEmptyText?.(key, value)
    )
  );
  const marks = NodeApi.extractProps(typed);
  const properties = Object.keys(marks).reduce(
    (current, key) =>
      schema.canonicalizeTextPropertiesAt(current, path, root, key),
    { ...emptyProps, ...marks }
  );

  return { ...properties, text: typed.text };
};

const createFullDocumentTextReplacement = (
  editor: Editor,
  text: string,
  marks: TextMarks | null = null
) => {
  const first = editorGetChildren(editor)[0];
  const textNode = createTypedText(
    editor,
    text,
    marks,
    first && 'children' in first ? [0, 0] : [0],
    getEditorUpdateRoot(editor)
  );

  if (first && 'children' in first) {
    return [
      {
        ...first,
        children: [textNode],
      },
    ];
  }

  return [textNode];
};

const startsWithTextBlock = (editor: Editor) => {
  const [first] = editorGetChildren(editor);
  const [child] = NodeApi.isElement(first) ? first.children : [];

  return !NodeApi.isElement(child) || editorIsInline(editor, child);
};

const normalizeTextMarks = (marks: TextMarks | null): TextMarks | null =>
  marks && Object.keys(marks).length > 0 ? marks : null;

const textNodeHasMarks = (node: Text, marks: TextMarks | null) => {
  const expected = marks ?? {};
  const keys = new Set([...Object.keys(node), ...Object.keys(expected)]);

  keys.delete('text');

  return [...keys].every((key) => jsonEqual(node[key], expected[key]));
};

const getPointTextInsertionPoint = (
  editor: Editor,
  at: Point,
  marks: TextMarks | null
): Point | null => {
  if (!NodeApi.has(editor, at.path)) {
    return null;
  }

  const node = NodeApi.get(editor, at.path);

  if (!TextApi.isText(node)) {
    return null;
  }

  if (textNodeHasMarks(node, marks)) {
    return at;
  }

  if (at.offset === node.text.length) {
    const nextPath = PathApi.next(at.path);
    const next = NodeApi.has(editor, nextPath)
      ? NodeApi.get(editor, nextPath)
      : null;

    if (TextApi.isText(next) && textNodeHasMarks(next, marks)) {
      return { ...at, offset: 0, path: nextPath };
    }
  }

  if (at.offset === 0 && PathApi.hasPrevious(at.path)) {
    const previousPath = PathApi.previous(at.path);
    const previous = NodeApi.has(editor, previousPath)
      ? NodeApi.get(editor, previousPath)
      : null;

    if (TextApi.isText(previous) && textNodeHasMarks(previous, marks)) {
      return {
        ...at,
        offset: previous.text.length,
        path: previousPath,
      };
    }
  }

  return null;
};

/**
 * Whether the caret sits in a non-empty text that is its parent's only allowed
 * child. A text with the pending marks would need a sibling, which the schema
 * refuses, so typing there joins the caret's text without them. An empty text
 * returns false: the typed text replaces it, so it can carry the marks.
 */
const fillsOneTextParent = (editor: Editor, at: Point) => {
  const node = NodeApi.get(editor, at.path);
  const parent = NodeApi.get(editor, PathApi.parent(at.path));

  return (
    TextApi.isText(node) &&
    node.text !== '' &&
    NodeApi.isElement(parent) &&
    typeof parent.type === 'string' &&
    getEditorSchema(editor).getElementContent(parent.type)?.max === 1
  );
};

const getNextTextInBlock = (editor: Editor, path: Path) => {
  let blockPath = PathApi.parent(path);

  while (editorIsInline(editor, NodeApi.get(editor, blockPath))) {
    blockPath = PathApi.parent(blockPath);
  }

  const from = path.slice(blockPath.length);

  for (const [text, textPath] of NodeApi.texts(NodeApi.get(editor, blockPath), {
    from,
    pass: ([node]) => NodeApi.isElement(node) && editorIsVoid(editor, node),
  })) {
    if (!PathApi.equals(textPath, from)) return text;
  }

  return null;
};

const getMarksAtNonInclusiveEnd = (
  editor: Editor,
  at: Point
): TextMarks | null => {
  const node = NodeApi.has(editor, at.path)
    ? NodeApi.get(editor, at.path)
    : null;
  const atNonEmptyTextEnd =
    TextApi.isText(node) && node.text !== '' && at.offset === node.text.length;

  if (!atNonEmptyTextEnd) return null;

  const editorSchema = getEditorSchema(editor);
  const parent = NodeApi.get(editor, PathApi.parent(at.path));
  const parentIsFull =
    NodeApi.isElement(parent) &&
    typeof parent.type === 'string' &&
    (editorSchema.getElementContent(parent.type)?.max ?? Infinity) <=
      parent.children.length;

  if (parentIsFull) return null;

  const root = at.root ?? getEditorUpdateRoot(editor);
  const next = getNextTextInBlock(editor, at.path);
  const nextSiblingPath = PathApi.next(at.path);
  const nextSibling = NodeApi.has(editor, nextSiblingPath)
    ? NodeApi.get(editor, nextSiblingPath)
    : null;
  const typingKeeps = (key: string) => {
    const property = editorSchema.getTextPropertyAt(key, at.path, root);

    return (
      !property ||
      expandsAtEnd(textPropertyExpandOf(property.lifecycle)) ||
      property.role === 'metadata' ||
      property.descriptor.required ||
      (TextApi.isText(next) && jsonEqual(next[key], node[key]))
    );
  };
  const properties = NodeApi.extractProps(node);
  const marks: Record<string, unknown> = Object.fromEntries(
    Object.entries(properties).filter(([key]) => typingKeeps(key))
  );
  let changed = Object.keys(marks).length < Object.keys(properties).length;

  if (TextApi.isText(nextSibling) && nextSibling.text !== '') {
    const nextProps = NodeApi.extractProps(nextSibling);
    const activeExclusiveGroups = new Set<string>();

    for (const key of Object.keys(marks)) {
      const prop = editorSchema.getTextPropertyAt(key, at.path, root);

      if (prop) {
        for (const groupId of prop.exclusiveGroupIds) {
          activeExclusiveGroups.add(groupId);
        }
      }
    }
    for (const [key, value] of Object.entries(nextProps)) {
      if (Object.hasOwn(marks, key)) continue;
      const property = editorSchema.getTextPropertyAt(
        key,
        nextSiblingPath,
        root
      );

      if (
        !property ||
        !expandsAtStart(textPropertyExpandOf(property.lifecycle)) ||
        property.role === 'metadata'
      ) {
        continue;
      }
      if (
        property.exclusiveGroupIds.some((groupId) =>
          activeExclusiveGroups.has(groupId)
        )
      ) {
        continue;
      }
      marks[key] = value;
      for (const groupId of property.exclusiveGroupIds) {
        activeExclusiveGroups.add(groupId);
      }
      changed = true;
    }
  }

  return changed ? marks : null;
};

const readAt = <T>(editor: Editor, at: Point, read: (owner: Editor) => T) => {
  const owner = getEditorRuntimeOwner(editor);
  const root = at.root ?? getCurrentSelectionRoot(owner);

  return withEditorUpdateRoot(owner, root, () =>
    withEditorUpdateRootChildren(owner, root, () => read(owner))
  );
};

export const hasNonInclusiveEndMarks = (editor: Editor, at: Point) =>
  readAt(editor, at, (target) => getMarksAtNonInclusiveEnd(target, at)) !==
  null;

export const typesAtSelection = (
  editor: Editor,
  { at, marks }: TextInsertTextOptions = {}
) => {
  if (marks === false) return false;
  if (at == null) return true;

  const owner = getEditorRuntimeOwner(editor);
  const selection = getPublicSelection(owner);
  const range = LocationApi.isPoint(at) ? { anchor: at, focus: at } : at;

  return (
    !!selection &&
    LocationApi.isRange(range) &&
    (getLocationRoot(at) ?? getEditorUpdateRoot(editor)) ===
      (SelectionApi.root(selection) ?? getCurrentSelectionRoot(owner)) &&
    samePlace(RangeApi.start(range), RangeApi.start(selection)) &&
    samePlace(RangeApi.end(range), RangeApi.end(selection))
  );
};

export const setNextKeyMarks = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = getPublicSelection(owner);
  const at =
    selection && RangeApi.isCollapsed(selection) ? selection.anchor : null;

  setTypedMarks(
    owner,
    at &&
      readAt(owner, at, (target) => {
        const node = NodeApi.has(target, at.path)
          ? NodeApi.get(target, at.path)
          : null;

        return TextApi.isText(node) && getMarksAtNonInclusiveEnd(target, at)
          ? NodeApi.extractProps(node)
          : null;
      })
  );
};

export const withoutTypedMarks = <T extends object>(
  editor: Editor,
  marks: T | null
): T | null => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = getPublicSelection(owner);
  const typed = getTypedMarks(owner);

  if (!marks || !selection || !typed) return marks;

  const at = selection.anchor;
  const kept = readAt(owner, at, (target) =>
    getMarksAtNonInclusiveEnd(target, at)
  );

  if (!kept) return marks;

  return Object.fromEntries(
    Object.entries(marks).filter(
      ([key, value]) => key in kept || !jsonEqual(value, typed[key])
    )
  ) as T;
};

const outsideReadOnlyInline = (editor: Editor, point: Point): Point => {
  const inline = readOnlyInlineAt(editor, point);

  if (!inline) return point;

  const [, path] = inline;
  const [, firstPath] = NodeApi.first(editor, path);

  if (point.offset === 0 && PathApi.equals(point.path, firstPath)) {
    const before = PathApi.previous(path);

    return {
      ...point,
      offset: NodeApi.leaf(editor, before).text.length,
      path: before,
    };
  }

  const [, lastPath] = NodeApi.last(editor, path);

  return PathApi.equals(point.path, lastPath) &&
    point.offset === NodeApi.leaf(editor, lastPath).text.length
    ? { ...point, offset: 0, path: PathApi.next(path) }
    : point;
};

const insertTextAtPoint = (editor: Editor, at: Point, text: string) => {
  if (text.length === 0) return;

  applyBuiltDocumentChange(
    editor,
    (builder, root) =>
      builder.insertText(at.root ?? root, at.path, at.offset, text),
    { selectionAssociation: 'forward' }
  );
};

export const applyInsertText: TextMutationMethods['insertText'] = (
  editor,
  text,
  options: TextInsertTextOptions = {}
) => {
  const explicitRoot = getLocationRoot(options.at);
  const typing = typesAtSelection(editor, options);
  const keepTyping = () => {
    if (!typing) return;
    setCurrentMarks(editor, null);
    setNextKeyMarks(editor);
  };
  const insertText = () => {
    const { voids = false } = options;
    const liveSelection = getPublicSelection(editor);
    const targetRoot = getEditorUpdateRoot(editor);
    const explicitAtPreservesSelection = preservesSelectionForExplicitTarget(
      editor,
      options.at != null,
      { preserveNull: true, targetRoot }
    );
    const defaultAt = options.at ?? getDefaultInsertLocation(editor);
    const preflightAt = (() => {
      if (LocationApi.isPath(defaultAt)) {
        return editorRange(editor, defaultAt);
      }

      if (LocationApi.isRange(defaultAt) && RangeApi.isCollapsed(defaultAt)) {
        return defaultAt.anchor;
      }

      return defaultAt;
    })();

    refuseMemberCrossing(editor, preflightAt);
    if (
      (LocationApi.isPoint(preflightAt) &&
        !voids &&
        editorVoid(editor, { at: preflightAt })) ||
      refusesReadOnlyWrite(editor, preflightAt)
    ) {
      return;
    }

    const documentRange =
      text.length > 0 &&
      LocationApi.isRange(preflightAt) &&
      isFullDocumentRange(editor, preflightAt)
        ? preflightAt
        : null;
    const writesFirstBlock = !!documentRange && startsWithTextBlock(editor);

    if (
      documentRange &&
      !isWritablePoint(editor, RangeApi.start(documentRange), {
        voids: voids && writesFirstBlock,
      })
    ) {
      return;
    }

    if (documentRange && writesFirstBlock) {
      const explicitReplacementMarks = getExplicitReplacementMarks(options);
      const replacementMarks = normalizeTextMarks(
        explicitReplacementMarks ??
          getConsistentRangeTextMarks(editor, documentRange)
      );

      const root = getEditorUpdateRoot(editor);
      const selectionOption = explicitAtPreservesSelection
        ? liveSelection == null
          ? { selection: { root, value: null } }
          : {}
        : {
            selection: {
              root,
              value: SelectionApi.text({
                anchor: { path: [0, 0], offset: text.length },
                focus: { path: [0, 0], offset: text.length },
              }),
            },
          };

      applyBuiltDocumentChange(
        editor,
        (builder) =>
          builder.replaceChildren(
            root,
            [],
            0,
            editorGetChildren(editor).length,
            createFullDocumentTextReplacement(
              editor,
              text,
              replacementMarks
            ) as Value
          ),
        selectionOption
      );
      if (options.at == null) {
        syncImplicitTargetToCurrentSelection(editor);
      }
      keepTyping();
      return;
    }

    let { at = getDefaultInsertLocation(editor) } = options;
    const insertAt = () => {
      if (LocationApi.isPath(at)) {
        at = editorRange(editor, at);
      }

      if (LocationApi.isRange(at)) {
        if (RangeApi.isCollapsed(at)) {
          at = at.anchor;
        } else {
          const explicitReplacementMarks = getExplicitReplacementMarks(options);

          if (!voids && !LINE_BREAK_PATTERN.test(text)) {
            const context = getActiveLandingContext(editor);
            const landingRoot = at.anchor.root ?? at.focus.root ?? targetRoot;
            const blocks = context
              ? getFullySelectedSiblingBlocks(context.state, at)
              : null;

            if (
              context &&
              blocks &&
              canApplyRawWholeBlockLanding(
                editor,
                context.state,
                at,
                blocks,
                landingRoot
              )
            ) {
              const over = readRangeLanding(context.state, at, landingRoot);

              if (
                over?.landing.keeps === 'first' &&
                !typesInPlace(context.state, over.landing.blocks, text)
              ) {
                if (over.landing.blocks.length > 1) {
                  writeWholeBlockLanding(context.tx, over.landing, {
                    at,
                    direction: 'backward',
                    preservesSelection: explicitAtPreservesSelection,
                    selectsText: true,
                  });
                  at = over.landing.text;
                }
              } else if (
                !(
                  options.at != null &&
                  blocks.length === 1 &&
                  takesText(context.state, blocks[0][0])
                )
              ) {
                const replacement = getFullBlockTextReplacement(
                  context.state,
                  at,
                  text,
                  typing,
                  landingRoot,
                  false,
                  explicitReplacementMarks
                );

                if (replacement) {
                  const replace = () => {
                    writeFullBlockTextReplacement(context.tx, replacement, {
                      preserveNullSelection:
                        explicitAtPreservesSelection &&
                        getCurrentSelection(editor) === null,
                      preservesSelection: explicitAtPreservesSelection,
                    });
                  };

                  if (text.length > 0) {
                    withHistoryTextInsertIntent(editor, replace);
                  } else {
                    replace();
                  }
                  if (options.at == null) {
                    syncImplicitTargetToCurrentSelection(editor);
                  }
                  keepTyping();
                  return;
                }
              }
            }
          }

          if (RangeApi.isCollapsed(at)) {
            if (explicitReplacementMarks && !explicitAtPreservesSelection) {
              setCurrentMarks(editor, explicitReplacementMarks);
            }
            at = at.anchor;
          } else {
            const replacementMarks =
              text.length > 0
                ? (explicitReplacementMarks ??
                  getConsistentRangeTextMarks(editor, at))
                : null;
            const end = RangeApi.end(at);
            const start = RangeApi.start(at);
            const startNonEditable = getHighestNonEditable(editor, start);

            if (
              !voids &&
              editorVoid(editor, { at: end }) &&
              startNonEditable &&
              !getEditorSchema(editor).isVoid(startNonEditable[0])
            ) {
              return;
            }

            const startAnchor = createScopedAnchor(editor, start, {
              association: 'backward',
              deletion: 'nearest',
            });
            const endAnchor = createScopedAnchor(editor, end, {
              association: 'forward',
              deletion: 'nearest',
            });
            const removal = removeText(editor, {
              at,
              preserveInlineEdge: true,
              voids,
              writes: true,
            });
            const selectionAfterDelete = getPublicSelection(editor);
            const selectionPointAfterDelete =
              selectionAfterDelete && RangeApi.isCollapsed(selectionAfterDelete)
                ? {
                    ...selectionAfterDelete.anchor,
                    path: [...selectionAfterDelete.anchor.path],
                  }
                : null;
            const startPoint = startAnchor.release();
            const endPoint = endAnchor.release();

            if (!removal) return;

            const landing =
              removal.kind === 'grid'
                ? removal.landing
                : options.at == null
                  ? (selectionPointAfterDelete ?? startPoint ?? endPoint)
                  : (removal.landing ?? startPoint ?? endPoint);

            if (!landing) {
              return;
            }

            const nextAt = outsideReadOnlyInline(editor, landing);

            at = nextAt;

            if (options.at == null) {
              setSelection(editor, { anchor: nextAt, focus: nextAt });
            } else if (liveSelection == null) {
              deselect(editor);
            }

            const nonEditable = getHighestNonEditable(editor, nextAt);

            if (
              (nonEditable &&
                !(voids && getEditorSchema(editor).isVoid(nonEditable[0]))) ||
              elementReadOnly(editor, { at: nextAt })
            ) {
              return;
            }

            const normalizedReplacementMarks =
              normalizeTextMarks(replacementMarks);

            if (replacementMarks) {
              const textInsertionPoint = getPointTextInsertionPoint(
                editor,
                nextAt,
                normalizedReplacementMarks
              );

              if (textInsertionPoint) {
                if (!explicitAtPreservesSelection) {
                  setSelection(editor, {
                    anchor: textInsertionPoint,
                    focus: textInsertionPoint,
                  });
                }
                insertTextAtPoint(editor, textInsertionPoint, text);
                keepTyping();
                return;
              }

              insertNodes(
                editor as Editor,
                continueEmptyText(
                  editor,
                  createTypedText(
                    editor,
                    text,
                    normalizedReplacementMarks,
                    nextAt.path,
                    nextAt.root
                  ),
                  nextAt.path,
                  nextAt.root
                ),
                {
                  at: nextAt,
                  select: !explicitAtPreservesSelection,
                  voids,
                }
              );
              keepTyping();
              return;
            }

            const emptiedNode = NodeApi.has(editor, nextAt.path)
              ? NodeApi.get(editor, nextAt.path)
              : null;
            let landingAt = nextAt;

            if (
              TextApi.isText(emptiedNode) &&
              emptiedNode.text === '' &&
              PathApi.hasPrevious(nextAt.path)
            ) {
              const previousPath = PathApi.previous(nextAt.path);
              const previous = NodeApi.has(editor, previousPath)
                ? NodeApi.get(editor, previousPath)
                : null;

              if (TextApi.isText(previous)) {
                landingAt = {
                  ...nextAt,
                  offset: previous.text.length,
                  path: previousPath,
                };
                at = landingAt;

                if (!explicitAtPreservesSelection) {
                  setSelection(editor, {
                    anchor: landingAt,
                    focus: landingAt,
                  });
                }
              }
            }

            if (!explicitAtPreservesSelection) {
              setCurrentMarks(editor, null);
            }

            const landingLeaf =
              explicitAtPreservesSelection && landingAt !== nextAt
                ? NodeApi.get(editor, landingAt.path)
                : null;
            const inheritedMarks = explicitAtPreservesSelection
              ? landingLeaf && TextApi.isText(landingLeaf)
                ? normalizeTextMarks(NodeApi.extractProps(landingLeaf))
                : null
              : normalizeTextMarks(getSelectionMarks(editor));
            const inheritedInsertionPoint = getPointTextInsertionPoint(
              editor,
              landingAt,
              inheritedMarks
            );

            if (inheritedInsertionPoint) {
              if (!explicitAtPreservesSelection) {
                setSelection(editor, {
                  anchor: inheritedInsertionPoint,
                  focus: inheritedInsertionPoint,
                });
              }
              insertTextAtPoint(editor, inheritedInsertionPoint, text);
              keepTyping();
              return;
            }
          }
        }
      }

      if (!LocationApi.isPoint(at)) {
        return;
      }

      if (
        (!voids && editorVoid(editor, { at })) ||
        elementReadOnly(editor, { at })
      ) {
        return;
      }

      const { path, offset, root } = at;
      if (text.length > 0) {
        const typedMarks = typing
          ? (getCurrentMarks(editor) ??
            getTypedMarks(editor) ??
            getMarksAtNonInclusiveEnd(editor, at))
          : null;
        const marks = normalizeTextMarks(typedMarks);

        if (typedMarks) {
          const textInsertionPoint = getPointTextInsertionPoint(
            editor,
            at,
            marks
          );

          if (textInsertionPoint) {
            if (!explicitAtPreservesSelection) {
              setSelection(editor, {
                anchor: textInsertionPoint,
                focus: textInsertionPoint,
              });
            }
            insertTextAtPoint(editor, textInsertionPoint, text);
            keepTyping();
            return;
          }

          if (fillsOneTextParent(editor, at)) {
            insertTextAtPoint(editor, { path, offset, root }, text);
          } else {
            insertNodes(
              editor as Editor,
              continueEmptyText(
                editor,
                createTypedText(editor, text, marks, path, root),
                path,
                root
              ),
              { at, select: !explicitAtPreservesSelection, voids }
            );
          }
          keepTyping();
          return;
        }

        insertTextAtPoint(editor, { path, offset, root }, text);

        if (
          options.at == null &&
          options.marks === false &&
          getCurrentMarks(editor)
        ) {
          setCurrentMarks(editor, null);
        }
      }
    };
    insertAt();
  };

  const runInsert = () => {
    if (text.length > 0) {
      withHistoryTextInsertIntent(editor, insertText);
    } else {
      insertText();
    }
  };

  if (explicitRoot) {
    withEditorUpdateRoot(editor, explicitRoot, () => {
      withEditorUpdateRootChildren(editor, explicitRoot, runInsert);
    });
    return;
  }

  runInsert();
};
