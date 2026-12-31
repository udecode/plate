import type { Doc, NodeJSON, Program, Rule, Step } from '../kernel/model';
import type { Plugin } from './facet';
import {
  capabilityFacet,
  correctionFacet,
  invariantFacet,
  lifecycleFacet,
} from './facets';
import { compilePlugins } from './plugin';
import { span } from './read';
import { createHost, hostSlot, type PluginHost } from './reader';
import { schemaFacet } from './schema';

/** Lets a deleted element come back under its own id. The kernel then leaves the check to `hasRepeat`. */
const RETURNING_IDS: Rule = {
  id: 'returning-ids',
  type: '*',
  builtin: 'unique-id',
  params: { defer: true },
  check: () => [],
};
/** Whether an inserted id shows twice. It reads the whole document only when it might. */
function hasRepeat(was: Doc, doc: Doc, steps: readonly Step[]): boolean {
  const added = new Set<string>();
  let isInDoubt = false;
  const visit = (node: NodeJSON) => {
    if (typeof node.id === 'string') {
      isInDoubt ||= added.has(node.id) || was.byId(node.id) !== null;
      added.add(node.id);
    }
    node.children?.forEach(visit);
  };
  for (const step of steps) {
    if (step.kind === 'replace') step.insert.value.children.forEach(visit);
    else if (step.kind === 'root') step.children?.forEach(visit);
  }
  if (!isInDoubt) return false;
  const found = new Set<string>();
  for (const root of [undefined, ...doc.roots()]) {
    for (const hit of doc.nodes(span(0, doc.size(root), root))) {
      const { id } = hit[2];
      if (typeof id !== 'string' || !added.has(id)) continue;
      if (found.has(id)) return true;
      found.add(id);
    }
  }
  return false;
}

const freezeClone = <T>(value: T): T => {
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map(freezeClone)) as unknown as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = freezeClone(v);
  return Object.freeze(out) as T;
};

const schemas = new WeakMap<PluginHost['compiled'], Program['schema']>();
/** The kernel compiles a frozen schema once, so editors with the same plugins share the result. */
function schemaOf(compiled: PluginHost['compiled']): Program['schema'] {
  let schema = schemas.get(compiled);
  if (!schema) {
    const parts = compiled.getFacet(schemaFacet);
    schema = freezeClone({
      id: 'platejs',
      ...parts.kernel(parts),
      rules: [RETURNING_IDS, ...compiled.getFacet(correctionFacet)],
    });
    schemas.set(compiled, schema);
  }
  return schema;
}

/** What the kernel runs for these plugins. */
export function programOf(host: PluginHost): Program {
  const { getFacet } = host.compiled;
  const slots = getFacet(capabilityFacet);
  const invariants = getFacet(invariantFacet);
  const lifecycles = getFacet(lifecycleFacet);
  return {
    schema: schemaOf(host.compiled),
    fields(register) {
      register(hostSlot(host));
      for (const slot of slots) register(slot);
    },
    before(tx) {
      host.history?.rest();
      for (const { before } of lifecycles) before?.(tx);
    },
    admit(start, next, change) {
      if (change.origin === 'undo' || change.origin === 'redo') return null;
      if (hasRepeat(start.doc, next.doc, change.steps)) return 'duplicate-id';
      for (const { check } of invariants) {
        const code = check(start, next, change);
        if (code !== null) return code;
      }
      return null;
    },
    after(receipt) {
      const { editor } = host;
      if (!editor) return;
      for (const { onCommit } of lifecycles) onCommit?.({ editor, receipt });
    },
  };
}
/** A program without an editor, as a room on a server needs it. */
export function compileProgram(plugins: readonly Plugin[]): Program {
  return programOf(createHost(compilePlugins(plugins)));
}
