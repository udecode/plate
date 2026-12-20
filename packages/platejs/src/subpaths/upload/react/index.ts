import {
  type Editor,
  isElementNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  type PluginHandle,
} from '../../../core';
import {
  type BaseUploadOptions,
  BaseUploadPlugin,
  UPLOAD_KINDS,
  type UploadElement,
  type UploadKind,
  type UploadPluginState,
  type UploadRules,
  type UploadTask,
} from '../../../features/upload';
import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
} from '../../react';
import { fileDragSlots } from '../../react/file-drag';
import { inputSlots } from '../../react/input-features';
import { getUploadSubmitFn, handleDroppedFilesUpload } from './input';

/** React upload plugin state indexing active upload tasks by node key. */
export type UploadReactPluginState = Omit<UploadPluginState, 'tasks'> & {
  tasks: Partial<Record<NodeKey | string, UploadTask>>;
};

/** Configuration options for the React upload plugin. */
export interface UploadReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<UploadReactPluginState>;
}

type BaseUploadCommands =
  typeof BaseUploadPlugin extends PluginHandle<
    any,
    any,
    any,
    infer TCommands,
    any,
    any
  >
    ? TCommands
    : Record<string, never>;

type BaseUploadApi =
  typeof BaseUploadPlugin extends PluginHandle<
    any,
    any,
    any,
    any,
    infer TApi,
    any
  >
    ? TApi
    : Record<string, never>;

type UploadReactBaseHandle = PluginHandle<
  'upload',
  BaseUploadOptions,
  UploadElement,
  BaseUploadCommands,
  BaseUploadApi,
  UploadReactPluginState
>;

/** Typed plugin handle for the React upload plugin. */
export type UploadReactPluginHandle = Omit<
  ReactPluginHandle<UploadReactBaseHandle>,
  '__nodeType' | 'configure'
> & {
  readonly __nodeType?: UploadElement;
  readonly base: UploadReactBaseHandle;
  readonly configure: (
    config: UploadReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<UploadReactBaseHandle>['configure']>;
  readonly defaultOptions: UploadReactBaseHandle['defaultOptions'];
  readonly extend: ReactPluginHandle<UploadReactBaseHandle>['extend'];
  readonly key: UploadReactBaseHandle['key'];
  readonly name: UploadReactBaseHandle['key'];
  readonly of: UploadReactBaseHandle['of'];
  readonly spec: UploadReactBaseHandle['spec'];
};

const carriesFiles = (dataTransfer: DataTransfer | null | undefined): boolean =>
  Boolean(dataTransfer && Array.from(dataTransfer.types).includes('Files'));

function matchesUploadAccept(
  file: File,
  accept: readonly string[] | undefined
): boolean {
  if (!accept || accept.length === 0) return true;
  const mime =
    (file.type ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  const name = (file.name ?? '').toLowerCase();
  for (const raw of accept) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === '*' || token === '*/*') return true;
    if (token.endsWith('/*')) {
      if (mime.startsWith(token.slice(0, -1))) return true;
    } else if (token.startsWith('.')) {
      if (name.endsWith(token)) return true;
    } else if (mime === token) {
      return true;
    }
  }
  return false;
}

function classifyUploadFile(
  file: File,
  rules: UploadRules | undefined
): UploadKind | null {
  const mime =
    (file.type ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  const inferred: UploadKind = mime.startsWith('image/')
    ? 'image'
    : mime.startsWith('video/')
      ? 'video'
      : mime.startsWith('audio/')
        ? 'audio'
        : 'file';
  if (!rules) return inferred;
  const inferredRule = rules[inferred];
  if (
    inferredRule !== undefined &&
    matchesUploadAccept(file, inferredRule.accept)
  ) {
    return inferred;
  }
  for (const kind of UPLOAD_KINDS) {
    const rule = rules[kind];
    if (!rule) continue;
    if (kind === 'file' && !rule.accept?.length) return 'file';
    if (rule.accept?.length && matchesUploadAccept(file, rule.accept)) {
      return kind;
    }
  }
  return rules.file !== undefined ? 'file' : null;
}

type DragEventLike = {
  readonly dataTransfer?: DataTransfer | null;
  readonly defaultPrevented?: boolean;
  readonly preventDefault: () => void;
  readonly stopPropagation: () => void;
};

function findNodeByKeyAcrossRoots(
  editor: Editor,
  key: NodeKey
): {
  readonly node: unknown;
  readonly path: Path;
  readonly root?: string;
} | null {
  const mainFound = editor.read.nodes.get(key, 'main');
  if (mainFound) {
    return { node: mainFound[0], path: mainFound[1] };
  }
  const { roots } = editor.read.value();
  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (!Object.hasOwn(roots, rootName)) continue;
      const found = editor.read.nodes.get(key, rootName);
      if (found) {
        return { node: found[0], path: found[1], root: rootName };
      }
    }
  }
  return null;
}

const MULTI_CHILD_CONTENT_RE = /[+*]|\{\s*\d+\s*,\s*(?:[2-9]|\d{2,}|)\s*\}/;

