import {
  isArrayTypeNode,
  isIndexSignatureDeclaration,
  isIntersectionTypeNode,
  isLiteralTypeNode,
  isNamedTupleMember,
  isOptionalTypeNode,
  isParenthesizedTypeNode,
  isPropertySignatureDeclaration,
  isRestTypeNode,
  isTemplateLiteralTypeNode,
  isTupleTypeNode,
  isTypeLiteralNode,
  isTypeOperatorNode,
  isTypeReferenceNode,
  isUnionTypeNode,
  type Node,
  SyntaxKind,
  type TypeNode,
} from 'typescript/ast';
import type { Checker, Type } from 'typescript/async';

import {
  escapeTemplateLiteralText,
  mergeTypeStrings,
  propertyName,
} from '../shared/type-format';

export const MAX_PRINT_DEPTH = 8;

export type PrintNamedType = (
  checker: Checker,
  type: Type,
  seen: ReadonlySet<number>,
  excludeUndefined?: boolean,
  depth?: number
) => Promise<string>;

const hasTopLevelBinaryOperator = (printed: string): boolean => {
  let depth = 0;
  let quote: string | null = null;

  for (let index = 0; index < printed.length; index += 1) {
    const ch = printed[index];

    if (quote) {
      if (ch === '\\') {
        index += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') {
      depth += 1;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}' || ch === '>') {
      depth -= 1;
      continue;
    }
    if (
      depth === 0 &&
      (printed.startsWith(' | ', index) || printed.startsWith(' & ', index))
    ) {
      return true;
    }
  }

  return false;
};

export const parenthesizeTypeAtom = (printed: string) =>
  printed.startsWith('readonly ') || hasTopLevelBinaryOperator(printed)
    ? `(${printed})`
    : printed;

const nodeName = (node: Node) => {
  if ('text' in node && typeof node.text === 'string') return node.text;

  return undefined;
};

