import type { EditorSchemaContractContentProgram } from 'platejs/labs/compiler';

import {
  parenthesizeUnion,
  propertyName,
  renderJsonLiteralType,
} from '../shared/type-format';

type TypeNameBinding = Readonly<{
  typeName: string;
}>;

export const childUnion = (
  program: EditorSchemaContractContentProgram,
  bindingByType: ReadonlyMap<string, TypeNameBinding>,
  textName: string
) => {
  const children = program.allowedElementTypes.map((type) => {
    const binding = bindingByType.get(type);

    return binding?.typeName ?? 'ElementNode';
  });

  // Under `unknown: 'preserve'`, open content preserves opaque remote elements
  // while keeping local authoring closed; unioning `ElementNode` with concrete
  // element interfaces collapses the union to `ElementNode` for writes and narrowing.
  if (
    program.allowsUnknownElements &&
    children.length === 0 &&
    !program.allowsText
  ) {
    children.push('ElementNode');
  }
  if (program.allowsText) children.push(textName);

  return [...new Set(children)].join(' | ') || 'never';
};

export const childrenType = (
  program: EditorSchemaContractContentProgram | null,
  bindingByType: ReadonlyMap<string, TypeNameBinding>,
  textName: string
): string => {
  if (!program) return 'readonly []';
  if (program.prefix && program.prefix.length > 0) {
    const prefixSlots = program.prefix.map((slot) => {
      const base = bindingByType.get(slot.type)?.typeName ?? 'ElementNode';
      const propEntries = Object.entries(slot.properties).sort(([a], [b]) =>
        a.localeCompare(b)
      );

      if (propEntries.length === 0) return base;
      const literalFields = propEntries
        .map(
          ([key, value]) =>
            `readonly ${propertyName(key)}: ${renderJsonLiteralType(value)};`
        )
        .join(' ');

      return `(${base} & Readonly<{ ${literalFields} }>)`;
    });
    const { remainder } = program;

    if (!remainder || remainder.max === 0) {
      return `readonly [${prefixSlots.join(', ')}]`;
    }
    const restType = childUnion(remainder, bindingByType, textName);

    if (restType === 'never') {
      return `readonly [${prefixSlots.join(', ')}]`;
    }
    const restAtom = parenthesizeUnion(restType);

    if (
      remainder.max !== null &&
      remainder.max <= 32 &&
      remainder.max - remainder.min <= 16
    ) {
      const tuples: string[] = [];

      for (let count = remainder.min; count <= remainder.max; count += 1) {
        const tail = Array.from({ length: count }, () => restType);

        tuples.push(`readonly [${[...prefixSlots, ...tail].join(', ')}]`);
      }

      return tuples.join(' | ');
    }
    const requiredTail = Array.from(
      { length: Math.min(remainder.min, 16) },
      () => restType
    );

    return `readonly [${[...prefixSlots, ...requiredTail, `...${restAtom}[]`].join(', ')}]`;
  }
  const child = childUnion(program, bindingByType, textName);

  if (program.max === 1 && program.min === 1) return `readonly [${child}]`;
  if (program.max === 1 && program.min === 0) {
    return `readonly [] | readonly [${child}]`;
  }

  return `readonly (${child})[]`;
};
