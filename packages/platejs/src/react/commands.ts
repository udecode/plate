import {
  contributionFacet,
  facet,
  type Editor,
  type EditorState,
  type Transaction,
} from '../core';
import { createSignal } from '../core/signal';

/** Named editor UI or tool surface where commands and submenus can appear. */
export type SurfaceId =
  | 'slash'
  | 'context'
  | 'fixed'
  | 'floating'
  | 'palette'
  | 'mobile'
  | 'mcp';

/** Primitive predicate evaluated against a command context map. */
export type WhenAtom =
  | Readonly<{ kind: 'truthy'; key: string }>
  | Readonly<{ kind: 'falsy'; key: string }>
  | Readonly<{ kind: 'eq'; key: string; value: string | number | boolean }>
  | Readonly<{ kind: 'neq'; key: string; value: string | number | boolean }>
  | Readonly<{
      kind: 'in';
      key: string;
      values: ReadonlyArray<string | number | boolean>;
    }>;

/** Boolean expression tree gating command visibility, enablement, or toggled state. */
export type WhenExpr =
  | WhenAtom
  | Readonly<{ kind: 'and'; items: readonly WhenExpr[] }>
  | Readonly<{ kind: 'or'; items: readonly WhenExpr[] }>
  | Readonly<{ kind: 'not'; item: WhenExpr }>;

/** Schema describing one user-supplied or MCP-supplied command argument. */
export type CommandArgument = Readonly<{
  name: string;
  label: string;
  type: 'text' | 'url' | 'number' | 'select';
  required?: boolean;
  placeholder?: string;
  defaultValue?: string;
  options?: ReadonlyArray<Readonly<{ label: string; value: string }>>;
}>;

/** Placement rule mounting a command into a surface group or submenu. */
export type SurfacePlacement = Readonly<{
  surface: SurfaceId;
  group: string;
  order: number;
  when?: WhenExpr;
  submenuId?: string;
}>;

/** Declarative command specification indexed by `createCommandRegistry`. */
export type CommandDef = Readonly<{
  id: string;
  title: string;
  keywords?: readonly string[];
  shortcut?: string;
  group?: string;
  precondition?: WhenExpr;
  toggled?: WhenExpr;
  probe?: string;
  args?: readonly CommandArgument[];
  parseInline?: (raw: string) => Readonly<Record<string, string>> | null;
  surfaces: readonly SurfacePlacement[];
  canRun?: (editor: Editor, tx: Transaction) => boolean | void;
  run?: (
    editor: Editor,
    tx: Transaction,
    args?: Readonly<Record<string, string>>
  ) => boolean | void;
  runAsync?: (
    editor: Editor,
    args?: Readonly<Record<string, string>>
  ) => Promise<boolean | void> | boolean | void;
}>;

/** Declarative submenu or split-button container scoped to one surface. */
export type SubmenuDef = Readonly<{
  id: string;
  title: string;
  surface: SurfaceId;
  group: string;
  order: number;
  when?: WhenExpr;
  split?: Readonly<{ primaryId: string; promoteLastUsed?: boolean }>;
}>;

/** Evaluated command entry returned when listing commands for a surface. */
export type ResolvedCommand = Readonly<{
  def: CommandDef;
  enabled: boolean;
  toggled: boolean;
  visible: boolean;
  group: string;
  order: number;
  submenuId?: string;
}>;

/** Registry indexing editor commands, submenus, context predicates, and MCP tools. */
export interface CommandRegistryApi {
  subscribe(listener: () => void): () => void;
  registerCommand(def: CommandDef): () => void;
  registerSubmenu(def: SubmenuDef): () => void;
  listForSurface(
    editor: Editor,
    surface: SurfaceId,
    ctx: Readonly<Record<string, unknown>>,
    query?: string,
    options?: Readonly<{ submenuId?: string; includeSubmenuChildren?: boolean }>
  ): readonly ResolvedCommand[];
  listSubmenus(
    surface: SurfaceId,
    ctx: Readonly<Record<string, unknown>>
  ): readonly SubmenuDef[];
  execute(
    editor: Editor,
    id: string,
    ctx: Readonly<Record<string, unknown>>,
    args?: Readonly<Record<string, string | number>>,
    options?: Readonly<{ surface?: SurfaceId }>
  ): Promise<boolean> | boolean;
  toMcpTools(
    editor: Editor,
    ctx: Readonly<Record<string, unknown>>
  ): ReadonlyArray<
    Readonly<{
      name: string;
      description: string;
      inputSchema: Readonly<Record<string, unknown>>;
    }>
  >;
  getMetrics(): Readonly<{
    whenEvaluations: number;
    dryRuns: number;
    dryRunCacheHits: number;
  }>;
}

