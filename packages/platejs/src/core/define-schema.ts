import type { Change, Schema } from '../kernel/model';
import { inputCommands } from './commands';
import { toHTML } from './draw';
import { facet, type FacetNode, type Plugin, provide } from './facet';
import {
  correctionFacet,
  dataTransferFormatFacet,
  type Invariant,
  invariantFacet,
} from './facets';
import {
  type CompiledPlugins,
  definePlugin,
  type PluginHandle,
} from './plugin';
import { chainAt, ends, point, sliceOf, span } from './read';
import {
  CONTENT,
  type EditorSchema,
  type MarkSchema,
  type NodeSchema,
  type PropertySchema,
  type RecordSchema,
  ROOT,
  type SchemaDefinition,
  type SchemaDraft,
  schemaFacet,
  type SchemaInput,
} from './schema';
import type { Doc, EditorState, NodeJSON, Point, Rule, Step } from './types';
import { EMPTY } from './verbs';
import { voidNodes } from './void-nodes';

function fits(value: unknown, spec: PropertySchema): boolean {
  const { kind = 'json', values, validate } = spec;
  const isKind =
    kind === 'json' ||
    (kind === 'array'
      ? Array.isArray(value)
      : kind === 'enum'
        ? !!values?.includes(value as string)
        : kind === 'object'
          ? typeof value === 'object' && value !== null && !Array.isArray(value)
          : typeof value === kind);
  return isKind && (!validate || validate(value));
}
/** What a schema says about a property of elements of one type. */
const specFor = (specs: readonly PropertySchema[], type: string) =>
  specs.find(
    ({ exclude, targets }) =>
      (targets?.includes(type) ?? true) && !exclude?.includes(type)
  );
const required = new WeakMap<
  EditorSchema['properties'],
  Map<string, readonly string[]>
