import { createEditorViewRuntime } from '../editor-runtime-view';
import type {
  ContentSlice,
  Editor,
  EditorStateView,
  TransactionSpec,
  Value,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import { NodeApi } from '../interfaces/node';
import { getDefined } from '../internal/get-defined';
import { ContentSlice as ContentSliceValue } from './content-slice';
import { isDocumentView, isDocumentViewReading } from './document-view-read';
import type { ReplaceSliceCommand } from './editor-commands';
import { editorReads } from './editor-reads';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorSchema,
} from './editor-runtime';
import { getCompiledEditorSchemaFromApi } from './editor-schema';
import { limitSliceToLength, sliceFitsLength } from './insert-limit';
import { renewCopy, type RenewedCopy } from './landed-names';
import { MAIN_ROOT_KEY, toPublicRoot } from './public-root';
import {
  fitSliceAtSite,
  isPlainTextSliceFitSite,
  readAtSliceFitSite,
  resolveSliceFitSite,
  type SliceFitSite,
} from './public-state';
import { executeEditorRead } from './read-registry';
import { dissolveOpenEndMatter } from './slice-end-matter';
import { identityKeysOf, replacesEmptyBlockHead } from './slice-fit/edge-plan';
import type { FitLanding } from './slice-fit/provenance';
import type { RenewedContentSlice } from './slice-identities';
import type {
  SliceLanding,
  SliceLandingInput,
  SliceLandingTarget,
} from './slice-landing-types';

export type PastePlan = Readonly<{
  copy: RenewedCopy | null;
  defaultReplaceEmpty?: true;
  drop?: true;
  emptyBlockReplacement: ContentSlice | null;
  inputCut: boolean;
  landingCut: boolean;
  site: SliceFitSite;
  slice: ContentSlice | null;
}>;

export const readSliceLanding = <V extends Value>(
  editor: Editor<V>,
  input: SliceLandingInput
): SliceLanding => {
  const { root } = input.target;
  const editorRoot = toPublicRoot(getEditorRuntimeRoot(editor));

  return executeEditorRead(
    editor,
    editorReads.slice.landing,
    input,
    ({ slice }): SliceLanding => ({ slice }),
    isDocumentViewReading(editor) && !isDocumentView(editor)
      ? undefined
      : () =>
          root === editorRoot
            ? editor
            : createEditorViewRuntime(
                editor,
                root === undefined ? {} : { root }
              )
  );
};

const extractInlinePlainText = (
  schema: ReturnType<typeof getEditorSchema>,
  node: Descendant,
  state: { sawVoid: boolean }
): string => {
  if (NodeApi.isText(node)) return node.text;
  if (!NodeApi.isElement(node)) return '';
  if (schema.isVoid(node)) {
    state.sawVoid = true;
    return '';
  }

  return node.children
    .map((child) => extractInlinePlainText(schema, child, state))
    .join('');
};

const extractPlainText = (
  schema: ReturnType<typeof getEditorSchema>,
  nodes: readonly Descendant[],
  state: { sawVoid: boolean }
): string[] => {
  const lines: string[] = [];
  let inlineBuffer: string[] | null = null;
  const flushInline = () => {
    if (inlineBuffer !== null) {
      lines.push(inlineBuffer.join(''));
      inlineBuffer = null;
    }
  };

  for (const node of nodes) {
    if (
      NodeApi.isText(node) ||
      (NodeApi.isElement(node) && schema.isInline(node))
    ) {
      inlineBuffer ??= [];
      inlineBuffer.push(extractInlinePlainText(schema, node, state));
      continue;
    }

    flushInline();
    if (NodeApi.isElement(node)) {
      if (schema.isVoid(node)) {
        state.sawVoid = true;
      } else {
        lines.push(...extractPlainText(schema, node.children, state));
      }
    }
  }

  flushInline();

  return lines;
};