type Context = Readonly<Record<string, unknown>>;

const subKey = (surface: SurfaceId, id: string) => `${surface}\0${id}`;
type Results = Map<CommandDef | CommandDef['canRun'], boolean>;
type Cache = {
  state: EditorState;
  plugins: Editor['plugins'];
  readOnly: boolean;
  version: number;
  results: Results;
};
type Rule = { expr: WhenExpr; value: boolean };
type Entry = { rules: Map<WhenExpr, Rule>; def: CommandDef | SubmenuDef };

function evaluate(expr: WhenExpr, ctx: Context): boolean {
  switch (expr.kind) {
    case 'truthy': {
      return !!ctx[expr.key];
    }
    case 'falsy': {
      return !ctx[expr.key];
    }
    case 'eq': {
      return ctx[expr.key] === expr.value;
    }
    case 'neq': {
      return ctx[expr.key] !== expr.value;
    }
    case 'in': {
      return expr.values.some((value) => value === ctx[expr.key]);
    }
    case 'and': {
      return expr.items.every((item) => evaluate(item, ctx));
    }
    case 'or': {
      return expr.items.some((item) => evaluate(item, ctx));
    }
    case 'not': {
      return !evaluate(expr.item, ctx);
    }
  }
  return false;
}

function collect(expr: WhenExpr, keys: Set<string>) {
  if ('key' in expr) keys.add(expr.key);
  else if (expr.kind === 'not') collect(expr.item, keys);
  else for (const item of expr.items) collect(item, keys);
}

function schema(args: readonly CommandArgument[] = []) {
  const properties = Object.fromEntries(
    args.map((a) => [
      a.name,
      {
        title: a.label,
        type: a.type === 'number' ? 'number' : 'string',
        ...(a.type === 'url' && { format: 'uri' }),
        ...(a.options && { enum: a.options.map((o) => o.value) }),
        ...(a.defaultValue !== undefined && {
          default:
            a.type === 'number' ? Number(a.defaultValue) : a.defaultValue,
        }),
      },
    ])
  );
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: args.filter((a) => a.required).map((a) => a.name),
  };
}

function match(def: CommandDef, raw: string) {
  if (!raw) return def;
  const query = raw.toLowerCase();
  const names = [def.title, ...(def.keywords ?? [])].map((s) =>
    s.toLowerCase()
  );
  if (names.some((name) => name.includes(query))) return def;
  const prefix = names
    .filter((name) => query.startsWith(`${name} `))
    .sort((a, b) => b.length - a.length)[0];
  if (!prefix || !def.parseInline) return undefined;
  let parsed;
  try {
    parsed = def.parseInline(raw.slice(prefix.length).trim());
  } catch {
    return undefined;
  }
  if (!parsed) return undefined;
  return {
    ...def,
    args: def.args?.map((a) =>
      Object.hasOwn(parsed, a.name) ? { ...a, defaultValue: parsed[a.name] } : a
    ),
  };
}

const ordered = (a: { order: number }, b: { order: number }) =>
  a.order - b.order;

const revisions = new WeakMap<Editor, { value: number }>();
function preview(editor: Editor) {
  return facet(editor, contributionFacet).some(({ id, value }) => {
    if (id !== 'authored.view' && id !== 'authored.reviewMode') return false;
    const view = typeof value === 'function' ? value(editor) : value;
    const mode = typeof view === 'string' ? view : view?.mode;
    return (
      mode === 'preview' ||
      mode === 'accepted' ||
      mode === 'original' ||
      mode === 'active'
    );
  });
}

