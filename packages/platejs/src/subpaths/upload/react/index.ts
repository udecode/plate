import type { Editor, NodeKey, PluginHandle } from '../../../core';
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

/** React upload plugin state indexing active upload tasks by node key. */
export type UploadReactPluginState = Omit<UploadPluginState, 'tasks'> & {
  tasks: Partial<Record<NodeKey | string, UploadTask>>;
};

/** Configuration options for the React upload plugin. */
export interface UploadReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<UploadReactPluginState>;
}

type UploadReactBaseHandle = PluginHandle<
  'upload',
  BaseUploadOptions,
  UploadElement,
  Record<string, never>,
  Record<string, never>,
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

const UploadReactBase = toReactPlugin(BaseUploadPlugin).extend({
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

/** React plugin for managing file uploads and placeholder blocks. */
export const UploadPlugin: UploadReactPluginHandle =
  UploadReactBase as unknown as UploadReactPluginHandle;

/** Plugin handle type for the React upload plugin. */
export type UploadDefinition = typeof UploadPlugin;
