import type {
  Descendant,
  EditorJsonValue,
  ElementNode,
  TextNode,
  Value,
} from 'platejs';
import type {
  EditorSchemaContract,
  EditorSchemaContractContentProgram,
  EditorSchemaContractElement,
} from 'platejs/compiler';

import {
  type ContractProperty,
  type EditorArbitraryOptions,
  type GenerationState,
  SAMPLE_WORDS,
  applyProperties,
  createContractIndex,
  createSeededRandom,
  gridRole,
  isDeepEqual,
  pickFrom,
  pickInt,
} from './arbitrary-schema';

export type {
  EditorArbitraryOptions,
  EditorArbitraryPropertyContext,
} from './arbitrary-schema';

/** Deterministic schema-derived Plate document generator. */
export type EditorArbitrary = Readonly<{
  /** Generate one deterministic schema-valid document for an integer seed. */
  generate: (seed: number) => Value;
  /** Generate one deterministic schema-valid block of a specific contract type. */
  generateBlock: (type: string, seed?: number) => ElementNode | null;
  /** Generate one schema-valid document using a caller-supplied `[0, 1)` PRNG. */
  next: (random: () => number) => Value;
}>;

/**
 * Create a deterministic, zero-dependency document generator derived from a
 * compiled `EditorSchemaContract`. Compose with `fast-check` using
 * `fc.integer().map(arbitrary.generate)`.
 */
