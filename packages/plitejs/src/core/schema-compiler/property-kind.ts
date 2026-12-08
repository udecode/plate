import type { EditorJsonValue } from '../../interfaces/json';
import type {
  PropertyValueDescriptor,
  PropertyValueKind,
} from '../../interfaces/schema';

const PROPERTY_VALUE_KINDS = new Set<string>([
  'boolean',
  'counter',
  'enum',
  'json',
  'number',
  'set',
  'string',
]);

export const isPropertyValueKind = (
  value: unknown
): value is PropertyValueKind =>
  typeof value === 'string' && PROPERTY_VALUE_KINDS.has(value);

export const matchesPropertyScalarKind = (
  descriptor: PropertyValueDescriptor,
  canonical: EditorJsonValue
): boolean => {
  switch (descriptor.kind) {
    case 'boolean': {
      return typeof canonical === 'boolean';
    }
    case 'counter': {
      return typeof canonical === 'number' && Number.isSafeInteger(canonical);
    }
    case 'enum': {
      return (
        typeof canonical === 'string' &&
        (
          descriptor as PropertyValueDescriptor & {
            values: readonly string[];
          }
        ).values.includes(canonical)
      );
    }
    case 'json': {
      return true;
    }
    case 'number': {
      return typeof canonical === 'number';
    }
    case 'string': {
      return typeof canonical === 'string';
    }
    default: {
      return false;
    }
  }
};
