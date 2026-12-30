export const EXAMPLE_NAMES_AND_PATHS = [
  ['Plain Text', 'plaintext'],
  ['Rich Text', 'richtext'],
  ['Custom Placeholder', 'custom-placeholder'],
  ['Editable Voids', 'editable-voids'],
  ['Schema Reconfiguration', 'schema-reconfiguration'],
] as const;

export type PliteExampleId = (typeof EXAMPLE_NAMES_AND_PATHS)[number][1];
