import { pluginElementType } from '../../../core';
import type { CompiledMarkdownHost } from './vnextRuntimeAdapter';

export const getMarkdownClipboardUnwrapTypes = ({
  editor,
  kit,
}: CompiledMarkdownHost): ReadonlySet<string> => {
  const types = new Set<string>();
  const boardType = editor ? pluginElementType(editor, 'board') : 'board';
  const boardRootAllowed = (
    boardType
      ? kit.schema.element(boardType)?.contentRoots?.shapes?.content
      : undefined
  ) as
    | {
        readonly allowed?: {
          readonly kind?: string;
          readonly types?: readonly string[];
        };
      }
    | undefined;
  if (
    boardRootAllowed?.allowed?.kind === 'types' &&
    Array.isArray(boardRootAllowed.allowed.types)
  ) {
    for (const type of boardRootAllowed.allowed.types) types.add(type);
  }
  const boardOpts = kit.plugins.pluginOptions.get('board');
  const targets = boardOpts?.targetPlugins;
  if (editor && Array.isArray(targets)) {
    for (const target of targets) {
      const name =
        typeof target === 'string'
          ? target
          : target && typeof target === 'object'
            ? ((target as { readonly key?: string; readonly name?: string })
                .key ?? (target as { readonly name?: string }).name)
            : undefined;
      if (name && kit.plugins.pluginKeys.has(name)) {
        const type = pluginElementType(editor, name);
        if (type) types.add(type);
      }
    }
  }
  return types;
};
