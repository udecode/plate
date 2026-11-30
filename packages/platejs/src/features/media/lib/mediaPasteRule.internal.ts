import {
  type Descendant,
  ElementApi,
  type InsertDataInputRuleReadContext,
  type NodeKey,
  PathApi,
  type PluginTransaction,
  PLUGINS,
  type Point,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../../../core';
import { getActiveCommandEditor, readAuthoredView } from '../../../facade';
import { encodeUrlInput } from '../../../internal/utils/urlPolicy';

const BARE_BLOCK_KEYS = ['children', 'id', 'type'];
const BARE_LINK_KEYS = ['children', 'id', 'type', 'url'];

const hasOnlyKeys = (node: object, keys: readonly string[]) =>
  Object.keys(node).every((key) => keys.includes(key));

const isBareBlock = (
  node: unknown,
  type: string
): node is { children: Descendant[]; type: string } =>
  ElementApi.isElement(node) &&
  node.type === type &&
  hasOnlyKeys(node, BARE_BLOCK_KEYS);

const isBareText = (node: unknown): node is { text: string } =>
  TextApi.isText(node) && hasOnlyKeys(node, ['text']);

const isBareLink = (
  node: unknown,
  linkType: string | undefined
): node is { url: string } => {
  if (
    !ElementApi.isElement(node) ||
    node.type !== linkType ||
    typeof node.url !== 'string' ||
    !hasOnlyKeys(node, BARE_LINK_KEYS)
  ) {
    return false;
  }

  const [leaf, ...rest] = node.children;

  return (
    rest.length === 0 &&
    isBareText(leaf) &&
    (leaf.text === node.url || encodeUrlInput(leaf.text) === node.url)
  );
};

const bareLineText = (
  children: readonly Descendant[],
  linkType: string | undefined
): string | undefined => {
  let link: string | undefined;
  let text = '';

  for (const child of children) {
    if (isBareText(child)) {
      text += child.text;
      continue;
    }
    if (link !== undefined || !isBareLink(child, linkType)) return undefined;

    link = child.url;
  }

  if (link === undefined) return text;

  return link !== '' && /^[ \t]*$/.test(text) ? link : undefined;
};

const editsPlainly = (view: ReturnType<typeof getActiveCommandEditor>) => {
  const authored = readAuthoredView(view);

  return (
    !authored || (!('preview' in authored) && authored.intent !== 'propose')
  );
};

export type BarePasteMatch<TCandidate> = {
  candidate: TCandidate;
  key: NodeKey;
  linkType: string | undefined;
  paragraphType: string;
  root: string | undefined;
  view: ReturnType<typeof getActiveCommandEditor>;
};

export const resolveBarePasteMatch = <TCandidate>(
  { editor, text }: InsertDataInputRuleReadContext,
  readCandidate: (value: string) => TCandidate | undefined
): BarePasteMatch<TCandidate> | undefined => {
  const candidate = text ? readCandidate(text) : undefined;
  const selection = editor.read.selection();
  const view = getActiveCommandEditor();
  const paragraph = editor.plugin(PLUGINS.paragraph);

  if (
    !candidate ||
    !paragraph.installed ||
    !editsPlainly(view) ||
    !selection ||
    !RangeApi.isCollapsed(selection) ||
    editor.read.selection.nodes().length > 0 ||
    selection.anchor.root !== view.read.view.root()
  ) {
    return undefined;
  }

  const block = editor.read.nodes.block({ at: selection });
  const linkPlugin = editor.plugin(PLUGINS.link);
  const linkType =
    linkPlugin.installed && linkPlugin.schema && 'type' in linkPlugin.schema
      ? linkPlugin.schema.type
      : undefined;
  if (!paragraph.schema || !('type' in paragraph.schema)) return undefined;
  const paragraphType = paragraph.schema.type;

  if (
    !block ||
    !isBareBlock(block[0], paragraphType) ||
    bareLineText(block[0].children, linkType) !== ''
  ) {
    return undefined;
  }

  return {
    candidate,
    key: editor.key(block[0]),
    linkType,
    paragraphType,
    root: SelectionApi.root(selection),
    view,
  };
};

export const applyBarePasteFollowUp = <TCandidate>(
  tx: PluginTransaction,
  match: BarePasteMatch<TCandidate>,
  {
    insert,
    matches,
    readCandidate,
  }: {
    insert: (candidate: TCandidate, before: NodeKey) => boolean;
    matches: (initial: TCandidate, committed: TCandidate) => boolean;
    readCandidate: (value: string) => TCandidate | undefined;
  }
): undefined => {
  const entry = tx.nodes.get(match.key);

  if (
    !entry ||
    !editsPlainly(match.view) ||
    (SelectionApi.root(tx.selection()) === match.root &&
      tx.selection
        .nodes()
        .some(([, path]) => PathApi.isAncestor(entry[1], path)))
  ) {
    return undefined;
  }

  const [block] = entry;

  if (!isBareBlock(block, match.paragraphType)) return undefined;

  const text = bareLineText(block.children, match.linkType);
  const committed = text === undefined ? undefined : readCandidate(text);

  if (!committed || !matches(match.candidate, committed)) return undefined;
  if (!insert(committed, match.key)) return undefined;

  const line = tx.nodes.get(match.key);
  const start = tx.points.start(match.key);

  if (!line || !start) return undefined;

  const selection = tx.selection();
  const onLine = (point: Point) =>
    point.root === start.root && PathApi.isAncestor(line[1], point.path);
  const textSelectionOnLine =
    selection &&
    'anchor' in selection &&
    tx.selection.nodes().length === 0 &&
    (onLine(selection.anchor) || onLine(selection.focus))
      ? selection
      : undefined;
  const newSelection =
    textSelectionOnLine &&
    SelectionApi.text({
      anchor: onLine(textSelectionOnLine.anchor)
        ? start
        : textSelectionOnLine.anchor,
      focus: onLine(textSelectionOnLine.focus)
        ? start
        : textSelectionOnLine.focus,
    });

  tx.nodes.replaceChildren([{ text: '' }], {
    at: match.key,
    ...(newSelection ? { newSelection } : {}),
  });

  return undefined;
};