>();
/** The properties that each element of a type needs. */
function requiredOf(properties: EditorSchema['properties'], type: string) {
  let byType = required.get(properties);
  if (!byType) required.set(properties, (byType = new Map()));
  let names = byType.get(type);
  if (!names) {
    names = [...properties].flatMap(([name, specs]) =>
      specFor(specs, type)?.required ? [name] : []
    );
    byType.set(type, names);
  }
  return names;
}
const invalidIn: EditorSchema['invalid'] = (
  { marks, properties },
  node,
  only
) => {
  const { type } = node;
  if (type === undefined) {
    return (only ?? Object.keys(node)).filter((name) => {
      const spec = marks.get(name);
      return spec && node[name] !== undefined && !fits(node[name], spec);
    });
  }
  // An element has a few properties, and a schema with many plugins has hundreds.
  const names =
    only ??
    Object.keys(node).concat(
      requiredOf(properties, type).filter((name) => !Object.hasOwn(node, name))
    );
  return names.filter((name) => {
    const specs = properties.get(name);
    if (!specs) return false;
    const spec = specFor(specs, type);
    const value = node[name];
    return value === undefined ? spec?.required : !spec || !fits(value, spec);
  });
};
const nodeAt = (doc: Doc, { pos, root }: Point): NodeJSON | null => {
  for (const [, at, node] of doc.nodes(span(pos, pos + 1, root))) {
    if (at.pos === pos) return node;
  }
  return null;
};
/** Where an element that starts at a point is after a step, or null when it is gone. `back` undoes the step. */
function follow(at: Point, step: Step, back?: Step): Point | null {
  const { pos } = at;
  const by = (change: number): Point => ({ ...at, pos: pos + change });
  if (step.kind === 'root') return step.name === at.root ? null : at;
  if (step.kind === 'split' || step.kind === 'join') {
    const { at: edge, depth } = step;
    if (edge.root !== at.root || pos < edge.pos) return at;
    if (step.kind === 'split') return by(2 * depth);
    return pos < edge.pos + depth ? null : by(-2 * depth);
  }
  if (!('range' in step) || step.kind === 'mark') return at;
  const { from, to, root } = ends(step.range);
  if (root !== at.root) return at;
  const isIn = pos >= from && pos < to;
  if (step.kind === 'move') {
    const target = step.to.pos;
    if (isIn) return by(target - (target > from ? to : from));
    if (pos >= target && pos < from) return by(to - from);
    return pos >= to && pos < target ? by(from - to) : at;
  }
  if (pos < from) return at;
  if (step.kind === 'wrap') return by(isIn ? 1 : 2);
  if (step.kind === 'unwrap') return pos === from ? null : by(isIn ? -1 : -2);
  if (isIn) return null;
  return by((back && 'range' in back ? ends(back.range).to : to) - to);
}
/** Whether a change writes properties and records that the schema does not allow. */
function hasInvalidWrite(
  next: EditorState,
  { steps, inverse, origin }: Change
): boolean {
  const { doc } = next;
  const schema = facet(next, schemaFacet);
  const isBad = (node: NodeJSON): boolean =>
    invalidIn(schema, node).length > 0 || !!node.children?.some(isBad);
  /** A step counts positions in the document that it was made in, and later ones can have moved its element. */
  const placeOf = (start: Point, i: number) =>
    steps
      .slice(i + 1)
      .reduce<Point | null>(
        (at, step, n) => at && follow(at, step, inverse.at(-2 - i - n)),
        start
      );
  const isBadAt = (start: Point, i: number, props: readonly string[]) => {
    const at = placeOf(start, i);
    const node = at && nodeAt(doc, at);
    // Another type has other rules for all that the element has.
    const names = props.includes('type') ? undefined : props;
    return !!node && invalidIn(schema, node, names).length > 0;
  };
  /** The places of the new elements that a split at a point leaves, the outermost first. */
  const opened = (at: Point, depth: number) =>
    Array.from({ length: depth }, (_, level) => ({
      ...at,
      pos: at.pos + depth + level,
    }));
  return steps.some((step, i) => {
    if (step.kind === 'replace') {
      const { value, openEnd } = step.insert;
      if (value.children.some(isBad)) return true;
      if (origin !== 'remote' || !openEnd || value.children.length) {
        return false;
      }
      // A room sees a split as the end of some elements and the start of as many, without the names of what is new.
      const { from, root } = ends(step.range);
      const end = placeOf(point(from, root), i);
      const halves = end ? chainAt(next, end).slice(-openEnd) : [];
      return opened(point(from, root), openEnd).some((start, level) => {
        const at = placeOf(start, i);
        const [old, node] = [halves[level]?.node, at && nodeAt(doc, at)];
        const names = ['type', ...schema.properties.keys()].filter(
          (name) => old?.[name] !== node?.[name]
        );
        return isBadAt(start, i, names);
      });
    }
    if (step.kind === 'root') return !!step.children?.some(isBad);
    if (step.kind === 'wrap') return invalidIn(schema, step.shell).length > 0;
    if (step.kind === 'mark') {
      return isBad({ ...step.add, text: '' });
    }
    if (step.kind === 'props') {
      return isBadAt(step.at, i, [...Object.keys(step.set), ...step.unset]);
    }
    if (step.kind === 'split') {
      const props = [
        ...Object.keys(step.props ?? {}),
        ...steps
          .slice(0, i)
          .flatMap((earlier) =>
            earlier.kind === 'props'
              ? [...Object.keys(earlier.set), ...earlier.unset]
              : earlier.kind === 'split'
                ? Object.keys(earlier.props ?? {})
                : []
          ),
      ];
      return opened(step.at, step.depth).some((start) =>
        isBadAt(start, i, props)
      );
    }
    return (
      step.kind === 'record' &&
      schema.records.length > 0 &&
      !schema.records.some(
        ({ names, prefixes }) =>
          names?.includes(step.collection) ||
          prefixes?.some((prefix) => step.collection.startsWith(prefix))
      )
    );
  });
}
/** Refuses properties and records that the schema does not allow. Each contribution brings it, and it runs once. */
const allowedWrites: Invariant = {
  check: (_, next, change) =>
    hasInvalidWrite(next, change) ? 'invalid-content' : null,
};
const groupsOf = ({ group, inline }: NodeSchema) =>
  (group ?? (inline ? 'inline' : 'block')).split(' ').filter(Boolean);
