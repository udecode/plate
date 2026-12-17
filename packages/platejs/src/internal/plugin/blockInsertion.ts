import {
  ElementApi,
  getCompiledEditorSchemaFromApi,
  hasNonWritableAt,
  NodeApi,
  PathApi,
  type Editor,
  type EditorCanTransaction,
  type EditorTransactionSpecBuilder,
  type EditorUpdateTransaction,
  type Element,
  type NodeEntry,
  type NodeKey,
  type Path,
} from '../../facade';
import type {
  BlockInsertOptions,
  BlockUpsertOptions,
} from '../../lib/editor/pluginRuntimeTypes';
import { valueEqual as isEqual } from '../utils/valueEqual';
import {
  getPlateModelPublication,
  isPlateBlockContent,
} from './compilePlateModel';
import { getCaretAnchor } from './insertionAnchor';

type BlockInsertionMode = 'insert' | 'upsert';

type ApplyBlockInsertionOptions = Readonly<{
  editor: Editor;
  insert: (options: BlockInsertOptions) => boolean;
  matches: (block: Element) => boolean;
  mode: BlockInsertionMode;
  onReuse?: (block: Element, key: NodeKey) => void;
  options?: BlockInsertOptions | BlockUpsertOptions;
  tx: EditorCanTransaction | EditorUpdateTransaction;
}>;

/** Whether a block insert or upsert has a caret or explicit target location. */
export const hasInsertionTarget = (
  tx: EditorCanTransaction | EditorTransactionSpecBuilder,
  options: BlockInsertOptions | BlockUpsertOptions = {}
) =>
  Boolean(tx.selection()) ||
  options.after !== undefined ||
  options.before !== undefined ||
  ('at' in options && options.at !== undefined);

/** An empty structural block, such as a Details title, keeps its slot. */
export const isReplaceableEmptyBlock = (
  editor: Editor,
  tx: EditorCanTransaction | EditorTransactionSpecBuilder,
  [block]: NodeEntry<Element>
) =>
  NodeApi.isText(block.children[0]) &&
  isPlateBlockContent(tx.schema, block) &&
  !tx.schema.isReadOnly(block) &&
  !hasNonWritableAt(editor, tx.key(block)) &&
  tx.nodes.isEmpty(block);

export const applyBlockInsertion = ({
  editor,
  insert,
  matches,
  mode,
  onReuse,
  options = {},
  tx,
}: ApplyBlockInsertionOptions): boolean => {
  if (options.before !== undefined || options.at !== undefined) {
    return insert(options);
  }

  const anchor =
    options.after === undefined ? getCaretAnchor(editor, tx) : undefined;
  const insertOptions = anchor ? { ...options, after: anchor } : options;

  if (mode === 'insert' && insertOptions.replaceEmpty !== undefined) {
    const target = insertOptions.replaceEmpty
      ? tx.nodes.block({ at: insertOptions.after })
      : undefined;

    return insert(
      target && !isReplaceableEmptyBlock(editor, tx, target)
        ? { ...insertOptions, replaceEmpty: false }
        : insertOptions
    );
  }

  const source = tx.nodes.block({ at: insertOptions.after });

  if (!source || !isReplaceableEmptyBlock(editor, tx, source)) {
    return insert({ ...insertOptions, replaceEmpty: false });
  }

  if (!matches(source[0])) {
    return insert({ ...insertOptions, replaceEmpty: true });
  }

  if (mode === 'insert') {
    return insert({ ...insertOptions, replaceEmpty: false });
  }

  const key = tx.key(source[0]);

  if (insertOptions.select) {
    const point = tx.points.start(key);

    if (point) tx.selection.set(point);
  }
  onReuse?.(source[0], key);

  return true;
};

export const hasLandedAfterVoidBlock = (
  tx: EditorTransactionSpecBuilder,
  voidPath: Path,
  editor?: Editor
) => {
  const selection = tx.selection();
  const next = selection && tx.nodes.block({ at: selection.focus });

  return (
    !!next &&
    !tx.schema.isVoid(next[0]) &&
    !tx.schema.isReadOnly(next[0]) &&
    (!editor || !hasNonWritableAt(editor, tx.key(next[0]))) &&
    PathApi.isCommon(PathApi.next(voidPath), next[1])
  );
};