export const printTypeNode = async (
  checker: Checker,
  node: TypeNode,
  seen: ReadonlySet<number>,
  printNamedType: PrintNamedType,
  excludeUndefined = false,
  depth = 0
): Promise<string> => {
  if (depth > MAX_PRINT_DEPTH) return 'unknown';
  const nextDepth = depth + 1;

  switch (node.kind) {
    case SyntaxKind.AnyKeyword:
    case SyntaxKind.ObjectKeyword:
    case SyntaxKind.UnknownKeyword: {
      return 'unknown';
    }
    case SyntaxKind.BigIntKeyword: {
      return 'bigint';
    }
    case SyntaxKind.BooleanKeyword: {
      return 'boolean';
    }
    case SyntaxKind.NeverKeyword: {
      throw new Error(
        'Generated editor property types cannot contain `never`.'
      );
    }
    case SyntaxKind.NumberKeyword: {
      return 'number';
    }
    case SyntaxKind.StringKeyword: {
      return 'string';
    }
    case SyntaxKind.SymbolKeyword: {
      return 'symbol';
    }
    case SyntaxKind.UndefinedKeyword:
    case SyntaxKind.VoidKeyword: {
      return 'undefined';
    }
    default: {
      break;
    }
  }
  if (isLiteralTypeNode(node)) {
    const value = node.literal;

    if (value.kind === SyntaxKind.NullKeyword) return 'null';
    if (value.kind === SyntaxKind.TrueKeyword) return 'true';
    if (value.kind === SyntaxKind.FalseKeyword) return 'false';
    if (value.kind === SyntaxKind.StringLiteral) {
      return JSON.stringify(nodeName(value) ?? '');
    }
    if (
      value.kind === SyntaxKind.NumericLiteral ||
      value.kind === SyntaxKind.BigIntLiteral
    ) {
      return nodeName(value) ?? 'unknown';
    }

    return 'unknown';
  }
  if (isUnionTypeNode(node)) {
    const values = [
      ...new Set(
        node.types.filter(
          (item) =>
            !excludeUndefined || item.kind !== SyntaxKind.UndefinedKeyword
        )
      ),
    ];
    const printed = await Promise.all(
      values.map((item) =>
        printTypeNode(checker, item, seen, printNamedType, false, nextDepth)
      )
    );

    return printed.length === 0 ? 'undefined' : mergeTypeStrings(printed);
  }
  if (isIntersectionTypeNode(node)) {
    const printed = await Promise.all(
      node.types.map(async (item) => {
        const value = await printTypeNode(
          checker,
          item,
          seen,
          printNamedType,
          false,
          nextDepth
        );

        return value === 'unknown'
          ? undefined
          : isUnionTypeNode(item)
            ? `(${value})`
            : value;
      })
    );
    const values = [
      ...new Set(
        printed.filter((value): value is string => value !== undefined)
      ),
    ];

    return values.join(' & ') || 'unknown';
  }
  if (isParenthesizedTypeNode(node) || isTypeOperatorNode(node)) {
    return printTypeNode(
      checker,
      node.type,
      seen,
      printNamedType,
      excludeUndefined,
      depth
    );
  }
  if (isArrayTypeNode(node)) {
    return `readonly (${await printTypeNode(checker, node.elementType, seen, printNamedType, false, nextDepth)})[]`;
  }
  if (isTupleTypeNode(node)) {
    const printRestType = async (elementType: TypeNode) =>
      isArrayTypeNode(elementType)
        ? `...${parenthesizeTypeAtom(
            await printTypeNode(
              checker,
              elementType.elementType,
              seen,
              printNamedType,
              false,
              nextDepth
            )
          )}[]`
        : `...${await printTypeNode(
            checker,
            elementType,
            seen,
            printNamedType,
            false,
            nextDepth
          )}`;
    const values = await Promise.all(
      node.elements.map(async (element) => {
        if (isNamedTupleMember(element)) {
          if (element.dotDotDotToken) return printRestType(element.type);
          const printed = await printTypeNode(
            checker,
            element.type,
            seen,
            printNamedType,
            Boolean(element.questionToken),
            nextDepth
          );

          return element.questionToken
            ? `${parenthesizeTypeAtom(printed)}?`
            : printed;
        }
        if (isRestTypeNode(element)) {
          return printRestType(element.type);
        }
        if (isOptionalTypeNode(element)) {
          return `${parenthesizeTypeAtom(
            await printTypeNode(
              checker,
              element.type,
              seen,
              printNamedType,
              true,
              nextDepth
            )
          )}?`;
        }

        return printTypeNode(
          checker,
          element,
          seen,
          printNamedType,
          false,
          nextDepth
        );
      })
    );

    return `readonly [${values.join(', ')}]`;
  }
  if (isTemplateLiteralTypeNode(node)) {
    const printedSpans = await Promise.all(
      node.templateSpans.map((span) =>
        printTypeNode(
          checker,
          span.type,
          seen,
          printNamedType,
          false,
          nextDepth
        )
      )
    );

    if (printedSpans.includes('unknown')) return 'unknown';
    const spans = node.templateSpans.map(
      (span, index) =>
        `\${${printedSpans[index]}}${escapeTemplateLiteralText(span.literal.text)}`
    );

    return `\`${escapeTemplateLiteralText(node.head.text)}${spans.join('')}\``;
  }
  if (isTypeLiteralNode(node)) {
    for (const member of node.members) {
      if (isPropertySignatureDeclaration(member)) {
        if (!nodeName(member.name)) return 'unknown';
      } else if (!isIndexSignatureDeclaration(member)) {
        return 'unknown';
      }
    }
    const fields = await Promise.all(
      node.members.map(async (member) => {
        if (isPropertySignatureDeclaration(member)) {
          const name = nodeName(member.name);

          if (!name || !member.type) return undefined;
          const optional =
            member.postfixToken?.kind === SyntaxKind.QuestionToken;

          return `readonly ${propertyName(name)}${optional ? '?' : ''}: ${await printTypeNode(
            checker,
            member.type,
            seen,
            printNamedType,
            optional,
            nextDepth
          )};`;
        }
        if (isIndexSignatureDeclaration(member)) {
          const keyType = member.parameters[0]?.type;
          const key =
            !keyType || keyType.kind === SyntaxKind.StringKeyword
              ? 'string'
              : keyType.kind === SyntaxKind.NumberKeyword
                ? 'number'
                : await printTypeNode(
                    checker,
                    keyType,
                    seen,
                    printNamedType,
                    false,
                    nextDepth
                  );

          if (key === 'unknown' || !member.type) return undefined;

          return `readonly [key: ${key}]: ${await printTypeNode(
            checker,
            member.type,
            seen,
            printNamedType,
            false,
            nextDepth
          )};`;
        }

        return undefined;
      })
    );

    if (fields.some((field) => field === undefined)) return 'unknown';

    return `{ ${fields.join(' ')} }`;
  }
  if (isTypeReferenceNode(node)) {
    try {
      const type = await checker.getTypeFromTypeNode(node);

      return type
        ? await printNamedType(checker, type, seen, excludeUndefined, depth)
        : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  // Remaining named, callable, conditional, indexed, mapped, imported, and
  // recursive references are not portable generated contract types.
  return 'unknown';
};
