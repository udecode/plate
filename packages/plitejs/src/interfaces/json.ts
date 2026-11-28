/** Immutable JSON object admitted by editor persistence and metadata. */
export type EditorJsonObject = Readonly<{ [key: string]: EditorJsonValue }>;

/** Immutable JSON data admitted by editor persistence and schema properties. */
export type EditorJsonValue =
  | boolean
  | null
  | number
  | string
  | readonly EditorJsonValue[]
  | EditorJsonObject;
