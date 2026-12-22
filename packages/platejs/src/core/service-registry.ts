import type { EditorSurfaceRuntime } from './commit-pipeline';
import type { Editor, EditorRead } from './editor-types';
import type { Transaction } from './tx';
import type { Commit, Point, Step } from './types';

export interface InputRulesService {
  readonly afterInputCommit: (commit: Commit) => void;
  readonly armRevert: (
    rt: EditorSurfaceRuntime,
    tx: Transaction,
    start: number
  ) => void;
  readonly dispatchInput: (
    rt: EditorSurfaceRuntime,
    tx: Transaction,
    target: 'insertBreak' | 'insertData' | 'insertText',
    text: string,
    proceed: (replacement?: unknown) => void,
    data?: {
      readonly getData?: (type: string) => string;
      readonly types?: readonly string[];
    },
    at?: unknown
  ) => void;
  readonly isActive: (editor: Editor) => boolean;
  readonly revertInput: (rt: EditorSurfaceRuntime, tx: Transaction) => boolean;
  readonly runKitInputRules: (
    editor: Editor,
    read: EditorRead,
    trigger: 'insert' | 'paste',
    point: Point,
    root?: string,
    overrideText?: string,
    tx?: Transaction
  ) => boolean;
}

export interface TransferFormatsService {
  readonly compile: typeof import('./transfer-formats').compileTransferFormats;
  readonly decode: typeof import('./transfer-formats').decodePluginTransferFormats;
  readonly snapshot: typeof import('./transfer-formats').snapshotTransferFormats;
}

export interface RichKitCompiler {
  readonly createSession: (
    seen: Map<string, any>,
    mergedSchemaDraft: Record<string, unknown>,
    schemaDefs: any[],
    nodeTypeOwners: Map<string, string>,
    codecs: Map<string, Map<string, any>>,
    setHasMergedSchemaConfig: () => void
  ) => {
    readonly finalize: () => void;
    readonly processEntry: (entry: any) => {
      readonly rawDocSchema: Record<string, unknown> | null;
      readonly schemaNode: any;
    };
    readonly processFormats: (
      entry: any,
      schemaNode: any,
      rawDocSchema: Record<string, unknown> | null,
      nodeType: string,
      isLeafPlugin: boolean
    ) => void;
  };
  readonly mergeSiblingHandles: (existing: any, incoming: any) => any;
}

export interface RichRuntimeHelpers {
  readonly applyCopyPropertyPolicies: (d: any, list: readonly any[]) => any[];
  readonly applyKitInjectsToSpec: (...args: any[]) => any;
  readonly clearTableCellsInSubtree: (
    draft: any,
    path: any,
    root?: string
  ) => void;
  readonly extractPlainText: (
    nodes: readonly any[],
    isInlineLike: (n: any) => boolean,
    encodeNode?: (
      node: any,
      parent: any,
      path: readonly number[]
    ) => string | undefined
  ) => string;
  readonly fillMissingContentRoots: (doc: any, schema: any) => any;
  readonly forEachInjectProp: (...args: any[]) => void;
  readonly getListKind: (el: any) => 'bulleted' | 'numbered' | 'task' | null;
  readonly injectProps: (...args: any[]) => any;
  readonly normalizeInitialRecords: (...args: any[]) => any;
  readonly rebaseList: (...args: any[]) => any;
  readonly replaceGridSlice: (
    tx: any,
    draft: any,
    targetSel: any,
    nodes: readonly any[],
    selRoot: string | undefined
  ) => boolean;
  readonly rootsFork: (...args: any[]) => void;
  readonly runPluginCorrections: (...args: any[]) => void;
  readonly validateCommitSchemaSteps: (...args: any[]) => Error | null;
  readonly validateStepsSchemaProps: (...args: any[]) => boolean;
}

export type ViewFactory = (
  editor: any,
  options?: Record<string, unknown>
) => any;

export const inputSteps =
  /*#__PURE__*/
  new WeakMap<object, () => readonly Step[]>();

let inputRules: InputRulesService | undefined;
let transferFormats: TransferFormatsService | undefined;
let decisionRepairs: typeof import('./element-ids').decisionRepairs | undefined;
let setRootSelection:
  | typeof import('./verbs/selection').settleSetRootSelection
  | undefined;
let richPlugin: ((host: any, shared: any) => any) | undefined;
let richKit: RichKitCompiler | undefined;
let richSchema: ((ctx: any) => any) | undefined;
let richRuntime: RichRuntimeHelpers | undefined;
let viewFactory: ViewFactory | undefined;
let viewFactoryPriority = 0;

export const registerInputRulesService = (s: InputRulesService) => {
  inputRules = s;
};
export const getInputRulesService = () => inputRules;
export const registerTransferFormatsService = (s: TransferFormatsService) => {
  transferFormats = s;
};
export const getTransferFormatsService = () => transferFormats;
export const registerDecisionRepairs = (
  fn: NonNullable<typeof decisionRepairs>
) => {
  decisionRepairs = fn;
};
export const getDecisionRepairs = () => decisionRepairs;
export const registerSetRootSelection = (
  fn: NonNullable<typeof setRootSelection>
) => {
  setRootSelection = fn;
};
export const getSetRootSelection = () => setRootSelection;
export const registerRichPluginExtension = (
  fn: (host: any, shared: any) => any
) => {
  richPlugin = fn;
};
export const getRichPluginExtension = () => richPlugin;
export const registerRichKitCompiler = (c: RichKitCompiler) => {
  richKit = c;
};
export const getRichKitCompiler = () => richKit;
export const registerRichSchemaCompiler = (fn: (ctx: any) => any) => {
  richSchema = fn;
};
export const getRichSchemaCompiler = () => richSchema;
export const registerRichRuntimeHelpers = (h: RichRuntimeHelpers) => {
  richRuntime = h;
};
export const getRichRuntimeHelpers = () => richRuntime;
export const registerViewFactory = (fn: ViewFactory, priority = 1) => {
  if (priority >= viewFactoryPriority) {
    viewFactory = fn;
    viewFactoryPriority = priority;
  }
};
export const getViewFactory = () => viewFactory;
