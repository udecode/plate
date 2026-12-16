export interface CodeMirrorAdapterOptions {
  readonly extensions?: readonly any[];
  readonly language?: string;
  readonly loadLanguage?: (name: string) => unknown;
  readonly readOnly?: boolean;
  readonly [key: string]: unknown;
}

export function createCodeMirrorAdapter(options?: CodeMirrorAdapterOptions) {
  return {
    language: options?.language ?? 'plaintext',
    mount: (_container: HTMLElement) => ({
      destroy: () => {},
      focus: () => {},
      setValue: (_value: string) => {},
    }),
    readOnly: Boolean(options?.readOnly),
  };
}
