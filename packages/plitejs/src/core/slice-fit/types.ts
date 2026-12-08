import type {
  ContentSlice,
  Descendant,
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorElementBehavior,
  Element,
  NamedRootKey,
  Path,
  Range,
  RootKey,
  Selection,
  Value,
} from '../../interfaces';
import type { ChangeDraft, DocumentChangeStep } from '../change/builder';
import type { DocumentIndex } from '../change/document-index';
import type {
  DocumentPropertyContext,
  RootChange,
} from '../change/root-change';
import type { JsonNode } from '../change/tokens';
import type { RepresentationSchema } from '../representation';
import type {
  CompiledEditorSchema,
  CompiledSchemaContentProgram,
  CompiledSchemaElement,
} from '../schema-compiler';
import type { EditorSchemaRepair } from './fit-report';
import type {
  ClosedFitOriginTracker,
  FitLanding,
  RootFitPathProvenance,
} from './provenance';

export type InternalSliceFitTarget =
  | Readonly<{
      at: Range;
      contentBounds?: Readonly<{ from: number; to: number }>;
      byLook?: 'carry' | 'commit';
      exactBounds?: Readonly<{ from: number; to: number }>;
      fitLanding?: FitLanding;
      kind: 'range';
      /** The paste this fit writes part of, which may write several fits. */
      paste?: object;
      replaceEmptyBlock?: true;
      reportLanding?: true;
    }>
  | Readonly<{
      kind: 'root';
      report?: Readonly<{
        provenance: RootFitPathProvenance;
        repairs: EditorSchemaRepair[];
      }>;
      ranges?: readonly Range[];
      root: RootKey;
      selection?: NonNullable<Selection>;
      omitSelectionSpacers?: true;
    }>;

export type InternalSliceFitOptions = Readonly<{
  apply?: (
    step: DocumentChangeStep,
    selection?: NonNullable<Selection>,
    landing?: Range | null,
    ranges?: ReadonlyArray<Range | null>
  ) => void;
  builder: ChangeDraft;
  target: InternalSliceFitTarget;
}>;

export type SliceFitRuntimeTargetOptions = Readonly<{
  ancestors?: readonly Element[];
  fitOrigins?: ClosedFitOriginTracker;
  path?: readonly number[];
  report?: Readonly<{
    inputsOf: (node: Descendant) => readonly Path[];
    repairs: EditorSchemaRepair[];
  }>;
  root?: RootKey;
}>;

export type InternalSlicePlacementFit = Readonly<{
  at: Range;
  bounds: Readonly<{ from: number; to: number }>;
  parentPath: Path;
  slice: ContentSlice;
}>;

export type InternalSlicePlacementsFitOptions = Readonly<{
  apply?: (
    step: DocumentChangeStep,
    selection?: NonNullable<Selection>
  ) => void;
  builder: ChangeDraft;
  root: RootKey;
}>;

export type InternalSlicePlacementsFitResult =
  | 'fallback'
  | 'fitted'
  | 'invalid';

export type CompiledSliceFitter = Readonly<{
  fit: (slice: ContentSlice, options: InternalSliceFitOptions) => boolean;
  fitClosedBlock: (
    block: Element,
    options: SliceFitRuntimeTargetOptions
  ) => Element | null;
  fitDirectContent: (
    schema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    children: readonly Descendant[],
    ancestors: readonly Element[],
    options: SliceFitRuntimeTargetOptions
  ) => readonly Descendant[] | null;
  fitPlacements: (
    placements: readonly InternalSlicePlacementFit[],
    options: InternalSlicePlacementsFitOptions
  ) => InternalSlicePlacementsFitResult;
  fitContent: (
    slice: ContentSlice,
    options: Readonly<{ parent: Element; root?: RootKey }>
  ) => readonly Descendant[] | null;
  findWrapping: (
    parent: Element,
    child: Descendant
  ) => readonly string[] | null;
  revision: number;
  schema: CompiledEditorSchema | null;
}>;

export type SliceFitterDependencies<V extends Value> = Readonly<{
  canContain: (parent: Element, child: Descendant) => boolean;
  contentAllows: (
    schema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    child: Descendant
  ) => boolean;
  contentAllowsAt: (
    schema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    child: Descendant,
    index: number,
    options?: SliceFitRuntimeTargetOptions
  ) => boolean;
  createDeclarativeAndFill: (
    schema: CompiledEditorSchema,
    type: string,
    properties?: Readonly<Record<string, unknown>>,
    creating?: ReadonlySet<string>,
    options?: SliceFitRuntimeTargetOptions,
    filled?: readonly Descendant[]
  ) => Element;
  editorRootLabel: (root: string) => string;
  elementUsesInlineContent: (element: Element) => boolean;
  getCompiledElement: (
    element: Readonly<{ type?: unknown }>
  ) => CompiledSchemaElement | null;
  getDescendant: (
    children: readonly Descendant[],
    path: readonly number[]
  ) => Descendant | null;
  getDocumentRoot: (
    value: EditorDocumentValue,
    root: string
  ) => readonly Descendant[];
  getDocumentRootProgram: (
    schema: CompiledEditorSchema,
    root: RootKey,
    value?: EditorDocumentValue
  ) => CompiledSchemaContentProgram | null | undefined;
  getEditor: () => Editor<V>;
  getElementAncestors: (
    children: readonly Descendant[],
    path: readonly number[],
    options?: Readonly<{ includeTarget?: boolean }>
  ) => readonly Element[];
  getElementBehavior: (element: Element) => EditorElementBehavior;
  getElementContentRoots: (
    element: Element
  ) => Readonly<Record<string, NamedRootKey>>;
  getElementSlicePolicy: (element: Element) => CompiledSchemaElement['slice'];
  getElementType: (element: Readonly<{ type?: unknown }>) => string | null;
  indexConstructedRoot: (
    input: Readonly<{
      after: DocumentIndex;
      before: DocumentIndex;
      change?: RootChange;
      root: RootKey;
    }>
  ) => void;
  isSetValuedProperty: (
    node: JsonNode,
    key: string,
    context: DocumentPropertyContext
  ) => boolean;
  nodePropertiesEqual: (
    left: Readonly<Record<string, unknown>>,
    right: Readonly<Record<string, unknown>>,
    contentKey: 'children' | 'text',
    rightKeys: readonly string[]
  ) => boolean;
  revision: number;
  schema: CompiledEditorSchema | null;
  schemaApi: RepresentationSchema;
  structurallyEqual: (left: unknown, right: unknown) => boolean;
  validateDeclarativeChildren: (
    children: readonly Descendant[],
    schema: CompiledEditorSchema,
    root: RootKey,
    ancestors: readonly Element[],
    parentPath: readonly number[],
    openAncestorBoundary?: boolean
  ) => void;
  validateSliceVocabulary: (children: readonly Descendant[]) => void;
  generateReservedElementId?: () => string | undefined;
}>;

export type SliceFitterDelegate = Pick<
  CompiledSliceFitter,
  | 'fit'
  | 'fitClosedBlock'
  | 'fitDirectContent'
  | 'fitPlacements'
  | 'fitContent'
  | 'findWrapping'
>;

export type FitToken = DocumentIndex['tokens']['tokens'][number];

export type FitOpenToken = Extract<FitToken, { kind: 'open' }>;
