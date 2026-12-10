import {
  type Descendant,
  type Element,
  ElementApi,
  type Node,
  TextApi,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { failInvariant } from '../internal/fail-invariant';
import { getDefined } from '../internal/get-defined';
import { inheritNodeKey } from '../utils/node-keys';
import type { NodeList } from './change/document-index';
import type { CompiledSchemaContentProgram } from './schema-compiler';
import type { RepresentationRepairSink } from './slice-fit/fit-report';
import { textPropertiesEqual } from './value-codec';

type Text = Extract<Descendant, { text: string }>;
type InlineSchema = Readonly<{
  allowsUnknownInline?: boolean;
  isInline: (node: Node) => boolean;
  isOpaqueUnknownElement?: (node: Element) => boolean;
}>;

type ContentKind = 'blocks' | 'text';

/**
 * Where completion builds an element: prefix slot `prefix`, or the `min`th
 * element a minimum adds past the prefix, counted from 0 in build order.
 */
export type ConstructionSlot =
  | Readonly<{ prefix: number }>
  | Readonly<{ min: number }>;

/**
 * The stored element a build of `type` at `slot` takes instead of building
 * one, or null when it builds its own.
 */
export type ConstructionTake = (
  type: string,
  slot: ConstructionSlot
) => Element | null;

/**
 * The schema a completion builds through, already bound to the completed
 * element's site: `create` builds an element there at `slot` in its
 * canonical empty form, and `fitsPrefix` reads a child against one prefix
 * slot there.
 */
export type ContentCompletionSchema = InlineSchema &
  Readonly<{
    create: (
      type: string,
      properties: Readonly<Record<string, unknown>> | undefined,
      slot: ConstructionSlot
    ) => Element;
    fitsPrefix: (child: Descendant, slot: number) => boolean;
  }>;

export type ContentCompletion = Readonly<{
  built: ReadonlyArray<
    Readonly<{
      index: number;
      node: Element;
      slot: ConstructionSlot;
    }>
  >;
  children: readonly Descendant[];
}>;

const sameChildren = (
  canonical: readonly Descendant[],
  children: readonly Descendant[]
) =>
  canonical.length === children.length &&
  canonical.every((child, index) => child === children[index]);

const plainEmptyText = (
  text: Text,
  drops: (key: string, value: unknown) => boolean,
  editor?: Editor
): Text => {
  const entries = Object.entries(text);
  const kept = entries.filter(
    ([key, value]) => key === 'text' || !drops(key, value)
  );

  if (kept.length === entries.length) return text;

  const plain = Object.fromEntries(kept) as Text;

  inheritNodeKey(plain, text, editor);

  return plain;
};

const isInlineNode = (schema: InlineSchema, node: Descendant | undefined) =>
  node !== undefined &&
  ElementApi.isElement(node) &&
  (schema.isInline(node) ||
    (schema.allowsUnknownInline === true &&
      schema.isOpaqueUnknownElement?.(node) === true));

const collectInlineContent = (
  schema: InlineSchema,
  node: Descendant
): Descendant[] => {
  if (TextApi.isText(node) || isInlineNode(schema, node)) return [node];

  return (node.children as Descendant[]).flatMap((child) =>
    collectInlineContent(schema, child)
  );
};

const mergeText = (left: Text, right: Text, editor?: Editor) => {
  const merged = { ...left, text: left.text + right.text };

  inheritNodeKey(merged, left, editor);

  return merged;
};

const runMerger = (
  editor: Editor | undefined,
  report: RepresentationRepairSink | undefined
) => {
  const runs = new Map<Descendant, Descendant[]>();

  return {
    flush: () => {
      for (const [output, inputs] of runs) {
        report?.({ code: 'merge-text', inputs, output });
      }
    },
    merge: (previous: Text, child: Text) => {
      const text = mergeText(previous, child, editor);

      if (report) {
        const inputs = runs.get(previous) ?? [previous];

        inputs.push(child);
        runs.delete(previous);
        runs.set(text, inputs);
      }

      return text;
    },
  };
};

export const admitsEmptyText = (content: CompiledSchemaContentProgram) =>
  content.allowsText && (content.max === null || content.max > 0);

/**
 * The texts between two inline elements, or between one and the edge of the
 * children. `before` and `after` are those inline elements, a sibling text
 * when the run goes on past a window, or undefined at the element's edge.
 */
type TextRun = Readonly<{
  after: Descendant | undefined;
  before: Descendant | undefined;
  texts: readonly Text[];
}>;

const splitAtInlines = (
  content: readonly Descendant[],
  before: Descendant | undefined,
  after: Descendant | undefined
) => {
  const inlines: Descendant[] = [];
  const runs: TextRun[] = [];
  let texts: Text[] = [];

  for (const child of content) {
    if (TextApi.isText(child)) {
      texts.push(child);
      continue;
    }
    runs.push({ after: child, before: inlines.at(-1) ?? before, texts });
    inlines.push(child);
    texts = [];
  }
  runs.push({ after, before: inlines.at(-1) ?? before, texts });

  return { inlines, runs };
};

/**
 * The one place that decides which empty texts survive, read off one run. A
 * run with letters keeps no empty text but a protected spacer at its edge. A
 * run without letters keeps or builds exactly one where an inline element
 * needs a spacer or the line needs an anchor, unless a sibling text past the
 * window holds that place.
 */
const keptTexts = (
  { after, before, texts }: TextRun,
  {
    anchorsLine,
    dropsFromEmptyText,
    editor,
    fillsEmpty,
    preserveInlineSpacersAdjacentTo,
    report,
    schema,
  }: Readonly<{
    anchorsLine: boolean;
    dropsFromEmptyText?: (key: string, value: unknown) => boolean;
    editor?: Editor;
    fillsEmpty: boolean;
    preserveInlineSpacersAdjacentTo?: ReadonlySet<Descendant>;
    report?: RepresentationRepairSink;
    schema: InlineSchema;
  }>
): Text[] => {
  const protects = (node: Descendant | undefined) =>
    node !== undefined &&
    isInlineNode(schema, node) &&
    preserveInlineSpacersAdjacentTo?.has(node) === true;
  const protectedAt = (index: number) =>
    texts[index]?.text === '' &&
    ((index === 0 && protects(before)) ||
      (index === texts.length - 1 && protects(after)));
  const spaces = isInlineNode(schema, before) || isInlineNode(schema, after);
  const needsOne =
    !TextApi.isText(before) &&
    !TextApi.isText(after) &&
    (spaces || anchorsLine) &&
    texts.every((text, index) => text.text === '' && !protectedAt(index));
  const survivor = !needsOne
    ? -1
    : isInlineNode(schema, before)
      ? 0
      : isInlineNode(schema, after) || texts.length === 1
        ? texts.length - 1
        : -1;
  const kept = texts.filter((text, index) => {
    if (text.text !== '' || index === survivor || protectedAt(index)) {
      return true;
    }
    report?.({ code: 'remove-empty-text', inputs: [text] });

    return false;
  });

  if (kept.length === 0 && needsOne && (spaces || fillsEmpty)) {
    const text = { text: '' };

    report?.({
      code: spaces ? 'insert-inline-spacer' : 'insert-empty-text',
      inputs: [],
      output: text,
    });

    return [text];
  }

  return kept.map((text) => {
    if (text.text !== '' || !dropsFromEmptyText) return text;

    const plain = plainEmptyText(text, dropsFromEmptyText, editor);

    if (plain !== text) {
      report?.({
        code: 'omit-empty-text-property',
        inputs: [text],
        output: plain,
        properties: Object.keys(text).filter(
          (key) => !Object.hasOwn(plain, key)
        ),
      });
    }

    return plain;
  });
};

export const canonicalizeInlineChildren = (
  children: readonly Descendant[],
  {
    dropsFromEmptyText,
    editor,
    fillsEmpty = true,
    flattenInto,
    preserveInlineSpacersAdjacentTo,
    report,
    schema,
    siblingAfter: after,
    siblingBefore: before,
  }: Readonly<{
    dropsFromEmptyText?: (key: string, value: unknown) => boolean;
    editor?: Editor;
    fillsEmpty?: boolean;
    flattenInto?: Element;
    preserveInlineSpacersAdjacentTo?: ReadonlySet<Descendant>;
    report?: RepresentationRepairSink;
    schema: InlineSchema;
    siblingAfter?: Descendant;
    siblingBefore?: Descendant;
  }>
) => {
  if (
    before === undefined &&
    after === undefined &&
    children.length === 1 &&
    TextApi.isText(children[0]) &&
    children[0].text.length > 0
  ) {
    return children;
  }

  const flattened = children.flatMap((child) => {
    if (TextApi.isText(child) || isInlineNode(schema, child)) return [child];

    const content = collectInlineContent(schema, child);

    report?.(
      content.length > 0
        ? {
            code: 'flatten-block-content',
            impact: 'lossy',
            inputs: [child],
            into: flattenInto,
          }
        : {
            code: 'remove-noncanonical-child',
            impact: 'lossy',
            inputs: [child],
          }
    );

    return content;
  });
  const { inlines, runs } = splitAtInlines(flattened, before, after);
  const site = {
    anchorsLine:
      inlines.length === 0 && before === undefined && after === undefined,
    dropsFromEmptyText,
    editor,
    fillsEmpty,
    preserveInlineSpacersAdjacentTo,
    report,
    schema,
  };
  const canonical: Descendant[] = [];
  const merger = runMerger(editor, report);

  for (const [index, run] of runs.entries()) {
    for (const text of keptTexts(run, site)) {
      const previous = canonical.at(-1);

      if (
        TextApi.isText(previous) &&
        previous.text !== '' &&
        text.text !== '' &&
        textPropertiesEqual(previous, text)
      ) {
        canonical[canonical.length - 1] = merger.merge(previous, text);
      } else {
        canonical.push(text);
      }
    }

    const inline = inlines[index];

    if (inline) canonical.push(inline);
  }
  merger.flush();

  return sameChildren(canonical, children) ? children : canonical;
};

export const contentKindOf = (
  content: CompiledSchemaContentProgram
): ContentKind => (content.allowsText ? 'text' : 'blocks');

type RunOptions = Readonly<{
  dropsFromEmptyText?: (key: string, value: unknown) => boolean;
  editor?: Editor;
  flattenInto?: Element;
  preserveInlineSpacersAdjacentTo?: ReadonlySet<Descendant>;
  report?: RepresentationRepairSink;
  schema: InlineSchema;
}>;

export const canonicalizeContentChildren = (
  children: readonly Descendant[],
  content: CompiledSchemaContentProgram,
  options: RunOptions
): readonly Descendant[] => {
  if (contentKindOf(content) === 'blocks') return children;

  const schema = content.allowsUnknownElements
    ? { ...options.schema, allowsUnknownInline: true }
    : options.schema;

  return canonicalizeInlineChildren(children, {
    ...options,
    fillsEmpty: admitsEmptyText(content),
    schema,
  });
};

export type PrefixOccupantFate = 'displaced' | 'joined' | 'kept';

export type OrderedPrefixEvent<N = unknown> = Readonly<{
  kind: 'join' | 'remove';
  node: N;
}>;

/**
 * Computes which start occupants at one container level contract (leaving no
 * vacated prefix slot behind) given the exact chronological sequence of `join`
 * and `remove` events:
 *
 * - A `join` always contracts its node, shifting later start occupants left.
 * - A `remove` contracts its node only when its live position at the moment of
 *   removal (`startIndex - earlierContractionsBefore`) is `>= slots` (strictly
 *   past the prefix slots). A removal from inside the prefix vacates its slot.
 */
export const computeOrderedPrefixContractions = <N>(
  start: readonly N[],
  slots: number,
  events: ReadonlyArray<OrderedPrefixEvent<N>>
): ReadonlySet<N> => {
  if (events.length === 0) return new Set();

  const indexOf = new Map<N, number>();

  for (let i = 0; i < start.length; i += 1) {
    indexOf.set(start[i], i);
  }

  const contracted = new Set<N>();
  const contractedIndices: number[] = [];

  for (const event of events) {
    const startIndex = indexOf.get(event.node);

    if (startIndex === undefined || contracted.has(event.node)) continue;

    if (event.kind === 'join') {
      contracted.add(event.node);
      contractedIndices.push(startIndex);
    } else {
      let shiftedBefore = 0;

      for (const prev of contractedIndices) {
        if (prev < startIndex) shiftedBefore += 1;
      }
      if (startIndex - shiftedBefore >= slots) {
        contracted.add(event.node);
        contractedIndices.push(startIndex);
      }
    }
  }

  return contracted;
};

type CompletionInput = Readonly<{
  children: NodeList<Descendant>;
  content: CompiledSchemaContentProgram;
  dropsFromEmptyText?: (key: string, value: unknown) => boolean;
  editing?: Readonly<{
    occupant: (slot: number, candidate: Descendant) => PrefixOccupantFate;
    vacatedProperties?: (
      slot: number
    ) => Readonly<Record<string, unknown>> | undefined;
  }>;
  editor?: Editor;
  /** False for a root, which takes no empty text and no inline runs. */
  element: boolean;
  preserveInlineSpacersAdjacentTo?: ReadonlySet<Descendant>;
  report?: RepresentationRepairSink;
  schema: ContentCompletionSchema;
}>;

const startCompletion = ({
  children,
  content,
  editing,
  element,
  schema,
}: CompletionInput) => {
  const remainder = content.remainder ?? content;
  const built: Element[] = [];
  const required: Descendant[] = [];
  const builtSlots = new Map<Element, ConstructionSlot>();
  const inserted = new Set<Descendant>();
  let consumed = 0;

  for (const [slot, prefix] of (content.prefix ?? []).entries()) {
    const candidate = children.at(consumed);
    const fate = candidate && editing?.occupant(slot, candidate);

    if (
      candidate &&
      fate !== 'displaced' &&
      schema.fitsPrefix(candidate, slot)
    ) {
      required.push(candidate);
      consumed += 1;
      continue;
    }
    if (fate === 'kept') return null;

    const kept = editing?.vacatedProperties?.(slot);
    const node = schema.create(
      prefix.type,
      kept ? { ...prefix.properties, ...kept } : prefix.properties,
      { prefix: slot }
    );

    builtSlots.set(node, { prefix: slot });
    inserted.add(node);
    built.push(node);
    required.push(node);
  }

  const remaining = children.length - consumed;
  const emptyText: Text | null =
    remaining === 0 && element && admitsEmptyText(remainder)
      ? { text: '' }
      : null;

  if (
    built.length === 0 &&
    !emptyText &&
    required.length + remaining >= content.min
  ) {
    return null;
  }

  return { built, builtSlots, consumed, emptyText, inserted, required };
};

/**
 * Whether completion returns `children` as they are, read through the prefix
 * slots and the count only, so a root needs no array.
 */
export const holdsContent = (input: CompletionInput) =>
  startCompletion(input) === null;

export const completeContent = (
  input: CompletionInput & Readonly<{ children: readonly Descendant[] }>
): ContentCompletion => {
  const {
    children,
    content,
    dropsFromEmptyText,
    editor,
    element,
    preserveInlineSpacersAdjacentTo,
    report,
    schema,
  } = input;
  const started = startCompletion(input);

  if (!started) return { built: [], children };

  const { built, builtSlots, consumed, emptyText, inserted, required } =
    started;
  const remainder = content.remainder ?? content;
  let rest: readonly Descendant[] = emptyText
    ? [emptyText]
    : children.slice(consumed);
  const count = () => required.length + rest.length;
  let ordinal = 0;

  while (count() < content.min) {
    const plan = remainder.defaultPlan;

    if (!plan) {
      throw new Error(
        `Editor ${element ? 'element' : 'root'} content requires defaultable content.`
      );
    }

    const unit: Descendant =
      plan.kind === 'text'
        ? { text: '' }
        : schema.create(plan.type, plan.properties, { min: ordinal });
    const next = element
      ? canonicalizeContentChildren([...rest, unit], remainder, {
          dropsFromEmptyText,
          editor,
          preserveInlineSpacersAdjacentTo,
          report,
          schema,
        })
      : [...rest, unit];

    if (
      ElementApi.isElement(unit)
        ? !next.includes(unit)
        : next.length <= rest.length
    ) {
      failInvariant(
        `a text unit merged into a trailing text below a minimum of ${content.min}, which the compiler refuses`
      );
    }
    if (ElementApi.isElement(unit)) {
      built.push(unit);
      builtSlots.set(unit, { min: ordinal });
      ordinal += 1;
    }
    inserted.add(unit);
    rest = next;
  }

  const completed = [...required, ...rest];

  if (report) {
    for (const node of completed) {
      if (node === emptyText) {
        report({ code: 'insert-empty-text', inputs: [], output: node });
      } else if (inserted.has(node)) {
        report({ code: 'insert-required-content', inputs: [], output: node });
      }
    }
  }

  return {
    built: built.map((node) => ({
      index: completed.indexOf(node),
      node,
      slot: getDefined(builtSlots.get(node)),
    })),
    children: completed,
  };
};
