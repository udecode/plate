import { isEditor as isEditorValue } from '../editor/is-editor';
import type {
  AnyEditor,
  Editor,
  EditorAboveOptions,
  EditorLevelsOptions,
  EditorNextOptions,
  EditorParentOptions,
  EditorStaticApi,
  Value,
} from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import type { Ancestor, Descendant, Node } from '../interfaces/node';
import { getEditorRuntime, getEditorSchema } from './editor-runtime';

export const above = ((
  editor: AnyEditor,
  options?: EditorAboveOptions<Ancestor>
) => getEditorRuntime(editor).above(options)) as EditorStaticApi['above'];

export const after: EditorStaticApi['after'] = (editor, at, options) =>
  getEditorRuntime(editor).after(at, options);

export const before: EditorStaticApi['before'] = (editor, at, options) =>
  getEditorRuntime(editor).before(at, options);

export const first: EditorStaticApi['first'] = (editor, at) =>
  getEditorRuntime(editor).first(at);

export const getChildren: EditorStaticApi['getChildren'] = (editor) =>
  getEditorRuntime(editor).getChildren();

export const getLastCommit: EditorStaticApi['getLastCommit'] = <
  V extends Value,
>(
  editor: Editor<V>
) => getEditorRuntime<V>(editor).getLastCommit();

export const getSnapshot: EditorStaticApi['getSnapshot'] = (editor) =>
  getEditorRuntime(editor).getSnapshot();

export const getPathByNodeKey: EditorStaticApi['getPathByNodeKey'] = (
  editor,
  nodeKey
) => getEditorRuntime(editor).getPathByNodeKey(nodeKey);

export const getNodeKey: EditorStaticApi['getNodeKey'] = (editor, path) =>
  getEditorRuntime(editor).getNodeKey(path);

export const getSelection: EditorStaticApi['getSelection'] = (editor) =>
  getEditorRuntime(editor).getSelection();

export const hasInlines: EditorStaticApi['hasInlines'] = (editor, element) =>
  getEditorRuntime(editor).hasInlines(element);

export const hasPath: EditorStaticApi['hasPath'] = (editor, path) =>
  getEditorRuntime(editor).hasPath(path);

export const isBlock: EditorStaticApi['isBlock'] = (editor, value) =>
  getEditorRuntime(editor).isBlock(value);

export const isEdge: EditorStaticApi['isEdge'] = (editor, point, at) =>
  getEditorRuntime(editor).isEdge(point, at);

export const isEditor: EditorStaticApi['isEditor'] = (value, options) =>
  isEditorValue(value, options);

export const isElementReadOnly: EditorStaticApi['isElementReadOnly'] = (
  editor,
  element
) => getEditorSchema(editor).isReadOnly(element);

export const isEmpty: EditorStaticApi['isEmpty'] = (editor, element) =>
  getEditorRuntime(editor).isEmpty(element);

export const isEnd: EditorStaticApi['isEnd'] = (editor, point, at) =>
  getEditorRuntime(editor).isEnd(point, at);

export const isInline: EditorStaticApi['isInline'] = (editor, value) =>
  getEditorSchema(editor).isInline(value);

export const isStart: EditorStaticApi['isStart'] = (editor, point, at) =>
  getEditorRuntime(editor).isStart(point, at);

export const isVoid: EditorStaticApi['isVoid'] = (editor, value) =>
  getEditorSchema(editor).isVoid(value);

export const last: EditorStaticApi['last'] = (editor, at, options) =>
  getEditorRuntime(editor).last(at, options);

export const leaf: EditorStaticApi['leaf'] = (editor, at, options) =>
  getEditorRuntime(editor).leaf(at, options);

export const levels = ((
  editor: AnyEditor,
  options?: EditorLevelsOptions<Node>
) => getEditorRuntime(editor).levels(options)) as EditorStaticApi['levels'];

export const next = ((
  editor: AnyEditor,
  options?: EditorNextOptions<Descendant>
) => getEditorRuntime(editor).next(options)) as EditorStaticApi['next'];

export const parent = ((
  editor: AnyEditor,
  at: Location,
  options?: EditorParentOptions
) =>
  getEditorRuntime(editor).parent(
    at,
    options as EditorParentOptions<Ancestor, undefined> | undefined
  )) as EditorStaticApi['parent'];

export const path: EditorStaticApi['path'] = (editor, at, options) =>
  getEditorRuntime(editor).path(at, options);

export const point: EditorStaticApi['point'] = (editor, at, options) =>
  getEditorRuntime(editor).point(at, options);

export const positions: EditorStaticApi['positions'] = (editor, options) =>
  getEditorRuntime(editor).positions(options);

export const range: EditorStaticApi['range'] = (editor, at, to) =>
  getEditorRuntime(editor).range(at, to);

export const shouldMergeNodesRemovePrevNode: EditorStaticApi['shouldMergeNodesRemovePrevNode'] =
  (editor, previousNode, curNode) =>
    getEditorRuntime(editor).shouldMergeNodesRemovePrevNode(
      previousNode,
      curNode
    );

export const string: EditorStaticApi['string'] = (editor, at, options) =>
  getEditorRuntime(editor).string(at, options);

export const unhangRange: EditorStaticApi['unhangRange'] = (
  editor,
  targetRange,
  options
) => getEditorRuntime(editor).unhangRange(targetRange, options);

const voidEditor: EditorStaticApi['void'] = (editor, options) =>
  getEditorRuntime(editor).void(options);

export { voidEditor as void };
