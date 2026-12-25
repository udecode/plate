import type {
  Descendant,
  EditorJsonValue,
  ElementNode,
  TextNode,
} from 'platejs';
import type {
  EditorSchemaContractContentProgram,
  EditorSchemaContractElement,
} from 'platejs/compiler';

import {
  type ContractProperty,
  type GenerationState,
  SAMPLE_WORDS,
  applyProperties,
  isDeepEqual,
  pickFrom,
  pickInt,
} from './arbitrary-schema';

export type InlineElementGenerator = (
  type: string,
  depth: number,
  state: GenerationState,
  seedProperties: Readonly<Record<string, EditorJsonValue>> | undefined,
  inheritedGridColumns: number | undefined
) => ElementNode | null;

export const generateTextLeaf = (
  textPropsByParent: ReadonlyMap<string, readonly ContractProperty[]>,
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

export const generateTextChildren = (
  elementsByType: ReadonlyMap<string, EditorSchemaContractElement>,
  textPropsByParent: ReadonlyMap<string, readonly ContractProperty[]>,
  generateElement: InlineElementGenerator,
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
          textPropsByParent,
          parentElement,
          pickFrom(state.random, SAMPLE_WORDS),
          true,
          state
        ),
        inlineElement,
        generateTextLeaf(
          textPropsByParent,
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
    const leaf = generateTextLeaf(
      textPropsByParent,
      parentElement,
      text,
      true,
      state
    );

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