export const planPaste = (
  editor: Editor,
  state: EditorStateView,
  input: ReplaceSliceCommand,
  intent: SliceLandingInput['intent'],
  internal: Readonly<{ drop?: true }> = {}
): PastePlan | false => {
  const site = resolveSliceFitSite(editor, state, input.options);

  if (!site) return false;

  let incomingSlice = input.slice;

  if (
    intent !== 'move' &&
    input.slice.content.length > 0 &&
    isPlainTextSliceFitSite(editor, site)
  ) {
    const extracted = { sawVoid: false };
    const lines = extractPlainText(
      getEditorSchema(editor),
      input.slice.content,
      extracted
    );
    const plainText = lines.join('\n');

    if (lines.length === 0 || (plainText.length === 0 && extracted.sawVoid)) {
      return false;
    }

    incomingSlice = ContentSliceValue.closed([{ text: plainText }]);
  }
  const copy = renewCopy(editor, incomingSlice);
  const dissolve = (slice: ContentSlice) =>
    internal.drop
      ? slice
      : dissolveOpenEndMatter(
          slice,
          getCompiledEditorSchemaFromApi(getEditorSchema(editor))
        );
  const source = dissolve(copy?.slice ?? incomingSlice);
  const limited = limitSliceToLength(source, site.remainingLength);

  if (limited.content.length === 0 && incomingSlice.content.length > 0) {
    return {
      copy,
      ...(internal.drop ? { drop: true } : {}),
      emptyBlockReplacement: null,
      inputCut: true,
      landingCut: false,
      site,
      slice: null,
    };
  }

  const { target } = site;
  const landed = readSliceLanding(editor, {
    intent,
    slice: limited,
    source: copy?.slice ?? incomingSlice,
    target,
  });
  const { replaceEmpty } = landed;
  const landingSource = dissolve(landed.slice);
  const slice = limitSliceToLength(landingSource, site.remainingLength);
  const defaultReplacement =
    !replaceEmpty && target.kind === 'empty' && slice.content.length > 0
      ? readAtSliceFitSite(editor, site, () =>
          defaultEmptyBlockReplacement(editor, target, slice)
        )
      : null;
  const effectiveReplaceEmpty = replaceEmpty ?? defaultReplacement;

  return {
    copy,
    ...(defaultReplacement ? { defaultReplaceEmpty: true as const } : {}),
    ...(internal.drop ? { drop: true } : {}),
    emptyBlockReplacement:
      target.kind === 'empty' && effectiveReplaceEmpty
        ? readAtSliceFitSite(editor, site, (rootState) =>
            prepareEmptyBlockReplacement(
              editor,
              rootState,
              target,
              effectiveReplaceEmpty,
              site.remainingLength,
              copy,
              intent
            )
          )
        : null,
    inputCut: limited !== source,
    landingCut: slice !== landingSource,
    site,
    slice:
      slice.content.length === 0 && landed.slice.content.length > 0
        ? null
        : slice,
  };
};

const TRACKED_PASTES = new WeakSet<object>();

export const withTrackedPastes = <T>(editor: Editor, run: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);

  TRACKED_PASTES.add(owner);
  try {
    return run();
  } finally {
    TRACKED_PASTES.delete(owner);
  }
};

export const writePaste = (
  editor: Editor,
  plan: PastePlan,
  requested: Readonly<{ fitLanding?: FitLanding; landing?: true }> = {}
):
  | Readonly<{
      lossy: boolean;
      renewed: RenewedContentSlice;
      spec: TransactionSpec;
      written: ContentSlice;
    }>
  | false => {
  const options = TRACKED_PASTES.has(getEditorRuntimeOwner(editor))
    ? { ...requested, landing: true as const }
    : requested;

  if (plan.emptyBlockReplacement) {
    const fit = fitSliceAtSite(editor, plan.site, plan.emptyBlockReplacement, {
      ...options,
      copy: plan.copy,
      ...(plan.drop ? { drop: true } : {}),
      replaceEmptyBlock: true,
    });

    if (fit) {
      return {
        lossy:
          plan.inputCut || (plan.defaultReplaceEmpty ? plan.landingCut : false),
        ...fit,
      };
    }
  }
  if (!plan.slice) return false;

  const fit = fitSliceAtSite(editor, plan.site, plan.slice, {
    ...options,
    copy: plan.copy,
    ...(plan.drop ? { drop: true } : {}),
  });

  return (
    fit && {
      lossy: plan.inputCut || plan.landingCut,
      ...fit,
    }
  );
};

const PASTE_LOSS_NOTES = new WeakMap<object, { lossy: boolean }>();

/** @internal */
export const notePasteLoss = (editor: EditorRuntimeCarrier, lossy: boolean) => {
  const note = PASTE_LOSS_NOTES.get(getEditorRuntimeOwner(editor));

  if (note) note.lossy = lossy;
};

/** @internal */
export const withoutPasteLossNotes = <T>(
  editor: EditorRuntimeCarrier,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const outer = PASTE_LOSS_NOTES.get(owner);

  if (outer === undefined) return fn();

  PASTE_LOSS_NOTES.delete(owner);
  try {
    return fn();
  } finally {
    PASTE_LOSS_NOTES.set(owner, outer);
  }
};