function kernelParts({
  nodes,
  marks,
  properties,
  root = ROOT,
  roots,
}: EditorSchema): ReturnType<EditorSchema['kernel']> {
  const known = new Set(['text']);
  for (const spec of nodes.values()) {
    known.add(spec.type);
    for (const group of groupsOf(spec)) known.add(group);
  }
  /** Leaves out the choices that no plugin adds. */
  const keep = (part: string, name: string) => (known.has(name) ? part : '');
  const prune = (content: string) =>
    content
      .replace(/\|\s*(\w+)[*+?]?/g, keep)
      .replace(/(\w+)[*+?]?\s*\|/g, keep);
  const parts = [root, ...new Set(Object.values(roots))].map(prune);
  const validate: Schema['validate'] = ({ children, roots: docRoots }) => {
    if (!children.length) return ['A document needs at least one block'];
    const errors: string[] = [];
    // Every document that opens goes through here, so the walk makes nothing for a node that is fine. Nothing read the
    // document before, and the reader refuses what is no node.
    const check = (list: unknown) => {
      if (Array.isArray(list)) list.forEach(checkNode);
      else errors.push('Children must be a list.');
    };
    const checkNode = (node: NodeJSON | null | undefined) => {
      if (node?.type === undefined) return;
      const { children: inner, type } = node;
      for (const name in node) {
        if (!Object.hasOwn(node, name)) continue;
        const value = node[name];
        const specs = properties.get(name);
        if (!specs || value === undefined) continue;
        const spec = specFor(specs, type);
        if (!spec) {
          errors.push(
            `Editor element property "${name}" cannot target element "${type}".`
          );
        } else if (spec.strictInitial && !fits(value, spec)) {
          errors.push(
            `Editor element property "${name}" fails custom property validation.`
          );
        }
      }
      check(inner ?? []);
    };
    [children, ...Object.values(docRoots ?? {})].forEach(check);
    return errors;
  };
  return {
    nodes: Object.fromEntries(
      [...nodes.values()].map((spec): [string, Schema['nodes'][string]] => {
        const { type, content = CONTENT, inline, isolating, defaults } = spec;
        const fields = {
          group: groupsOf(spec).join(' '),
          content: spec.void ? undefined : prune(content),
          inline,
          void: spec.void,
          isolating,
          allowMarks: spec.marks,
          defaults,
        };
        // The kernel makes the id of a schema from its fields, so one that is not set has to be missing.
        return [
          type,
          Object.fromEntries(
            Object.entries(fields).filter(
              ([key, field]) =>
                field !== undefined &&
                field !== false &&
                (field !== '' || key === 'content')
            )
          ),
        ];
      })
    ),
    marks: Object.fromEntries(
      [...marks].map(([name, { holds = 'value' }]) => [name, holds])
    ),
    roots: {
      primary:
        parts.length > 1
          ? parts.map((part) => `(${part})`).join('|')
          : (parts[0] ?? ROOT),
      named: roots,
    },
    validate,
  };
}
/** Content for other roots can let a document be empty, and a caret needs a place. */
const NEVER_EMPTY: Rule = {
  id: 'never-empty',
  type: '*',
  scope: 'document',
  check: (_, next) =>
    next.size()
      ? []
      : [
          {
            kind: 'replace',
            range: span(0),
            insert: sliceOf([EMPTY]),
            fit: 'fit',
          },
        ],
};
function addSchema(
  draft: SchemaDraft,
  { options, keys }: CompiledPlugins,
  schema: SchemaInput,
  pluginKey?: string
): void {
  const { nodes, marks, properties } = draft;
  const typeOf = (key: string) => {
    if (!keys.has(key)) return undefined;
    const type = options.get(key)?.type;
    return typeof type === 'string' ? type : key;
  };
  const addAll = (
    specs: Readonly<Record<string, PropertySchema>> = {},
    own?: Pick<PropertySchema, 'targets'>
  ) => {
    for (const [name, spec] of Object.entries(specs)) {
      properties.set(name, [
        ...(properties.get(name) ?? []),
        { ...spec, ...own },
      ]);
    }
  };
  const part = typeof schema === 'function' ? schema({ typeOf }) : schema;
  const elements = Object.entries(part.elements ?? {});
  if (part.element) {
    const own = pluginKey && (typeOf(pluginKey) ?? pluginKey);
    const type = part.element.type ?? own;
    if (!type) throw new TypeError('An element needs a type');
    elements.push([type, part.element]);
  }
  // The first value of a field wins, which is the one with the highest precedence.
  for (const [type, spec] of elements) {
    nodes.set(type, {
      ...(pluginKey !== undefined && { pluginKey }),
      ...spec,
      ...nodes.get(type),
      type,
    });
    addAll(spec.properties, { targets: [type] });
  }
  for (const [name, spec] of Object.entries(part.marks ?? {})) {
    marks.set(name, { ...spec, ...marks.get(name) });
  }
  addAll(part.properties);
  draft.root ??= part.root;
  draft.roots = { ...part.roots, ...draft.roots };
  if (part.records) draft.records.push(part.records);
  draft.kernel = kernelParts;
  draft.invalid = invalidIn;
}
const checked = (
  schema: SchemaInput,
  pluginKey?: string
): readonly FacetNode[] => [
  provide(schemaFacet, (draft, plugins) =>
    addSchema(draft, plugins, schema, pluginKey)
  ),
  provide(invariantFacet, allowedWrites),
  provide(correctionFacet, NEVER_EMPTY),
];
/** Other apps get what is copied as it looks here. A plugin that writes better HTML comes before this. */
const copyAsHTML: FacetNode =
  /*#__PURE__*/
  provide(
    dataTransferFormatFacet,
    {
      type: 'text/html',
      encode: ({ value }, state) => toHTML(state, value.children),
    },
    { precedence: 'lowest' }
  );

