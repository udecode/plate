import ts from '@typescript/typescript6';
import { twMerge } from 'tailwind-merge';

import { SHADCN_INSTALL_MARKERS } from './vendored-shadcn.mts';

const STYLE_MARKER_RE = /\bcn-[\w-]+\b/g;
const PRESERVED_INSTALL_MARKERS: ReadonlySet<string> = new Set(
  SHADCN_INSTALL_MARKERS
);

const extractCnMarkers = (text: string) => text.match(STYLE_MARKER_RE) ?? [];

const stripNonPreservedCnMarkers = (text: string) =>
  text
    .replace(STYLE_MARKER_RE, (marker) =>
      PRESERVED_INSTALL_MARKERS.has(marker) ? marker : ''
    )
    .replace(/\s+/g, ' ')
    .trim();

export function hasMappedStyleMarker(
  source: string,
  styleMap: Record<string, string>
) {
  for (const marker of extractCnMarkers(source)) {
    if (Object.hasOwn(styleMap, marker)) return true;
  }
  return false;
}

const isStringLike = (
  node: ts.Node | undefined
): node is ts.NoSubstitutionTemplateLiteral | ts.StringLiteral =>
  Boolean(
    node &&
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
  );

const isCnCall = (call: ts.CallExpression) =>
  ts.isIdentifier(call.expression) && call.expression.text === 'cn';

