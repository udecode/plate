import {
  type CompiledPlugins,
  type Descendant,
  type Editor,
  type ElementNode,
  type Path,
  type Point,
  type Selection,
  slotFacet,
  type TextSelection,
  type Transaction,
} from '../../core';
import { getOrInit } from '../../core/plugin-utils';
import { compileIntents, type Binding } from '../intents';
import type { toDOMPoint } from '../reconciler';
import type { InputStage } from '../stages';
import type { MountedBlockSlotView } from '../types';
import type { InputHandlers, RichDragDropCtx } from './handler-types';
import type { InputPointerDragContext } from './pointer-types';
import type { TableHandlers } from './table-types';
import type { MountTransfer, PointerMount, Transfer } from './transfer';

export type CodeLineContext = {
  readonly blockIdx: number;
  readonly blockNode: ElementNode;
  readonly doc: Document;
  readonly getBlock: (index: number) => Descendant | null;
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
  readonly findEnclosingBlockEl?: (
    editable: HTMLElement,
    node: Node,
    hintIdx?: number
  ) => (HTMLElement & { __edBlockIdx?: number }) | null;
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
  readonly findEnclosingBlockEl?: (
    editable: HTMLElement,
    node: Node,
    hintIdx?: number
  ) => (HTMLElement & { __edBlockIdx?: number }) | null;
  readonly getUploadSubmitFn?: (
    editor: Editor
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
  readonly editor: Editor;
  readonly readNode: (path: Path) => Descendant | null | undefined;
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
  readonly mountClipboard: MountTransfer;
  readonly mountPointer: (ctx: PointerMount) => Transfer;
  readonly writeClipboardSelection: (
    editor: Editor,
    data: DataTransfer
  ) => void;
  readonly compositionPoint: (
    editor: Editor,
    point: Point,
    text: string,
    root?: string
  ) => Point;
  readonly applyModelEdit: (
    editor: Editor,
    tx: Transaction,
    sel: Selection | null,
    text: string,
    origin: string,
    root?: string
  ) => boolean;
  readonly requireModelInput: (editor: Editor) => boolean;
  readonly handleCodeBlockPointerDown: (
    ctx: CodePointerContext,
    event: Event,
    mouseEv: MouseEvent
  ) => boolean;
  readonly resolveCodeBlockLineClickPoint: (
    params: CodeLineContext
  ) => Point | null;
  readonly extractSingleUrlMatchingHtml: (
    doc: Document,
    html: string,
    text: string
  ) => string | null;
  readonly handleDroppedFilesUpload: (
    ctx: FileDropContext,
    rawEvent: Event,
    event: DragEvent,
    coords: { clientX: number; clientY: number; target?: EventTarget | null },
    files: FileList
  ) => boolean;
  readonly objectArrow: (
    ctx: ObjectArrowContext,
    event: KeyboardEvent,
    current: Selection | null,
    sel: TextSelection | null,
    blockPath: (path: Path) => Path
  ) => boolean;
};

type Registration<T, K extends string> = {
  [P in keyof T]: { readonly intent: T[P] } & Record<K, P>;
}[keyof T];

export type FeatureStage =
  | Registration<Handlers, 'feature'>
  | Registration<TableHandlers, 'table'>;

export type Features = Partial<Handlers> & {
  readonly table?: TableHandlers;
  readonly stages: InputStage[];
};

const compiled =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, Features>();

export function inputFeatures(editor: Editor): Features {
  const { plugins } = editor.state;
  return getOrInit(compiled, plugins, () => {
    const entries: Array<FeatureStage | InputStage> =
      plugins
        .getFacet(slotFacet)
        .get('inputStages')
        ?.flatMap(({ component }) =>
          Array.isArray(component) ? component : []
        ) ?? [];
    const stages: InputStage[] = [];
    const resolve = compileIntents(entries.filter((stage) => 'run' in stage));
    const handlers: Record<string, Binding['intent']> = {};
    let table: Record<string, Binding['intent']> | undefined;
    for (const entry of entries) {
      if ('feature' in entry) handlers[entry.feature] = resolve(entry.intent);
      else if ('table' in entry) {
        (table ??= {})[entry.table] = resolve(entry.intent);
      } else stages.push(entry);
    }
    return {
      ...handlers,
      stages,
      table: table as TableHandlers | undefined,
    };
  });
}
