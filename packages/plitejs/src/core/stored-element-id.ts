import { isRecord, type JsonRecord } from './change/json';
import {
  isElementNode,
  type JsonNode,
  type PreparedTokenSlice,
  PROPERTY_SECTION_LENGTH,
} from './change/tokens';
import type { PropertyModification } from './change/transform';

export const storedElementIdOf = (node: JsonNode): string | undefined => {
  const id = isElementNode(node) ? node.id : undefined;

  return typeof id === 'string' ? id : undefined;
};

export const withoutStoredElementId = (
  props: Readonly<JsonRecord>
): Readonly<JsonRecord> => {
  if (typeof props.id !== 'string') return props;
  const { id: _id, ...rest } = props;

  return rest;
};

const keysOf = (node: JsonRecord) =>
  Object.keys(node).filter(
    (key) => key !== 'id' || storedElementIdOf(node as JsonNode) === undefined
  );

const same = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => same(item, right[index]))
    );
  }
  if (!isRecord(left) || !isRecord(right)) return false;

  const keys = keysOf(left);

  return (
    keys.length === keysOf(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && same(left[key], right[key])
    )
  );
};

const withoutPropertiesId = (value: unknown) =>
  isRecord(value) && !('text' in value) ? withoutStoredElementId(value) : value;

export const alike = (left: unknown, right: unknown) =>
  same(withoutPropertiesId(left), withoutPropertiesId(right));

const isIdOnlyPropertyDelta = (
  data: PreparedTokenSlice | readonly PropertyModification[] | null | undefined
) =>
  Array.isArray(data) &&
  data.length === 1 &&
  data[0]?.key === 'id' &&
  data[0].type === 'set' &&
  typeof data[0].value === 'string';

export const changeEditedRanges = (
  change: Readonly<{
    data: ReadonlyArray<
      PreparedTokenSlice | readonly PropertyModification[] | null
    >;
    sections: readonly number[];
  }>,
  side: 'from' | 'to',
  ignoreIdOnly = false
): Array<readonly [number, number]> => {
  const ranges: Array<readonly [number, number]> = [];
  let position = 0;

  for (let index = 0; index < change.sections.length; index += 2) {
    const length = change.sections[index];
    const inserted = change.sections[index + 1];
    const size = side === 'to' && inserted >= 0 ? inserted : length;

    if (
      inserted !== -1 &&
      !(
        ignoreIdOnly &&
        inserted === PROPERTY_SECTION_LENGTH &&
        isIdOnlyPropertyDelta(change.data[index >> 1])
      )
    ) {
      ranges.push([position, position + size]);
    }
    position += size;
  }

  return ranges;
};