/** Indexes commands by surface and by the context keys that control their availability. */
export function createCommandRegistry(): CommandRegistryApi {
  const { subscribe, tell } = createSignal();
  const entries = new Map<string, Entry>();
  const inverse = new Map<string, Set<Rule>>();
  const placements = new Map<SurfaceId, Set<string>>();
  const promoted = new Map<string, string>();
  const metrics = { whenEvaluations: 0, dryRuns: 0, dryRunCacheHits: 0 };
  let cache = new WeakMap<Editor, Cache>();
  let previous: Context = {};
  const stale = new Set<Rule>();

  function refresh(rule: Rule, ctx: Context) {
    metrics.whenEvaluations += 1;
    rule.value = evaluate(rule.expr, ctx);
  }

  function sync(ctx: Context) {
    const own: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(ctx)) own[key] = ctx[key];
    for (const key of new Set([
      ...Object.keys(previous),
      ...Object.keys(own),
    ])) {
      if (Object.is(previous[key], own[key])) continue;
      for (const rule of inverse.get(key) ?? []) stale.add(rule);
    }
    for (const rule of stale) refresh(rule, own);
    stale.clear();
    previous = own;
  }

  function register(def: CommandDef | SubmenuDef) {
    const key = 'surface' in def ? subKey(def.surface, def.id) : def.id;
    if (entries.has(key)) {
      throw new Error(`Duplicate command or submenu ${def.id}`);
    }
    if (
      process.env.NODE_ENV !== 'production' &&
      'probe' in def &&
      def.probe !== undefined
    ) {
      for (const { def: other } of entries.values()) {
        if (
          'probe' in other &&
          other.probe === def.probe &&
          other.canRun !== def.canRun
        ) {
          console.warn(
            `Different predicates for probe ${def.probe}. Results will not be shared.`
          );
          break;
        }
      }
    }
    const rules = new Map<WhenExpr, Rule>();
    const places = 'surfaces' in def ? def.surfaces : [def];
    const expressions = places.map((p) => p.when);
    if ('surfaces' in def) expressions.push(def.precondition, def.toggled);
    const cleanup: Array<() => void> = [];
    function index<K, V>(map: Map<K, Set<V>>, bucketKey: K, value: V) {
      let bucket = map.get(bucketKey);
      if (!bucket) map.set(bucketKey, (bucket = new Set()));
      bucket.add(value);
      cleanup.push(() => {
        bucket.delete(value);
        if (!bucket.size) map.delete(bucketKey);
      });
    }
    for (const place of places) index(placements, place.surface, key);
    for (const expr of expressions) {
      if (!expr || rules.has(expr)) continue;
      const rule = { expr, value: false };
      const keys = new Set<string>();
      collect(expr, keys);
      for (const k of keys) index(inverse, k, rule);
      stale.add(rule);
      rules.set(expr, rule);
    }
    entries.set(key, { def, rules });
    tell();
    return () => {
      if (entries.get(key)?.rules !== rules) return;
      entries.delete(key);
      for (const rule of rules.values()) stale.delete(rule);
      cleanup.forEach((remove) => remove());
      promoted.delete(key);
      for (const [parent, child] of promoted) {
        if (child === def.id) promoted.delete(parent);
      }
      cache = new WeakMap();
      tell();
    };
  }

  function test(key: string, expr?: WhenExpr) {
    return !expr || !!entries.get(key)?.rules.get(expr)?.value;
  }
  function menu(id: string, surface: SurfaceId) {
    const key = subKey(surface, id);
    const def = entries.get(key)?.def;
    return def &&
      'surface' in def &&
      def.surface === surface &&
      test(key, def.when)
      ? def
      : undefined;
  }
  function listing(editor: Editor) {
    const { state, plugins, readOnly } = editor;
    let revision = revisions.get(editor);
    if (!revision) {
      const current = { value: 0 };
      editor.onConfigure(() => {
        current.value += 1;
      });
      revisions.set(editor, current);
      revision = current;
    }
    const version = revision.value;
    const last = cache.get(editor);
    if (
      last &&
      last.state === state &&
      last.plugins === plugins &&
      last.readOnly === readOnly &&
      last.version === version
    ) {
      return last.results;
    }
    const results: Results = new Map();
    cache.set(editor, { state, plugins, readOnly, version, results });
    return results;
  }
  function enabled(
    editor: Editor,
    def: CommandDef,
    results?: Results,
    blocked = preview(editor)
  ) {
    if (editor.readOnly || blocked || !test(def.id, def.precondition)) {
      return false;
    }
    function probe(
      key: CommandDef | CommandDef['canRun'],
      run: (tx: Transaction) => void
    ) {
      const known = results?.get(key);
      if (known !== undefined) {
        metrics.dryRunCacheHits += 1;
        return known;
      }
      metrics.dryRuns += 1;
      const allowed = editor.can(run);
      results?.set(key, allowed);
      return allowed;
    }
    if (!probe(undefined, (tx) => tx.emit('command.writable', true))) {
      return false;
    }
    const { canRun } = def;
    if (!canRun) return true;
    return probe(def.probe === undefined ? def : def.canRun, (tx) => {
      if (canRun(editor, tx) === false) tx.refuse('command-disabled');
    });
  }

  function list(
    editor: Editor,
    surface: SurfaceId,
    ctx: Context,
    query = '',
    options?: Readonly<{ submenuId?: string; includeSubmenuChildren?: boolean }>
  ) {
    sync(ctx);
    const results = listing(editor);
    const blocked = preview(editor);
    const raw = query.trim().replace(/^\/\s*/, '');
    const rows: ResolvedCommand[] = [];
    for (const id of placements.get(surface) ?? []) {
      const def = entries.get(id)?.def;
      if (!def || !('surfaces' in def)) continue;
      const place = def.surfaces.find((p) => {
        if (p.surface !== surface || !test(id, p.when)) return false;
        if (options?.submenuId !== undefined) {
          return (
            p.submenuId === options.submenuId && !!menu(p.submenuId, surface)
          );
        }
        if (!p.submenuId) return true;
        return (
          (!!raw || surface === 'mcp' || !!options?.includeSubmenuChildren) &&
          !!menu(p.submenuId, surface)
        );
      });
      if (!place) continue;
      const hit = match(def, raw);
      if (!hit) continue;
      rows.push({
        def: hit,
        enabled: enabled(editor, def, results, blocked),
        visible: true,
        toggled: !!def.toggled && test(id, def.toggled),
        group: place.group,
        order: place.order,
        ...(place.submenuId && { submenuId: place.submenuId }),
      });
    }
    return rows.sort(ordered);
  }

  return {
    subscribe,
    registerCommand: register,
    registerSubmenu: register,
    listForSurface: list,
    listSubmenus(surface, ctx) {
      sync(ctx);
      const rows: SubmenuDef[] = [];
      for (const key of placements.get(surface) ?? []) {
        const entry = entries.get(key)?.def;
        if (!entry || !('surface' in entry)) continue;
        const def = menu(entry.id, surface);
        if (!def) continue;
        const primaryId = promoted.get(key);
        rows.push(
          def.split && primaryId
            ? { ...def, split: { ...def.split, primaryId } }
            : def
        );
      }
      return rows.sort(ordered);
    },
    execute(editor, id, ctx, input, { surface } = {}) {
      const def = entries.get(id)?.def;
      if (!ctx || typeof ctx !== 'object' || !def || !('surfaces' in def)) {
        return false;
      }
      sync(ctx);
      if (
        surface !== undefined &&
        !def.surfaces.some(
          (p) =>
            p.surface === surface &&
            test(id, p.when) &&
            (!p.submenuId || menu(p.submenuId, surface))
        )
      ) {
        return false;
      }
      const args: Record<string, string> = Object.create(null);
      for (const arg of def.args ?? []) {
        const value =
          input && Object.hasOwn(input, arg.name) ? input[arg.name] : undefined;
        if (value === undefined || value === '') {
          if (arg.required) return false;
          continue;
        }
        if (
          typeof value !== 'string' &&
          (arg.type !== 'number' || typeof value !== 'number')
        ) {
          return false;
        }
        if (
          arg.type === 'number' &&
          (!String(value).trim() || !Number.isFinite(Number(value)))
        ) {
          return false;
        }
        if (
          arg.options &&
          !arg.options.some((o) => o.value === String(value))
        ) {
          return false;
        }
        args[arg.name] = String(value);
      }
      if (!enabled(editor, def)) return false;
      const promote = () => {
        if (entries.get(id)?.def === def) {
          for (const p of def.surfaces) {
            if (!p.submenuId || (surface && p.surface !== surface)) continue;
            const parentKey = subKey(p.surface, p.submenuId);
            const parent = entries.get(parentKey)?.def;
            if (parent && 'split' in parent && parent.split?.promoteLastUsed) {
              promoted.set(parentKey, id);
            }
          }
        }
      };
      if (def.runAsync) {
        return Promise.resolve(def.runAsync(editor, input && args)).then(
          (ok) => {
            const passed = ok !== false;
            if (passed) promote();
            return passed;
          }
        );
      }
      const { run } = def;
      if (!run) return false;
      const result = editor.updateResult((tx) => {
        if (run(editor, tx, input && args) === false) {
          tx.refuse('command-failed');
        }
      });
      if (result.status === 'committed') promote();
      return result.status !== 'refused';
    },
    toMcpTools(editor, ctx) {
      return list(editor, 'mcp', ctx)
        .filter((row) => row.enabled)
        .map(({ def }) => ({
          name: def.id,
          description: def.title,
          inputSchema: schema(def.args),
        }));
    },
    getMetrics: () => ({ ...metrics }),
  };
}