/** Adds elements, marks, properties and records to what a document may hold, with the commands that edit them. */
export const schemaContribution = (
  schema: SchemaInput,
  pluginKey?: string
): readonly Plugin[] => [
  ...checked(schema, pluginKey),
  inputCommands,
  ...voidNodes,
  copyAsHTML,
];
/** Registers a single element node schema entry under `pluginKey`. */
export const nodeSchema = (
  node: NodeSchema,
  pluginKey?: string
): readonly Plugin[] => schemaContribution({ element: node }, pluginKey);
/** Registers a single text mark schema entry under `pluginKey`. */
export const markSchema = (
  name: string,
  mark: MarkSchema = {}
): readonly Plugin[] => checked({ marks: { [name]: mark } });
/** Registers a single element property schema entry under `pluginKey`. */
export const propertySchema = (
  name: string,
  property: PropertySchema,
  pluginKey?: string
): readonly Plugin[] =>
  checked({ properties: { [name]: property } }, pluginKey);
/** Registers a document record collection schema entry under `pluginKey`. */
export const recordSetSchema = (
  records: RecordSchema,
  pluginKey?: string
): readonly Plugin[] => checked({ records }, pluginKey);
/** Makes a plugin that only adds a schema. */
export const defineEditorSchema = <const D extends SchemaDefinition>(
  key: string,
  schema: D
): PluginHandle & Readonly<{ schema: D }> => ({
  ...definePlugin({ key, build: () => [schemaContribution(schema, key)] }),
  schema,
});
