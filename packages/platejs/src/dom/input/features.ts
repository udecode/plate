import type {
  CompiledPlugins,
  Descendant,
  Editor,
  ElementNode,
  Path,
  Point,
  Selection,
  TextSelection,
  Transaction,
} from '../../core';
import { getFacetByName } from '../../core/plugin-core';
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
  readonly applyModelEdit: (
    editor: Editor,
    tx: Transaction,
    sel: Selection | null,
    text: string,
    origin: string,
    root?: string
  ) => boolean;
  readonly compositionPoint: (
    editor: Editor,
    point: Point,
    text: string,
    root?: string
  ) => Point;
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
    current: Selection | null,
    sel: TextSelection | null,
    blockPath: (path: Path) => Path
  ) => boolean;
  readonly requireModelInput: (editor: Editor) => boolean;
  readonly resolveCodeBlockLineClickPoint: (
    params: CodeLineContext
  ) => Point | null;
  readonly writeClipboardSelection: (
    editor: Editor,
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
  new WeakMap<CompiledPlugins, Features>();

export function inputFeatures(editor: Editor): Features {
  const { plugins } = editor.state;
  return getOrInit(compiled, plugins, () => {
    const entries: Array<FeatureStage | InputStage> =
      getFacetByName<
        ReadonlyMap<string, ReadonlyArray<{ readonly component: unknown }>>
      >(plugins, 'platejs:slot')
        ?.get('inputStages')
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
