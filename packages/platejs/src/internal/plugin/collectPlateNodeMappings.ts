import type { AnyBasePlugin } from '../../lib/plugin';
import { getPluginSchemaFamily } from '../utils/mergePlugins';
import {
  type CompiledModelBinding,
  getCompiledPlateModel,
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getPlateRuntime,
} from './compilePlateModel';
import { getPlateRuntimeOwner } from './plateRuntime';

export type NodeMappingContribution = Readonly<{
  declaration: Readonly<Record<string, unknown>>;
  format: string;
  owner: string;
  ownerPlugin: AnyBasePlugin;
  /** Element property keys the target plugin's own schema contributes. */
  ownedPropertyKeys: readonly string[];
  schema: CompiledModelBinding['schema'];
  /** Whether the target contributes an element, a mark, or neither. */
  targetKind: CompiledModelBinding['kind'];
  targetKey: string | null;
  targetPlugin: string;
  targetType: string | null;
}>;

const NODE_MAPPING_CACHE = new WeakMap<
  object,
  ReadonlyMap<string, readonly NodeMappingContribution[]>
>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const getTargetPlugin = (
  editor: object,
  owner: AnyBasePlugin,
  target: unknown
): AnyBasePlugin | null => {
  if (target === undefined) return owner;
  if (!isRecord(target) || typeof target.name !== 'string') {
    throw new Error(
      `Plate node mapping owner "${owner.name}" must target a plugin descriptor.`
    );
  }

  const installed = getCompiledPlatePlugin(editor, target.name);

  if (!installed || installed.enabled === false) return null;

  const authoredFamily = getPluginSchemaFamily(target);
  const installedFamily = getPluginSchemaFamily(installed);

  if (authoredFamily && installedFamily && authoredFamily !== installedFamily) {
    throw new Error(
      `Plate node mapping "${owner.name}" target "${target.name}" belongs to a different schema family than its authored descriptor.`
    );
  }

  return installed;
};

const collect = (editor: object) => {
  const byFormat = new Map<string, NodeMappingContribution[]>();

  getPlateRuntime(editor).pluginList.forEach((owner) => {
    if (!isRecord(owner.formats)) return;
    const { formats } = owner;

    (['docx', 'markdown', 'plainText'] as const).forEach((format) => {
      const value = formats[format];

      if (value === undefined) return;
      const declarations = Array.isArray(value) ? value : [value];

      declarations.forEach((declaration) => {
        if (!isRecord(declaration)) {
          throw new Error(
            `Plate node mapping "${owner.name}/${format}" must be an object.`
          );
        }

        const target = getTargetPlugin(editor, owner, declaration.target);

        if (!target) return;

        const binding = getCompiledPlateModelBinding(editor, target);
        const ownerBinding =
          target === owner
            ? binding
            : getCompiledPlateModelBinding(editor, owner);
        const targetKey =
          binding?.propertyKey ??
          (!binding?.elementType && binding?.elementPropertyKeys.length === 1
            ? binding.elementPropertyKeys[0]
            : null);

        if (
          !binding ||
          (!binding.elementType &&
            !targetKey &&
            binding.elementPropertyKeys.length === 0)
        ) {
          throw new Error(
            `Plate node mapping target "${target.name}" must own an element type or property key.`
          );
        }
        const ownedPropertyKeys =
          ownerBinding &&
          ownerBinding !== binding &&
          ownerBinding.elementPropertyKeys.length > 0
            ? Object.freeze([
                ...new Set([
                  ...binding.elementPropertyKeys,
                  ...ownerBinding.elementPropertyKeys,
                ]),
              ])
            : binding.elementPropertyKeys;
        const { target: _target, ...publicDeclaration } = declaration;
        const formatContributions = byFormat.get(format) ?? [];

        formatContributions.push(
          Object.freeze({
            declaration: Object.freeze(publicDeclaration),
            format,
            owner: owner.name,
            ownerPlugin: owner,
            ownedPropertyKeys,
            schema: binding.schema,
            targetKind: binding.kind,
            targetKey,
            targetPlugin: target.name,
            targetType: binding.elementType,
          })
        );
        byFormat.set(format, formatContributions);
      });
    });
  });

  return new Map(
    [...byFormat.entries()].map(([format, declarations]) => [
      format,
      Object.freeze(declarations),
    ])
  );
};

/**
 * Read schema-bound product formats without importing format ASTs.
 *
 * @internal
 */
export const getPlateNodeMappingContributions = (
  editor: object,
  format: string
): readonly NodeMappingContribution[] => {
  const owner = getPlateRuntimeOwner(editor);
  const { revision } = getCompiledPlateModel(owner);
  let byFormat = NODE_MAPPING_CACHE.get(revision);

  if (!byFormat) {
    byFormat = collect(owner);
    NODE_MAPPING_CACHE.set(revision, byFormat);
  }

  return byFormat.get(format) ?? [];
};