export const createEditorArbitrary = (
  contract: EditorSchemaContract,
  options: EditorArbitraryOptions = {}
): EditorArbitrary => {
  const maxDepth = Math.max(1, Math.trunc(options.maxDepth ?? 3));
  const maxChildren = Math.max(1, Math.trunc(options.maxChildren ?? 4));
  const propertyValues = options.propertyValues ?? {};
  const { elementsByType, pickElementType, propertiesById, textPropsByParent } =
    createContractIndex(contract);

  const generateTextLeaf = (
    parentElement: EditorSchemaContractElement | null,
    text: string,
    allowMarks: boolean,
    state: GenerationState
  ): TextNode => {
    const leaf: Record<string, unknown> = { text };

    if (allowMarks && text.length > 0 && parentElement) {
      const allowedProps = textPropsByParent.get(parentElement.type) ?? [];

      applyProperties(
        leaf,
        allowedProps,
        new Set(),
        parentElement.type,
        'text',
        parentElement.behavior.contentMarks !== false,
        state
      );
    }

    return leaf as TextNode;
  };

  const generateTextChildren = (
    parentElement: EditorSchemaContractElement | null,
    program: EditorSchemaContractContentProgram,
    depth: number,
    state: GenerationState
  ): Descendant[] => {
    const inlineTypes = program.allowedElementTypes.filter((type) => {
      const child = elementsByType.get(type);

      return child !== undefined && child.behavior.inline;
    });
    const maxCount =
      program.max !== null
        ? Math.min(program.max, state.maxChildren)
        : state.maxChildren;
    const minCount = Math.max(1, program.min);
    const preferShallow = depth >= state.maxDepth;

    if (
      !preferShallow &&
      inlineTypes.length > 0 &&
      maxCount >= 3 &&
      state.random() < 0.3
    ) {
      const inlineType = pickFrom(state.random, inlineTypes);
      const inlineElement = generateElement(
        inlineType,
        depth + 1,
        state,
        undefined,
        undefined
      );

      if (inlineElement) {
        return [
          generateTextLeaf(
            parentElement,
            pickFrom(state.random, SAMPLE_WORDS),
            true,
            state
          ),
          inlineElement,
          generateTextLeaf(
            parentElement,
            pickFrom(state.random, SAMPLE_WORDS),
            false,
            state
          ),
        ];
      }
    }

    const leafCount = pickInt(
      state.random,
      minCount,
      Math.max(minCount, Math.min(2, maxCount))
    );
    const leaves: TextNode[] = [];

    for (let index = 0; index < leafCount; index += 1) {
      const word = pickFrom(state.random, SAMPLE_WORDS);
      const text = index === 0 ? word : ` ${word}`;
      const leaf = generateTextLeaf(parentElement, text, true, state);

      if (leaves.length > 0) {
        const prev = leaves.at(-1)!;
        const { text: _prevText, ...prevMarks } = prev;
        const { text: _nextText, ...nextMarks } = leaf;

        if (isDeepEqual(prevMarks, nextMarks)) {
          leaves[leaves.length - 1] = {
            ...prev,
            text: `${prev.text}${leaf.text}`,
          };
          continue;
        }
      }
      leaves.push(leaf);
    }

    return leaves;
  };

  const generateChildrenForProgram = (
    parentElement: EditorSchemaContractElement | null,
    program: EditorSchemaContractContentProgram,
    depth: number,
    state: GenerationState,
    fixedCount: number | undefined,
    gridColumns: number | undefined
  ): Descendant[] => {
    const children: Descendant[] = [];

    if (program.prefix && program.prefix.length > 0) {
      for (const slot of program.prefix) {
        const element = generateElement(
          slot.type,
          depth + 1,
          state,
          slot.properties,
          gridColumns
        );

        if (element) children.push(element);
      }

      if (program.remainder) {
        children.push(
          ...generateChildrenForProgram(
            parentElement,
            program.remainder,
            depth,
            state,
            undefined,
            gridColumns
          )
        );
      }

      return children;
    }

    const blockTypes = program.allowedElementTypes.filter((type) => {
      const child = elementsByType.get(type);

      return child !== undefined && !child.behavior.inline;
    });

    if (program.allowsText && blockTypes.length === 0) {
      return generateTextChildren(parentElement, program, depth, state);
    }

    const preferShallow = depth >= state.maxDepth;
    const minCount = Math.max(0, program.min);
    const upperBound =
      program.max !== null
        ? Math.min(program.max, Math.max(minCount, state.maxChildren))
        : Math.max(minCount, state.maxChildren);
    const targetCount =
      fixedCount !== undefined
        ? Math.max(
            minCount,
            program.max !== null
              ? Math.min(program.max, fixedCount)
              : fixedCount
          )
        : preferShallow
          ? Math.max(1, minCount)
          : pickInt(
              state.random,
              Math.max(1, minCount),
              Math.max(1, upperBound)
            );

    if (program.allowsText && preferShallow && minCount <= 1) {
      return generateTextChildren(parentElement, program, depth, state);
    }

    const defaultType =
      program.defaultPlan?.kind === 'element'
        ? program.defaultPlan.type
        : undefined;
    const defaultProps =
      program.defaultPlan?.kind === 'element'
        ? program.defaultPlan.properties
        : undefined;

    for (let index = 0; index < targetCount; index += 1) {
      const chosenType = pickElementType(
        blockTypes.length > 0 ? blockTypes : program.allowedElementTypes,
        defaultType,
        preferShallow,
        state.random
      );

      if (!chosenType) break;
      const nextGridColumns =
        gridRole(parentElement) === 'grid' ? gridColumns : undefined;
      const element = generateElement(
        chosenType,
        depth + 1,
        state,
        chosenType === defaultType ? defaultProps : undefined,
        nextGridColumns
      );

      if (element) children.push(element);
    }

    if (children.length === 0 && program.allowsText) {
      return [generateTextLeaf(parentElement, '', false, state)];
    }

    return children;
  };

  const generateElement = (
    type: string,
    depth: number,
    state: GenerationState,
    seedProperties: Readonly<Record<string, EditorJsonValue>> | undefined,
    inheritedGridColumns: number | undefined
  ): ElementNode | null => {
    const spec = elementsByType.get(type);

    if (!spec) return null;

    const node: Record<string, unknown> = {
      ...(seedProperties ? structuredClone(seedProperties) : {}),
      type,
    };

    const elementProperties = spec.propertyIds
      .map((id) => propertiesById.get(id))
      .filter(
        (property): property is ContractProperty => property !== undefined
      );
    const materialized = new Set(spec.construction.materializedPropertyIds);

    applyProperties(
      node,
      elementProperties,
      materialized,
      type,
      'element',
      true,
      state
    );

    if (spec.behavior.void) {
      node.children = [{ text: '' }];

      return node as ElementNode;
    }

    if (!spec.content) {
      node.children = [{ text: '' }];

      return node as ElementNode;
    }

    let fixedCount: number | undefined;
    let childGridColumns = inheritedGridColumns;

    const role = gridRole(spec);
    if (role === 'grid') {
      childGridColumns = pickInt(
        state.random,
        1,
        Math.min(3, state.maxChildren)
      );
      fixedCount = pickInt(state.random, 1, Math.min(3, state.maxChildren));
    } else if (role === 'row' && inheritedGridColumns) {
      fixedCount = inheritedGridColumns;
    }

    node.children = generateChildrenForProgram(
      spec,
      spec.content,
      depth,
      state,
      fixedCount,
      childGridColumns
    );

    return node as ElementNode;
  };

  const createState = (random: () => number): GenerationState => {
    let suffixCounter = 0;
    const uniqueCounters = new Map<string, number>();

    return {
      maxChildren,
      maxDepth,
      nextSuffix: () => {
        suffixCounter += 1;

        return suffixCounter;
      },
      nextUnique: (propertyId: string) => {
        const nextValue = (uniqueCounters.get(propertyId) ?? 0) + 1;

        uniqueCounters.set(propertyId, nextValue);

        return nextValue;
      },
      propertyValues,
      random,
    };
  };

  const next = (random: () => number): Value => {
    const children = generateChildrenForProgram(
      null,
      contract.primaryRoot.content,
      0,
      createState(random),
      undefined,
      undefined
    );

    return children.filter(
      (child): child is ElementNode =>
        typeof child === 'object' && child !== null && 'type' in child
    );
  };

  return Object.freeze({
    generate: (seed: number) => next(createSeededRandom(seed)),
    generateBlock: (type: string, seed = 1) =>
      generateElement(
        type,
        1,
        createState(createSeededRandom(seed)),
        undefined,
        undefined
      ),
    next,
  });
};
