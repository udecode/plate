import type { Editor, ElementNode } from '../../../core';
import type {
  DocxBlockProps,
  DocxEncodeContext,
  DocxMarkEncodeContext,
  DocxPropertyEncodeContext,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import {
  getCompiledPlateModel,
  getEditorRuntimeOwner,
  getPlateNodeMappingContributions,
  getPlateRuntime,
} from '../../internal/plateAdapter.internal';

export type ElementEncoderEntry = Readonly<{
  encode: (context: DocxEncodeContext) => unknown;
  owner: string;
  plugin: string;
  schema: unknown;
}>;

type ElementTextFormatEntry = Readonly<{
  dropped: string;
  plugin: string;
  text: (context: Readonly<{ node: ElementNode }>) => string;
  type: string;
}>;

type MarkEncoderEntry = Readonly<{
  encode: (context: DocxMarkEncodeContext) => DocxRunMarks | null;
  key: string;
  owner: string;
  plugin: string;
  schema: unknown;
}>;

type MarkDroppedEntry = Readonly<{
  dropped: string;
  key: string;
  plugin: string;
}>;

type PropertyEncoderEntry = Readonly<{
  encode: (context: DocxPropertyEncodeContext) => DocxBlockProps | null;
  owner: string;
  plugin: string;
  property: string;
  schema: unknown;
}>;

type PropertyDroppedEntry = Readonly<{
  dropped: string;
  plugin: string;
  property: string;
}>;

export type CollectedDocxFormats = Readonly<{
  elementEncoders: ReadonlyMap<string, ElementEncoderEntry>;
  elementTextFormats: ReadonlyMap<string, ElementTextFormatEntry>;
  markDropped: ReadonlyMap<string, MarkDroppedEntry>;
  markEncoders: ReadonlyMap<string, MarkEncoderEntry>;
  propertyDropped: readonly PropertyDroppedEntry[];
  propertyEncoders: ReadonlyMap<string, readonly PropertyEncoderEntry[]>;
  schemaMarks: ReadonlyMap<string, string>;
}>;

const ELEMENT_DROPPED_FIELDS = new Set(['dropped', 'text']);
const ELEMENT_ENCODE_FIELDS = new Set(['decode', 'encode', 'node']);
const MARK_DROPPED_FIELDS = new Set(['dropped']);
const MARK_ENCODE_FIELDS = new Set(['decode', 'encode', 'mark']);
const PROPERTY_DROPPED_FIELDS = new Set(['dropped', 'property']);
const PROPERTY_ENCODE_FIELDS = new Set(['decode', 'encode', 'property']);

const assertAllowedFields = (
  owner: string,
  kind: string,
  declaration: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>
) => {
  for (const field of Object.keys(declaration)) {
    if (!allowed.has(field)) {
      throw new Error(
        `DOCX node mapping "${owner}" has unknown ${kind} field "${field}".`
      );
    }
  }
};

const DOCX_FORMATS_CACHE = new WeakMap<object, CollectedDocxFormats>();

export const collectDocxFormats = (editor: Editor): CollectedDocxFormats => {
  const runtimeOwner = getEditorRuntimeOwner(editor);
  const model = getCompiledPlateModel(runtimeOwner);
  const cached = DOCX_FORMATS_CACHE.get(model.revision);

  if (cached) return cached;

  const elementEncoders = new Map<string, ElementEncoderEntry>();
  const elementTextFormats = new Map<string, ElementTextFormatEntry>();
  const markEncoders = new Map<string, MarkEncoderEntry>();
  const markDropped = new Map<string, MarkDroppedEntry>();
  const propertyEncoders = new Map<string, PropertyEncoderEntry[]>();
  const propertyDropped: PropertyDroppedEntry[] = [];
  const seenElementTargets = new Map<string, string>();
  const seenMarkTargets = new Map<string, string>();
  const seenPropertyTargets = new Map<string, string>();

  for (const {
    declaration,
    ownedPropertyKeys,
    owner,
    schema,
    targetKey,
    targetKind,
    targetPlugin,
    targetType,
  } of getPlateNodeMappingContributions(runtimeOwner, 'docx')) {
    const hasEncode = declaration.encode !== undefined;
    const hasDecode = declaration.decode !== undefined;
    const hasDropped = declaration.dropped !== undefined;

    if (hasEncode && hasDropped) {
      throw new Error(
        `DOCX node mapping "${owner}" cannot define both encode and dropped.`
      );
    }
    if (!hasEncode && !hasDropped && !hasDecode) {
      throw new Error(
        `DOCX node mapping "${owner}" must define encode, decode, or dropped.`
      );
    }
    if (hasEncode && typeof declaration.encode !== 'function') {
      throw new Error(
        `DOCX node mapping "${owner}" encode must be a function.`
      );
    }
    if (hasDecode && typeof declaration.decode !== 'function') {
      throw new Error(
        `DOCX node mapping "${owner}" decode must be a function.`
      );
    }
    if (hasDropped && typeof declaration.dropped !== 'string') {
      throw new Error(
        `DOCX node mapping "${owner}" must define a dropped warning message.`
      );
    }
    if (!hasEncode && !hasDropped) {
      continue;
    }

    if (targetType !== null) {
      const prior = seenElementTargets.get(targetType);

      if (prior && prior !== owner) {
        throw new Error(
          `DOCX node mappings "${prior}" and "${owner}" both target element "${targetPlugin}".`
        );
      }
      seenElementTargets.set(targetType, owner);
      elementEncoders.delete(targetType);
      elementTextFormats.delete(targetType);

      if (hasEncode) {
        assertAllowedFields(
          owner,
          'element',
          declaration,
          ELEMENT_ENCODE_FIELDS
        );
        elementTextFormats.delete(targetType);
        elementEncoders.set(targetType, {
          encode: declaration.encode as ElementEncoderEntry['encode'],
          owner,
          plugin: targetPlugin,
          schema,
        });
      } else {
        assertAllowedFields(
          owner,
          'element',
          declaration,
          ELEMENT_DROPPED_FIELDS
        );
        if (typeof declaration.text !== 'function') {
          throw new Error(
            `DOCX node mapping "${owner}" must define dropped and text for an element.`
          );
        }
        elementEncoders.delete(targetType);
        elementTextFormats.set(targetType, {
          dropped: declaration.dropped as string,
          plugin: targetPlugin,
          text: declaration.text as ElementTextFormatEntry['text'],
          type: targetType,
        });
      }
      continue;
    }

    const hasTextProperty =
      targetKind === 'mark' ||
      Object.values(
        (schema as { properties?: Record<string, { placement?: string }> })
          .properties ?? {}
      ).some((handle) => handle?.placement === 'text');
    const isElementPropertyMapping =
      ownedPropertyKeys.length > 0 &&
      (!hasTextProperty || declaration.property !== undefined);

    if (!isElementPropertyMapping && hasTextProperty && targetKey) {
      const prior = seenMarkTargets.get(targetPlugin);

      if (prior && prior !== owner) {
        throw new Error(
          `DOCX node mappings "${prior}" and "${owner}" both target mark "${targetPlugin}".`
        );
      }
      seenMarkTargets.set(targetPlugin, owner);
      markEncoders.delete(targetKey);
      markDropped.delete(targetKey);

      if (hasEncode) {
        assertAllowedFields(owner, 'mark', declaration, MARK_ENCODE_FIELDS);
        markDropped.delete(targetKey);
        markEncoders.set(targetKey, {
          encode: declaration.encode as MarkEncoderEntry['encode'],
          key: targetKey,
          owner,
          plugin: targetPlugin,
          schema,
        });
      } else {
        assertAllowedFields(owner, 'mark', declaration, MARK_DROPPED_FIELDS);
        markEncoders.delete(targetKey);
        markDropped.set(targetKey, {
          dropped: declaration.dropped as string,
          key: targetKey,
          plugin: targetPlugin,
        });
      }
      continue;
    }

    if (!isElementPropertyMapping) {
      throw new Error(
        `DOCX node mapping "${owner}" must target an element type, text mark, or element property.`
      );
    }
    if (
      declaration.property !== undefined &&
      typeof declaration.property !== 'string'
    ) {
      throw new Error(
        `DOCX node mapping "${owner}" property must be a string.`
      );
    }

    const property =
      typeof declaration.property === 'string'
        ? declaration.property
        : targetKey;

    if (!property || !ownedPropertyKeys.includes(property)) {
      throw new Error(
        `DOCX node mapping "${owner}" must name an element property owned by "${targetPlugin}".`
      );
    }

    const propertyKey = `${targetPlugin}:${property}`;
    const prior = seenPropertyTargets.get(propertyKey);

    if (prior && prior !== owner) {
      throw new Error(
        `DOCX node mappings "${prior}" and "${owner}" both target property "${property}" of "${targetPlugin}".`
      );
    }
    seenPropertyTargets.set(propertyKey, owner);

    if (hasEncode) {
      assertAllowedFields(
        owner,
        'property',
        declaration,
        PROPERTY_ENCODE_FIELDS
      );
      const droppedIndex = propertyDropped.findIndex(
        (entry) => entry.plugin === targetPlugin && entry.property === property
      );

      if (droppedIndex !== -1) propertyDropped.splice(droppedIndex, 1);

      const list = propertyEncoders.get(property) ?? [];
      const existingIndex = list.findIndex(
        (entry) => entry.plugin === targetPlugin
      );
      const nextEntry = {
        encode: declaration.encode as PropertyEncoderEntry['encode'],
        owner,
        plugin: targetPlugin,
        property,
        schema,
      };

      if (existingIndex === -1) {
        list.push(nextEntry);
      } else {
        list[existingIndex] = nextEntry;
      }
      propertyEncoders.set(property, list);
    } else {
      assertAllowedFields(
        owner,
        'property',
        declaration,
        PROPERTY_DROPPED_FIELDS
      );
      const list = propertyEncoders.get(property);

      if (list) {
        const existingIndex = list.findIndex(
          (entry) => entry.plugin === targetPlugin
        );

        if (existingIndex !== -1) {
          list.splice(existingIndex, 1);
          if (list.length === 0) propertyEncoders.delete(property);
        }
      }

      const droppedIndex = propertyDropped.findIndex(
        (entry) => entry.plugin === targetPlugin && entry.property === property
      );
      const nextDropped = {
        dropped: declaration.dropped as string,
        plugin: targetPlugin,
        property,
      };

      if (droppedIndex === -1) {
        propertyDropped.push(nextDropped);
      } else {
        propertyDropped[droppedIndex] = nextDropped;
      }
    }
  }

  const schemaMarks = new Map<string, string>();
  const runtime = getPlateRuntime(runtimeOwner);

  for (const binding of model.bindings) {
    if (binding.kind !== 'mark' || !binding.propertyKey) continue;
    if (runtime.plugins[binding.name]?.enabled === false) continue;
    schemaMarks.set(binding.propertyKey, binding.name);
  }

  const compiled = Object.freeze({
    elementEncoders,
    elementTextFormats,
    markDropped,
    markEncoders,
    propertyDropped,
    propertyEncoders,
    schemaMarks,
  });

  DOCX_FORMATS_CACHE.set(model.revision, compiled);

  return compiled;
};