/** React plugin for managing file uploads and placeholder blocks. */
export const UploadPlugin: UploadReactPluginHandle = toReactPlugin(
  BaseUploadPlugin
).extend({
  slots: {
    ...fileDragSlots,
    ...inputSlots({ getUploadSubmitFn, handleDroppedFilesUpload }),
  },
  api: ({ editor }) => ({
    fitsAfter: (key: NodeKey): boolean => {
      if (editor.read.view.isReadOnly()) return false;
      const found = findNodeByKeyAcrossRoots(editor, key);
      if (
        !found ||
        !isElementNode(found.node) ||
        found.node.type !== 'upload'
      ) {
        return false;
      }
      const rawSlotKind = (found.node as Record<string, unknown>).kind;
      if (
        typeof rawSlotKind !== 'string' ||
        !(UPLOAD_KINDS as readonly string[]).includes(rawSlotKind)
      ) {
        return false;
      }
      const lockPort = editor.getPort(LockPolicyPort);
      if (lockPort?.isPathLocked(found.path, found.root)) return false;
      const parentPath = found.path.slice(0, -1);
      if (parentPath.length > 0) {
        if (lockPort?.isPathLocked(parentPath, found.root)) return false;
        const parent = editor.read.node(parentPath, found.root);
        if (!parent || !isElementNode(parent)) return false;
        if (!editor.read.schema.canInsert(parent.type, 'upload')) {
          return false;
        }
        const parentDef = editor.read.schema.element(parent.type) as
          | { readonly content?: unknown; readonly object?: boolean }
          | undefined;
        if (parentDef?.object === true) return false;
        if (
          typeof parentDef?.content === 'string' &&
          !MULTI_CHILD_CONTENT_RE.test(parentDef.content)
        ) {
          return false;
        }
      }
      return true;
    },
  }),
  on: {
    dragOver: ({
      editor,
      event,
    }: {
      readonly editor: Editor;
      readonly event: DragEventLike;
    }) => {
      if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
        return undefined;
      }
      const inst = editor.plugin(BaseUploadPlugin);
      const type =
        (inst.schema as Readonly<{ type?: string }> | undefined)?.type ??
        'upload';
      const fileDropBlock = { children: [{ text: '' }], kind: 'file', type };
      const target = editor.api?.dom?.drag?.resolveTarget?.(event, {
        files: fileDropBlock,
      });

      editor.api?.dom?.drag?.indicate?.(target ?? null);
      // native-override: HTML5 file dragover requires preventDefault to control dropEffect and suppress the native text drop caret
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = target ? 'copy' : 'none';
      }

      return true;
    },
    drop: ({
      editor,
      event,
    }: {
      readonly editor: Editor;
      readonly event: DragEventLike;
    }) => {
      if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
        return undefined;
      }
      const { dataTransfer } = event;
      if (!dataTransfer) return undefined;

      const inst = editor.plugin(BaseUploadPlugin);
      const type =
        (inst.schema as Readonly<{ type?: string }> | undefined)?.type ??
        'upload';
      const fileDropBlock = { children: [{ text: '' }], kind: 'file', type };
      const droppedFiles = Array.from(dataTransfer.files);
      const rules = inst.store.get('rules') as UploadRules | undefined;
      const fallbackKind =
        UPLOAD_KINDS.find((kind) => rules?.[kind] !== undefined) ?? 'file';
      const drafts = droppedFiles.map((file) => ({
        children: [{ text: '' }],
        kind: classifyUploadFile(file, rules) ?? fallbackKind,
        type,
      }));
      const target = editor.api?.dom?.drag?.resolveTarget?.(event, {
        files: drafts.length > 0 ? drafts : fileDropBlock,
      }) as
        | Readonly<{ edge?: 'after' | 'before'; key?: NodeKey }>
        | null
        | undefined;

      editor.api?.dom?.drag?.indicate?.(null);
      // native-override: HTML5 file drop requires preventDefault so the browser does not navigate to the dropped file
      event.preventDefault();
      event.stopPropagation();
      if (!target || !('edge' in target) || !target.key) return true;

      const submitFn =
        (
          inst.commands as Readonly<{
            submit?: (
              files: FileList,
              opts: Readonly<{
                after?: NodeKey;
                before?: NodeKey;
                replaceEmpty?: boolean;
              }>
            ) => boolean;
          }>
        )?.submit ??
        (
          inst.update as Readonly<{
            submit?: (
              files: FileList,
              opts: Readonly<{
                after?: NodeKey;
                before?: NodeKey;
                replaceEmpty?: boolean;
              }>
            ) => boolean;
          }>
        )?.submit;
      submitFn?.(
        dataTransfer.files,
        target.edge === 'before'
          ? { before: target.key }
          : { after: target.key, replaceEmpty: true }
      );

      return true;
    },
  },
});

/** Plugin handle type for the React upload plugin. */
export type UploadDefinition = typeof UploadPlugin;