const formatLikeQuote = (quote: string, value: string) => {
  if (quote === '`') {
    return `\`${value.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${')}\``;
  }
  const escaped = JSON.stringify(value).slice(1, -1);
  if (quote === "'") {
    return `'${escaped.replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
  }
  return `"${escaped}"`;
};

type CnArgSpec =
  | {
      end: number;
      kind: 'literal';
      quote: string;
      start: number;
      text: string;
    }
  | { kind: 'expr'; text: string };

type StyleSlot =
  | {
      end: number;
      kind: 'literal';
      markers: string[];
      quote: string;
      recordSeen: boolean;
      start: number;
      text: string;
    }
  | {
      args: CnArgSpec[];
      end: number;
      inJsxExpression: boolean;
      kind: 'cn-call';
      markers: string[];
      recordSeen: boolean;
      start: number;
    };

const slotCache = new Map<string, StyleSlot[]>();

const readCnArgSpecs = (
  call: ts.CallExpression,
  sf: ts.SourceFile
): { args: CnArgSpec[]; markers: string[] } => {
  const args: CnArgSpec[] = [];
  const markers: string[] = [];
  for (const arg of call.arguments) {
    if (isStringLike(arg)) {
      const start = arg.getStart(sf);
      const quote = sf.text[start] ?? '"';
      args.push({
        end: arg.end,
        kind: 'literal',
        quote,
        start,
        text: arg.text,
      });
      markers.push(...extractCnMarkers(arg.text));
    } else {
      args.push({ kind: 'expr', text: arg.getText(sf) });
    }
  }
  return { args, markers };
};

const extractStyleSlots = (source: string): StyleSlot[] => {
  const cached = slotCache.get(source);
  if (cached) return cached;

  const sf = ts.createSourceFile(
    'component.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const cvaSlots: StyleSlot[] = [];
  const jsxSlots: StyleSlot[] = [];
  const propSlots: StyleSlot[] = [];
  const mergePropSlots: StyleSlot[] = [];

  const pushLiteralSlot = (
    bucket: StyleSlot[],
    node: ts.NoSubstitutionTemplateLiteral | ts.StringLiteral,
    recordSeen: boolean
  ) => {
    const markers = extractCnMarkers(node.text);
    if (markers.length === 0) return;
    const start = node.getStart(sf);
    bucket.push({
      end: node.end,
      kind: 'literal',
      markers,
      quote: sf.text[start] ?? '"',
      recordSeen,
      start,
      text: node.text,
    });
  };

  const pushCnSlot = (
    bucket: StyleSlot[],
    call: ts.CallExpression,
    recordSeen: boolean
  ) => {
    const { args, markers } = readCnArgSpecs(call, sf);
    if (markers.length === 0) return;
    const { parent } = call;
    const inJsxExpression = Boolean(parent && ts.isJsxExpression(parent));
    const target = inJsxExpression ? parent : call;
    bucket.push({
      args,
      end: target.end,
      inJsxExpression,
      kind: 'cn-call',
      markers,
      recordSeen,
      start: target.getStart(sf),
    });
  };

  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'cva'
    ) {
      const baseArg = node.arguments[0];
      if (baseArg && ts.isStringLiteral(baseArg)) {
        pushLiteralSlot(cvaSlots, baseArg, true);
      }
      const configArg = node.arguments[1];
      if (configArg && ts.isObjectLiteralExpression(configArg)) {
        for (const prop of configArg.properties) {
          if (
            !ts.isPropertyAssignment(prop) ||
            !ts.isIdentifier(prop.name) ||
            prop.name.text !== 'variants' ||
            !ts.isObjectLiteralExpression(prop.initializer)
          ) {
            continue;
          }
          for (const group of prop.initializer.properties) {
            if (!ts.isPropertyAssignment(group)) continue;
            if (!ts.isObjectLiteralExpression(group.initializer)) continue;
            for (const option of group.initializer.properties) {
              if (!ts.isPropertyAssignment(option)) continue;
              if (ts.isStringLiteral(option.initializer)) {
                pushLiteralSlot(cvaSlots, option.initializer, true);
              }
            }
          }
        }
      }
    } else if (
      ts.isJsxAttribute(node) &&
      node.name.getText(sf) === 'className' &&
      node.initializer
    ) {
      const init = node.initializer;
      if (isStringLike(init)) {
        pushLiteralSlot(jsxSlots, init, false);
      } else if (ts.isJsxExpression(init) && init.expression) {
        const expr = init.expression;
        if (isStringLike(expr)) {
          pushLiteralSlot(jsxSlots, expr, false);
        } else if (ts.isCallExpression(expr) && isCnCall(expr)) {
          pushCnSlot(jsxSlots, expr, false);
        } else {
          const findNestedCn = (child: ts.Node) => {
            if (ts.isCallExpression(child) && isCnCall(child)) {
              pushCnSlot(jsxSlots, child, false);
              return;
            }
            ts.forEachChild(child, findNestedCn);
          };
          findNestedCn(expr);
        }
      }
    } else if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(sf) === 'className' &&
      ts.isCallExpression(node.initializer) &&
      isCnCall(node.initializer)
    ) {
      const grandParent = node.parent?.parent;
      const inMergeProps = Boolean(
        grandParent &&
        ts.isCallExpression(grandParent) &&
        ts.isIdentifier(grandParent.expression) &&
        grandParent.expression.text === 'mergeProps'
      );
      pushCnSlot(
        inMergeProps ? mergePropSlots : propSlots,
        node.initializer,
        inMergeProps
      );
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  const slots = [...cvaSlots, ...jsxSlots, ...propSlots, ...mergePropSlots];
  slotCache.set(source, slots);
  return slots;
};

const renderCnCallEdit = (
  slot: Extract<StyleSlot, { kind: 'cn-call' }>,
  expandedClasses: string | null,
  source: string
): Array<{ end: number; start: number; text: string }> => {
  const renderedArgs: string[] = [];
  const first = slot.args[0];

  if (expandedClasses === null) {
    const hasEmptyRemoval = slot.args.some(
      (arg) =>
        arg.kind === 'literal' &&
        stripNonPreservedCnMarkers(arg.text).trim() === ''
    );
    if (!hasEmptyRemoval) {
      const edits: Array<{ end: number; start: number; text: string }> = [];
      for (const arg of slot.args) {
        if (arg.kind !== 'literal') continue;
        const cleaned = stripNonPreservedCnMarkers(arg.text);
        if (cleaned !== arg.text) {
          edits.push({
            end: arg.end,
            start: arg.start,
            text: formatLikeQuote(arg.quote, cleaned),
          });
        }
      }
      return edits;
    }
  }

  if (expandedClasses !== null && first?.kind === 'literal') {
    const merged = stripNonPreservedCnMarkers(
      twMerge(expandedClasses, first.text)
    );
    const hasEmptyRemoval =
      merged.trim() === '' ||
      slot.args
        .slice(1)
        .some(
          (arg) =>
            arg.kind === 'literal' &&
            stripNonPreservedCnMarkers(arg.text).trim() === ''
        );

    if (!hasEmptyRemoval) {
      const edits: Array<{ end: number; start: number; text: string }> = [
        {
          end: first.end,
          start: first.start,
          text: formatLikeQuote(first.quote, merged),
        },
      ];
      for (const arg of slot.args.slice(1)) {
        if (arg.kind !== 'literal') continue;
        const cleaned = stripNonPreservedCnMarkers(arg.text);
        if (cleaned !== arg.text) {
          edits.push({
            end: arg.end,
            start: arg.start,
            text: formatLikeQuote(arg.quote, cleaned),
          });
        }
      }
      return edits;
    }

    if (merged.trim() !== '') {
      renderedArgs.push(formatLikeQuote(first.quote, merged));
    }
    for (const arg of slot.args.slice(1)) {
      if (arg.kind === 'literal') {
        const cleaned = stripNonPreservedCnMarkers(arg.text);
        if (cleaned.trim() !== '') {
          renderedArgs.push(formatLikeQuote(arg.quote, cleaned));
        }
      } else {
        renderedArgs.push(arg.text);
      }
    }
  } else {
    if (expandedClasses !== null) {
      renderedArgs.push(JSON.stringify(expandedClasses));
    }
    for (const arg of slot.args) {
      if (arg.kind === 'literal') {
        const cleaned = stripNonPreservedCnMarkers(arg.text);
        if (cleaned.trim() !== '') {
          renderedArgs.push(
            expandedClasses !== null
              ? JSON.stringify(cleaned)
              : formatLikeQuote(arg.quote, cleaned)
          );
        }
      } else {
        renderedArgs.push(arg.text);
      }
    }
  }

  const callText = `cn(${renderedArgs.join(', ')})`;
  const replacement = slot.inJsxExpression ? `{${callText}}` : callText;
  if (source.slice(slot.start, slot.end) === replacement) return [];
  return [{ end: slot.end, start: slot.start, text: replacement }];
};

export function transformStyleFast(
  source: string,
  styleMap: Record<string, string>
) {
  const slots = extractStyleSlots(source);
  if (slots.length === 0) return source;

  const edits: Array<{ end: number; start: number; text: string }> = [];
  for (const slot of slots) {
    const expanded = slot.markers
      .filter((marker) => !PRESERVED_INSTALL_MARKERS.has(marker))
      .map((marker) => styleMap[marker])
      .filter((value): value is string => Boolean(value));
    const expandedClasses = expanded.length > 0 ? expanded.join(' ') : null;

    if (slot.kind === 'literal') {
      const next =
        expandedClasses !== null
          ? stripNonPreservedCnMarkers(twMerge(expandedClasses, slot.text))
          : stripNonPreservedCnMarkers(slot.text);
      edits.push({
        end: slot.end,
        start: slot.start,
        text: formatLikeQuote(slot.quote, next),
      });
    } else {
      edits.push(...renderCnCallEdit(slot, expandedClasses, source));
    }
  }

  if (edits.length === 0) return source;
  edits.sort((a, b) => b.start - a.start);
  let output = source;
  for (const edit of edits) {
    output = `${output.slice(0, edit.start)}${edit.text}${output.slice(edit.end)}`;
  }
  return output;
}
