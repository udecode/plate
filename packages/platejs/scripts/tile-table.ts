import type {
  BlockProps,
  BlockTileSpecEntry,
  CompiledPlugins,
  CompiledSchema,
  ContributionEntry,
  ElementNode,
  PluginDOMConfig,
  TileSpec,
} from '../src/core';
import { getFacetByName } from '../src/core/plugin-core';
import { isString } from '../src/core/plugin-utils';
import { sanitizeTag, VALID_ALIGNS } from '../src/core/render-spec';
import type { CompiledTileTable, Tile } from '../src/dom/contracts';
import {
  applyAttrs,
  KIT_INJECT_PATH,
  KIT_INJECT_SIBLINGS,
  KIT_INJECT_UNKEYED_NODE,
  kitInjectFlags,
} from '../src/dom/create-leaf';
import { ATTR_NODE, ATTR_TYPE, syncAttr } from '../src/dom/dom-tree';
import {
  isPlainBlockProps,
  PLAIN_TAG_RE,
  resolveTile,
} from '../src/dom/render/tiles';
import type { DOMSpec, WidgetHoleHooks } from '../src/dom/types';

const PLAIN_TYPE_RE = /^(?:blockquote|h[1-6]|heading|p|paragraph)$/;

const tileCacheKey = (props: BlockProps): string =>
  props.type === 'heading'
    ? `heading:${typeof props.level === 'number' || typeof props.level === 'string' ? props.level : 1}`
    : props.type;

interface CompiledTileTableExtended extends CompiledTileTable {
  readonly resolvePlain: (node: ElementNode) => Tile | null;
}

export function createCompiledTileTable(
  doc: Document,
  domSpec?: DOMSpec,
  plugins?: CompiledPlugins,
  schema?: CompiledSchema,
  widgetHooks?: WidgetHoleHooks,
  readOnly = false,
  editor?: unknown
): CompiledTileTableExtended {
  const cache = new Map<string, Tile>();
  const blocked =
    Boolean(domSpec?.element) ||
    Boolean(
      kitInjectFlags(plugins) &
      (KIT_INJECT_PATH | KIT_INJECT_SIBLINGS | KIT_INJECT_UNKEYED_NODE)
    ) ||
    Boolean(
      getFacetByName<ReadonlyMap<string, readonly unknown[]>>(
        plugins,
        'platejs:slot'
      )?.get('wrapNodeChildren')?.length
    );
  const resolve = (props: BlockProps): Tile => {
    const k = tileCacheKey(props);
    const hit = cache.get(k);
    if (hit) return hit;
    const { type } = props;
    const entry = getFacetByName<readonly ContributionEntry[]>(
      plugins,
      'platejs:contribution'
    )?.find(
      (e) =>
        e.id === 'view.block-spec' &&
        (e.value as BlockTileSpecEntry | undefined)?.type === type
    )?.value as BlockTileSpecEntry | undefined;
    const [rFlags, rHostTag, rSpec] = resolveTile(
      { children: [{ text: 'a' }], ...props },
      [0],
      domSpec,
      plugins,
      schema,
      widgetHooks,
      false,
      readOnly,
      editor
    );
    const spec: TileSpec = entry ? entry.block(props) : rSpec;
    const tag = entry ? sanitizeTag(spec.tag, rHostTag) : rHostTag;
    const plainTextEligible =
      !blocked &&
      !(rFlags & 21) &&
      !spec.wrappers?.length &&
      PLAIN_TAG_RE.test(tag) &&
      spec.plainTextEligible !== false &&
      (Boolean(entry) ||
        !getFacetByName<
          ReadonlyMap<string, NonNullable<PluginDOMConfig['element']>>
        >(plugins, 'platejs:domElementSpec')?.has(type) ||
        PLAIN_TYPE_RE.test(type));
    const proto = doc.createElement(tag);
    applyAttrs(
      proto,
      entry ? { className: spec.className, style: spec.style } : rSpec
    );
    if (entry && spec.attrs) {
      for (const [ak, v] of Object.entries(spec.attrs)) {
        if (v !== undefined && v !== false) {
          proto.setAttribute(ak, v === true ? '' : String(v));
        }
      }
    }
    proto.setAttribute(ATTR_NODE, 'element');
    proto.setAttribute(ATTR_TYPE, type);
    const tile: Tile = {
      clone: (d) =>
        (proto.ownerDocument === d
          ? proto.cloneNode(false)
          : d.importNode(proto, false)) as HTMLElement,
      patch: (el, prev, next) =>
        plainTextEligible &&
        prev.type === next.type &&
        (next.type !== 'heading' || prev.level === next.level) &&
        (prev.align === next.align ||
          (syncAttr(
            el,
            'data-align',
            isString(next.align) && VALID_ALIGNS.has(next.align)
              ? next.align
              : null
          ),
          true)),
      plainTextEligible,
      proto,
      spec,
      tag,
    };
    cache.set(k, tile);
    return tile;
  };
  return {
    get: (type) => cache.get(type),
    resolve,
    resolvePlain(node) {
      const tile = resolve(node);
      return tile.plainTextEligible &&
        isPlainBlockProps(node, tile.spec.dependsOn)
        ? tile
        : null;
    },
  };
}
