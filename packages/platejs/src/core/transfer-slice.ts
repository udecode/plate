import { getOwn, isSafeObjectKey, toWellFormed } from './clone';
import type { Editor } from './editor-types';
import { asObject, failErr, isObj, isPlainObj, isString } from './plugin-utils';
import {
  assertValidRootKey,
  dropRefusedProperties,
  loadOptions,
} from './schema';
import {
  embeddedFragment,
  ownTransfer,
  parseFragment,
  readFragmentData,
} from './transfer-formats';
import type { ContentSlice } from './tree';
import type { Descendant } from './types';
import { isElementNode, isTextNode } from './types';
import { checksChildren } from './validate';
import { isUndeclaredType } from './validate-border';

/** What a slice from the clipboard could not bring into the document. */
export type ClipboardDiagnostic = Readonly<{
  action: 'dropped' | 'replaced';
  code:
    | 'clipboard-malformed-text'
    | 'clipboard-unsafe-content'
    | 'clipboard-unsupported-content';
  impact: 'lossy';
  message: string;
  /** Where in the slice. A `root` names one of its content roots. */
  model: Readonly<{
    path: readonly number[];
    property?: string;
    root?: string;
  }>;
  severity: 'warning';
}>;

export type ReceivedSlice = Readonly<{
  diagnostics: readonly ClipboardDiagnostic[];
  slice: ContentSlice;
}>;