/** @internal */
export const capturePasteLoss = <T>(
  editor: EditorRuntimeCarrier,
  evaluate: () => T
): Readonly<{ lossy: boolean; result: T }> => {
  const owner = getEditorRuntimeOwner(editor);
  const outer = PASTE_LOSS_NOTES.get(owner);
  const note = { lossy: false };

  PASTE_LOSS_NOTES.set(owner, note);

  try {
    const result = evaluate();

    return { lossy: note.lossy, result };
  } finally {
    if (outer) PASTE_LOSS_NOTES.set(owner, outer);
    else PASTE_LOSS_NOTES.delete(owner);
  }
};

/** @internal */
export const captureSliceLanding = (
  editor: EditorRuntimeCarrier,
  evaluate: () => TransactionSpec | false
): Readonly<{ lossy: boolean; result: TransactionSpec | false }> => {
  const { lossy, result } = capturePasteLoss(editor, evaluate);

  return { lossy: result !== false && lossy, result };
};

const defaultEmptyBlockReplacement = (
  editor: Editor,
  target: Extract<SliceLandingTarget, { kind: 'empty' }>,
  slice: ContentSlice
): SliceLanding['replaceEmpty'] | null => {
  if (slice.openStart === 0 || slice.content.length <= 1) return null;

  const [head] = slice.content;

  if (!NodeApi.isElement(head)) return null;

  const [block, path] = target.block;

  if (head.type === block.type) return null;

  const schema = getEditorSchema(editor);
  const behavior = schema.getElementBehavior(head);

  if (
    behavior.inline ||
    behavior.void ||
    behavior.atom ||
    behavior.object ||
    behavior.isolating
  ) {
    return null;
  }

  const defaultChild = schema.tryCreateDefaultChild({
    at: path,
    root: target.root,
  });

  if (!NodeApi.isElement(defaultChild) || block.type !== defaultChild.type) {
    return null;
  }

  return {
    omitTargetProperties: Object.keys(NodeApi.extractProps(block)),
    slice,
  };
};

const prepareEmptyBlockReplacement = (
  editor: Editor,
  state: EditorStateView,
  target: Extract<SliceLandingTarget, { kind: 'empty' }>,
  {
    omitTargetProperties = [],
    slice,
  }: NonNullable<SliceLanding['replaceEmpty']>,
  remaining: number | undefined,
  copy: RenewedCopy | null,
  intent: SliceLandingInput['intent']
): ContentSlice | null => {
  const [head, ...rest] = slice.content;

  if (!sliceFitsLength(slice, remaining) || !NodeApi.isElement(head)) {
    return null;
  }
  const [block, path] = target.block;
  const schema = getEditorSchema(editor);
  const behavior = schema.getElementBehavior(head);
  const root = target.root ?? MAIN_ROOT_KEY;
  const replaces = replacesEmptyBlockHead(
    block,
    head,
    (node) => schema.getElementBehavior(node),
    intent === 'move'
  );
  const identityKeys = identityKeysOf(getCompiledEditorSchemaFromApi(schema));
  // The pasted head brings its own children, so only the block's own
  // properties go through the type change.
  const kept: Record<string, unknown> =
    behavior.object || behavior.void
      ? {}
      : NodeApi.extractProps(
          schema.elementForTypeChangeAt(
            { ...block, children: [] },
            head.type,
            path,
            root
          )
        );

  for (const key of omitTargetProperties) delete kept[key];
  if (replaces && identityKeys) {
    for (const key of identityKeys) delete kept[key];
  }
  const landedHead = { ...kept, ...head };

  for (const [key, sourceByDrawn] of copy?.sources ?? []) {
    const headWasDrawn = sourceByDrawn.has(head[key]);

    if (key in kept && headWasDrawn) landedHead[key] = kept[key];
  }
  const content = [landedHead, ...rest];
  const index = getDefined(path.at(-1));
  const parentEntry = state.nodes.parent(path);
  const parent =
    parentEntry && NodeApi.isElement(parentEntry[0]) ? parentEntry[0] : null;

  if (
    !schema.canContainAt(parent, landedHead, index, root) ||
    !schema.canPlaceAt(
      parent,
      parent
        ? parent.children
        : target.root === undefined
          ? state.children()
          : state.root(target.root),
      content,
      index,
      { removing: [index], root }
    )
  ) {
    return null;
  }

  return ContentSliceValue.withContent(slice, content, { open: 'closed' });
};
