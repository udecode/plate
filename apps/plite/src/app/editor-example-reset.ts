export type ExampleResetMountOptions = {
  exampleId?: string;
  url?: string;
};

export type ExampleResetController = {
  exampleId: string;
  isMounted?: () => boolean;
  mount: (options?: ExampleResetMountOptions | string) => Promise<void> | void;
  supportsExample?: (exampleId: string) => boolean;
  supportsQueryChange?: boolean;
  unmount: () => Promise<void> | void;
};

declare global {
  interface Window {
    __EDITOR_EXAMPLE_RESET__?: ExampleResetController;
  }
}