const MAX_DEPTH = 64;
const REVIEW_KEY = /^(?:authored$|suggestion(?:_|$))/;
/** Keys that Markdown with JSX or a page could take for source code. */
const CODE_KEY = /^(?:\$js$|\{|dangerouslySetInnerHTML$)/;
const ADDRESS_KEY = /^(?:href|src|url)$/;
const SCRIPT_ADDRESS = /^(?:java|j|live|vb)script:/i;

const carriesCode = (key: string, value: unknown) =>
  CODE_KEY.test(key) ||
  (key === 'expression' && isString(asObject(value)?.raw)) ||
  (ADDRESS_KEY.test(key) &&
    isString(value) &&
    SCRIPT_ADDRESS.test(value.replaceAll(/[\0- ]/g, '')));

/** Ends the reading of a slice that cannot be repaired. Nobody sees the error. */
const refuse = (): never => failErr('');

const openDepth = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;

/**
 * Reads one slice as input. What it returns can be inserted, saved and loaded
 * again. It throws for a slice that cannot, so that the next format is used.
 */
function readSlice(
  editor: Editor,
  payload: Record<string, unknown>,
  isOwn: boolean
): ReceivedSlice {
  const { plugins, schema } = editor.state;
  const load = loadOptions(schema, plugins.pluginKeys);
  const allowsUnknown = load.unknown === 'preserve';
  const isNamed = schema.identity().kind === 'named';
  const input = isPlainObj(payload.slice) ? payload.slice : payload;
  if ((payload.version ?? 1) !== 1) refuse();
  const givenRoots = isPlainObj(input.roots) ? input.roots : {};
  const owners = new Map<string, { slot: string; type: string }>();
  const diagnostics: ClipboardDiagnostic[] = [];
  const path: number[] = [];
  let root: string | undefined;

  const report = (
    code: ClipboardDiagnostic['code'],
    message: string,
    property?: string
  ) => {
    diagnostics.push({
      action: code === 'clipboard-malformed-text' ? 'replaced' : 'dropped',
      code,
      impact: 'lossy',
      message,
      model: {
        path: [...path],
        ...(property === undefined ? {} : { property }),
        ...(root === undefined ? {} : { root }),
      },
      severity: 'warning',
    });
  };
  const readText = (given: string, property?: string) => {
    const text = toWellFormed(given);
    if (text !== given) {
      report(
        'clipboard-malformed-text',
        'Pasted content has a lone UTF-16 surrogate, which U+FFFD replaces.',
        property
      );
    }
    return text;
  };
  const readValue = (
    value: unknown,
    property: string,
    depth: number
  ): unknown => {
    if (isString(value)) return readText(value, property);
    if (!isObj(value)) return value;
    if (depth > MAX_DEPTH) return refuse();
    return Array.isArray(value)
      ? value.map((item) => readValue(item, property, depth + 1))
      : readProperties(value, depth, property);
  };
  const readProperties = (
    values: Readonly<Record<string, unknown>>,
    depth = 0,
    property?: string
  ) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      if (!isSafeObjectKey(key)) refuse();
      const name = property ?? key;
      if (!isOwn && carriesCode(key, value)) {
        report(
          'clipboard-unsafe-content',
          `"${key}" could run as code and was dropped.`,
          name
        );
      } else {
        out[readText(key, name)] = readValue(value, name, depth + 1);
      }
    }
    return out;
  };

  const readRefs = (refs: unknown, type: string) => {
    if (!isPlainObj(refs)) return refuse();
    const slots = schema.getElementContentRoots(type);
    const out: Record<string, string> = {};
    const links = Object.entries(refs);
    for (const [slot, key] of links) {
      if (!isSafeObjectKey(slot)) refuse();
      const isShared = asObject(getOwn(slots, slot))?.ownership === 'shared';
      if (
        isString(key) &&
        key !== 'main' &&
        isSafeObjectKey(key) &&
        (isShared || (Object.hasOwn(givenRoots, key) && !owners.has(key)))
      ) {
        out[slot] = key;
        if (Object.hasOwn(givenRoots, key)) owners.set(key, { slot, type });
      } else {
        report(
          'clipboard-unsupported-content',
          `The content of "${slot}" is not in the slice, so its link was dropped.`,
          slot
        );
      }
    }
    return links.length && !Object.keys(out).length ? undefined : out;
  };

  /** Loading refuses these types and children, so a slice cannot bring them. */
  const refusesType = (type: string) =>
    !schema.nodes.has(type) &&
    ((isNamed && isUndeclaredType(schema, type)) ||
      (!allowsUnknown && (type !== 'paragraph' || load.strictParagraph)));
  const refusesChild = (parent: string, child: string) => {
    const declared = schema.nodes.get(parent);
    return (
      checksChildren(declared) &&
      !declared?.contentPrefix?.some((slot) => slot.type === child) &&
      schema.refusesChild(parent, child, allowsUnknown)
    );
  };
  const fitProperties = (
    node: Record<string, unknown>,
    parent: string | undefined
  ) => {
    const missing = dropRefusedProperties(schema, node, parent, (name) =>
      report(
        'clipboard-unsupported-content',
        `The value of "${name}" does not fit here and was dropped.`,
        name
      )
    );
    return missing === undefined ? (node as Descendant) : refuse();
  };

  const readNode = (given: unknown, parent: string | undefined): Descendant => {
    if (!isPlainObj(given)) return refuse();
    const { childRoots, children, contentRoots, text, type, ...rest } = given;
    const properties = readProperties(rest);
    if (!isOwn) {
      for (const key of Object.keys(properties)) {
        if (!REVIEW_KEY.test(key)) continue;
        report(
          'clipboard-unsafe-content',
          `"${key}" names a review from elsewhere and was dropped.`,
          key
        );
        delete properties[key];
      }
    }
    if (text !== undefined) {
      if (!isString(text) || children !== undefined) {
        return refuse();
      }
      if (parent !== undefined && refusesChild(parent, 'text')) {
        return refuse();
      }
      return fitProperties({ ...properties, text: readText(text) }, parent);
    }
    if (
      !isString(type) ||
      !type ||
      (!isOwn && type.startsWith('{')) ||
      !Array.isArray(children) ||
      !children.length ||
      path.length > MAX_DEPTH
    ) {
      return refuse();
    }
    if (
      refusesType(type) ||
      (parent !== undefined &&
        (refusesChild(parent, type) ||
          (schema.isInline(parent) &&
            schema.nodes.has(type) &&
            !schema.isInline(type))))
    ) {
      return refuse();
    }
    if (!isString(properties.id) || !properties.id) delete properties.id;
    for (const [name, refs] of [
      ['childRoots', childRoots],
      ['contentRoots', contentRoots],
    ] as const) {
      const links = refs === undefined ? undefined : readRefs(refs, type);
      if (links) properties[name] = links;
    }
    return fitProperties(
      {
        ...properties,
        children: readNodes(children, type),
        type: readText(type),
      },
      parent
    );
  };
  const readNodes = (
    given: readonly unknown[],
    parent?: string
  ): readonly Descendant[] =>
    given.map((item, index) => {
      path.push(index);
      const node = readNode(item, parent);
      path.pop();
      return node;
    });
  /** Text and lines stand in a block or alone, never between blocks. */
  const readTop = (given: unknown, parent?: string) => {
    if (!Array.isArray(given)) return refuse();
    const nodes = readNodes(given, parent);
    const inline = nodes.filter(
      (node) => isTextNode(node) || schema.isInline(node.type)
    );
    if (inline.length && inline.length !== nodes.length) {
      refuse();
    }
    return nodes;
  };

  const content = readTop(input.content ?? input.fragment);
  const roots: Record<string, readonly Descendant[]> = {};
  for (const [key, { slot, type }] of owners) {
    assertValidRootKey(key);
    root = key;
    const nodes = readTop(getOwn(givenRoots, key), 'root');
    const isDeclared =
      asObject(getOwn(schema.getElementContentRoots(type), slot))?.content !==
      undefined;
    if (
      !nodes.length ||
      schema.findForbiddenContentRootType?.(type, slot, nodes) ||
      (!isDeclared &&
        nodes.some(
          (node) =>
            isElementNode(node) &&
            schema.nodes.has(node.type) &&
            !schema.allowsElementType('root', node.type)
        ))
    ) {
      refuse();
    }
    roots[key] = nodes;
  }
  root = undefined;
  return {
    diagnostics,
    slice: {
      content,
      openEnd: openDepth(input.openEnd),
      openStart: openDepth(input.openStart),
      ...(isPlainObj(input.records)
        ? {
            records: readProperties(input.records) as ContentSlice['records'],
          }
        : {}),
      ...(owners.size ? { roots } : {}),
    },
  };
}

/** Reads an encoded slice, or returns `null` when the editor cannot take it. */
export const decodeSlice = (
  editor: Editor,
  raw: string,
  isOwn = false
): ReceivedSlice | null =>
  parseFragment(
    raw,
    (payload) =>
      isPlainObj(payload) ? readSlice(editor, payload, isOwn) : null,
    true
  );

/**
 * Reads the slice a clipboard or a drop brings: typed data first, then the one
 * inside its HTML. The strings an editor of this page has copied are read back
 * from memory, and everything else counts as foreign.
 */
export function readTransferSlice(
  editor: Editor,
  get: (mime: string) => string
): ReceivedSlice | null {
  const own = ownTransfer(get);
  const read = own ? (mime: string) => own.get(mime) ?? '' : get;
  const typed = readFragmentData(read);
  const html = read('text/html');
  const embedded = html ? embeddedFragment(html) : undefined;
  return (
    (typed ? decodeSlice(editor, typed, own !== undefined) : null) ??
    (embedded ? decodeSlice(editor, embedded, own !== undefined) : null)
  );
}
