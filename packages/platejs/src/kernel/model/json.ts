import { fromG3Node, pagesOf } from '../engine/model/bridge';
import type { Leaf, Tree } from '../engine/model/tree';
import type { Doc } from './types';

/** The JSON of what a page holds, without the brackets. An edit leaves most pages as they are. */
function pageJson(page: Tree): string {
  if (page.json !== undefined) return page.json;
  const json = page.height
    ? (page.items as readonly Tree[]).map(pageJson).join(',')
    : JSON.stringify((page as Leaf).items.map(fromG3Node)).slice(1, -1);
  // The pages above would hold the same text again.
  if (json.length <= 32_768) page.json = json;
  return json;
}
/** The JSON of `doc.toJSON().children`. A document of another copy of the kernel has none. */
export function childrenJson(doc: Doc): string | undefined {
  const page = pagesOf(doc);
  return page && `[${pageJson(page)}]`;
}
