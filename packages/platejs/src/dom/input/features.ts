import * as C from '../../core';
import { getOrInit } from '../../core/plugin-utils';
import { type Binding, compileIntents } from '../intents';
import type { toDOMPoint } from '../reconciler';
import type { InputStage } from '../stages';
import type { MountedBlockSlotView } from '../types';
import type { InputHandlers, RichDragDropCtx } from './handler-types';
import type { InputPointerDragContext } from './pointer-types';
import type { TableHandlers } from './table-types';
import type { MountTransfer, PointerMount, Transfer } from './transfer';

type FindBlockFn = (
  editable: HTMLElement,
  node: Node,
  hintIdx?: number
) => (HTMLElement & { __edBlockIdx?: number }) | null;

export type CodeLineContext = {
  readonly blockIdx: number;
  readonly blockNode: C.ElementNode;
  readonly doc: Document;
  readonly getBlock: (index: number) => C.Descendant | null;
  readonly isCodeBlockType: (t: string) => boolean;
  readonly slotView: MountedBlockSlotView;
  readonly toDOMPoint: typeof toDOMPoint;
  readonly x: number;
  readonly y: number;
};

export type CodePointerContext = Pick<
  InputPointerDragContext,
  | 'commitCollapsedSelection'
  | 'editable'
  | 'editor'
  | 'foreignSurfaces'
  | 'getActiveSelection'
  | 'inEditable'
  | 'root'
  | 'slotView'
  | 'syncSelectionToDOM'
> & {
  readonly findEnclosingBlockEl?: FindBlockFn;
  readonly getSelectionForEditable?: (
    editable: HTMLElement
  ) => globalThis.Selection | null;
  readonly isCodeBlockType?: InputPointerDragContext['isCodeBlockType'];
  readonly isInsideNestedEditorRoot?: (
    editable: HTMLElement,
    target: EventTarget | null
  ) => unknown;
  readonly ps?: InputPointerDragContext['ps'];
  readonly readDOMSelectionRange?: (
    domSel: globalThis.Selection
  ) => globalThis.Range | null;
  readonly toDOMPoint?: typeof toDOMPoint;
};

export type FileDropContext = Pick<
  RichDragDropCtx,
  'editable' | 'editor' | 'getActiveSelection' | 'inEditable' | 'root'
> & {
  readonly findEnclosingBlockEl?: FindBlockFn;
  readonly getUploadSubmitFn?: (
    editor: C.Editor
  ) =>
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => unknown)
    | null
    | undefined;
};

export interface ObjectArrowContext {
  readonly editable: HTMLElement;
  readonly editor: C.Editor;
  readonly readNode: (path: C.Path) => C.Descendant | null | undefined;
  readonly root?: string;
  readonly slotView: MountedBlockSlotView;
  readonly syncSelectionToDOM: (
    track?: undefined,
    forceResetRanges?: boolean
  ) => void;
}

type Handlers = Pick<
  InputHandlers,
  | 'getUploadSubmitFn'
  | 'findInlineLinkEndExit'
  | 'insertTextExitingInlineLink'
  | 'tryPasteSingleUrl'
> & {
  readonly affinity: (op: 0 | 1 | 2, ...args: any[]) => boolean;
  readonly applyModelEdit: (
    editor: C.Editor,
    tx: C.Transaction,
    sel: C.Selection | null,
    text: string,
    origin: string,
    root?: string
  ) => boolean;
  readonly compositionPoint: (
    editor: C.Editor,
    point: C.Point,
    text: string,
    root?: string
  ) => C.Point;
  readonly extractSingleUrlMatchingHtml: (
    doc: Document,
    html: string,
    text: string
  ) => string | null;
  readonly handleCodeBlockPointerDown: (
    ctx: CodePointerContext,
    event: Event,
    mouseEv: MouseEvent
  ) => boolean;
  readonly handleDroppedFilesUpload: (
    ctx: FileDropContext,
    rawEvent: Event,
    event: DragEvent,
    coords: { clientX: number; clientY: number; target?: EventTarget | null },
    files: FileList
  ) => boolean;
  readonly mountClipboard: MountTransfer;
  readonly mountPointer: (ctx: PointerMount) => Transfer;
  readonly objectArrow: (
    ctx: ObjectArrowContext,
    event: KeyboardEvent,
    current: C.Selection | null,
    sel: C.TextSelection | null,
    blockPath: (path: C.Path) => C.Path
  ) => boolean;
  readonly requireModelInput: (editor: C.Editor) => boolean;
  readonly resolveCodeBlockLineClickPoint: (
    params: CodeLineContext
  ) => C.Point | null;
  readonly writeClipboardSelection: (
    editor: C.Editor,
    data: DataTransfer
  ) => void;
};

type Registration<T, K extends string> = {
  [P in keyof T]: { readonly intent: T[P] } & Record<K, P>;
}[keyof T];
export type FeatureStage =
  | Registration<Handlers, 'feature'>
  | Registration<TableHandlers, 'table'>;
export type Features = Partial<Handlers> & {
  readonly stages: InputStage[];
  readonly table?: TableHandlers;
};

const compiled =
  /*#__PURE__*/
  new WeakMap<C.CompiledPlugins, Features>();

export function inputFeatures(editor: C.Editor): Features {
  const { plugins } = editor.state;
  return getOrInit(compiled, plugins, () => {
    const entries: Array<FeatureStage | InputStage> =
      plugins
        .getFacet(C.slotFacet)
        .get('inputStages')
        ?.flatMap(({ component }) =>
          Array.isArray(component) ? component : []
        ) ?? [];
    const stages: InputStage[] = [];
    const resolve = compileIntents(entries.filter((s) => 'run' in s));
    const handlers: Record<string, Binding['intent']> = {};
    let table: Record<string, Binding['intent']> | undefined;
    for (const e of entries) {
      if ('feature' in e) handlers[e.feature] = resolve(e.intent);
      else if ('table' in e) (table ??= {})[e.table] = resolve(e.intent);
      else stages.push(e);
    }
    return { ...handlers, stages, table: table as TableHandlers | undefined };
  });
}