export const insertVoidBlockAndLandCaret = ({
  editor,
  mode,
  options = {},
  properties = {},
  tx,
  type,
}: Readonly<{
  editor: Editor;
  mode: BlockInsertionMode;
  options?: BlockInsertOptions | BlockUpsertOptions;
  properties?: Readonly<Record<string, unknown>>;
  tx: EditorUpdateTransaction;
  type: string;
}>): boolean => {
  if (!hasInsertionTarget(tx, options)) {
    return false;
  }

  const element = tx.schema.create(type, properties);
  let insertedKeys: readonly NodeKey[] | undefined;
  const inserted = applyBlockInsertion({
    editor,
    insert: (blockOptions) => {
      insertedKeys = tx.blocks.insert(element, blockOptions);

      return insertedKeys !== undefined;
    },
    matches: () => false,
    mode,
    options: { ...options, select: false },
    tx,
  });

  if (!inserted) return false;
  if (!options.select) return true;

  const voidKey = insertedKeys?.[0];
  const voidEntry = voidKey ? tx.nodes.get(voidKey) : undefined;

  if (!voidEntry || !voidKey) return true;

  const voidPath = voidEntry[1];
  const nextEntry = tx.nodes.get(PathApi.next(voidPath));

  if (
    nextEntry &&
    ElementApi.isElement(nextEntry[0]) &&
    isReplaceableEmptyBlock(editor, tx, [nextEntry[0], nextEntry[1]])
  ) {
    const nextPoint = tx.points.start(tx.key(nextEntry[0]));

    if (nextPoint) {
      tx.selection.set(nextPoint);

      return true;
    }
  }

  const voidPoint = tx.points.start(voidKey);

  if (voidPoint) {
    const nextBefore = tx.nodes.get(PathApi.next(voidPath));
    const nextBeforeKey =
      nextBefore && ElementApi.isElement(nextBefore[0])
        ? tx.key(nextBefore[0])
        : undefined;

    tx.selection.set(voidPoint);
    tx.break.insert();

    if (!hasLandedAfterVoidBlock(tx, voidPath, editor)) {
      const nextAfter = tx.nodes.get(PathApi.next(voidPath));

      if (
        nextAfter &&
        ElementApi.isElement(nextAfter[0]) &&
        tx.key(nextAfter[0]) !== nextBeforeKey
      ) {
        tx.nodes.remove({ at: PathApi.next(voidPath) });
      }

      tx.selection.set(voidPoint);
    }
  }

  return true;
};

const propertyKeys = (
  key: string | Readonly<{ prefix: string }>,
  source: Element,
  target: Element
) => {
  if (typeof key === 'string') return [key];

  return [...new Set([...Object.keys(source), ...Object.keys(target)])].filter(
    (candidate) => candidate.startsWith(key.prefix)
  );
};

export const matchesGeneratedBlockInsertion = ({
  editor,
  pluginName,
  properties,
  source,
  target,
  tx,
}: Readonly<{
  editor: Parameters<typeof getPlateModelPublication>[0];
  pluginName: string;
  properties: Readonly<Record<string, unknown>>;
  source: Element;
  target: Element;
  tx: EditorUpdateTransaction;
}>) => {
  if (typeof target.type !== 'string' || source.type !== target.type) {
    return false;
  }

  const schema = getCompiledEditorSchemaFromApi(tx.schema);
  const element = schema?.elements.byType.get(target.type);

  if (!schema || !element) return false;

  const publication = getPlateModelPublication(editor);
  const explicitKeys = new Set(Object.keys(properties));

  for (const propertyId of element.construction.propertyIds) {
    const property = schema.properties.byId.get(propertyId);

    if (!property) continue;

    const keys = propertyKeys(property.key, source, target);
    const ownerDefinesInsertion =
      property.owner !== pluginName &&
      publication?.updateMethods[property.owner]?.includes('insert') === true;

    for (const key of keys) {
      if (!explicitKeys.has(key) && !ownerDefinesInsertion) continue;
      if (!isEqual(source[key], target[key])) return false;
    }
  }

  return true;
};
