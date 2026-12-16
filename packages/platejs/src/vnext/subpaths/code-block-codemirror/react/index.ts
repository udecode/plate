export interface CodeMirrorMountedSurface {
  readonly destroy: () => void;
  readonly focus: () => void;
  readonly getLanguage: () => string;
  readonly getSelection: () => Readonly<{ end: number; start: number }>;
  readonly getValue: () => string;
  readonly setLanguage: (language: string) => void;
  readonly setReadOnly: (readOnly: boolean) => void;
  readonly setSelection: (start: number, end: number) => void;
  readonly setValue: (value: string) => void;
  readonly update: (input: {
    readonly changes: readonly unknown[] | null;
    readonly state: Readonly<{
      readonly config?: unknown;
      readonly readOnly?: boolean;
      readonly text?: string;
      readonly value?: string;
    }>;
  }) => void;
}

export interface CodeMirrorExternalTextMountContext<TConfig = unknown> {
  readonly actions: {
    readonly dispatch?: (input: {
      readonly baseVersion: number;
      readonly changes: ReadonlyArray<{
        readonly from: number;
        readonly insert: string;
        readonly to: number;
      }>;
      readonly intent: 'composition' | 'cut' | 'drop' | 'input' | 'paste';
      readonly selection: { readonly anchor: number; readonly focus: number };
    }) => void;
    readonly [key: string]: unknown;
  };
  readonly host: HTMLElement;
  readonly state: {
    readonly config?: TConfig;
    readonly readOnly?: boolean;
    readonly text?: string;
    readonly version?: number;
    readonly [key: string]: unknown;
  };
}

export interface CodeMirrorMountOptions {
  readonly initialValue?: string;
  readonly language?: string;
  readonly onBlur?: () => void;
  readonly onChange?: (value: string) => void;
  readonly onFocus?: () => void;
  readonly readOnly?: boolean;
}

export interface CodeMirrorExternalView {
  readonly destroy: () => void;
  readonly focus: () => void;
  readonly getValue?: () => string;
  readonly setValue: (value: string) => void;
}

export interface CodeMirrorAdapterOptions {
  readonly createView?: (params: {
    readonly container: HTMLElement;
    readonly doc: string;
    readonly extensions: readonly unknown[];
    readonly language: string;
    readonly onChange: (value: string) => void;
    readonly readOnly: boolean;
  }) => CodeMirrorExternalView;
  readonly extensions?: readonly unknown[];
  readonly language?: string;
  readonly loadLanguage?: (name: string) => unknown;
  readonly onBlur?: () => void;
  readonly onChange?: (value: string) => void;
  readonly onFocus?: () => void;
  readonly readOnly?: boolean;
  readonly value?: string;
  readonly [key: string]: unknown;
}

export function createCodeMirrorAdapter<TConfig = unknown>(
  options?: CodeMirrorAdapterOptions
) {
  const defaultLanguage = options?.language ?? 'plaintext';
  const defaultReadOnly = Boolean(options?.readOnly);

  return {
    language: defaultLanguage,
    mount: (
      containerOrContext:
        | HTMLElement
        | CodeMirrorExternalTextMountContext<TConfig>,
      mountOptions?: CodeMirrorMountOptions
    ): CodeMirrorMountedSurface => {
      const isContext =
        typeof containerOrContext === 'object' &&
        containerOrContext !== null &&
        'host' in containerOrContext;
      const container = isContext
        ? containerOrContext.host
        : containerOrContext;
      const contextState = isContext ? containerOrContext.state : undefined;
      const contextActions = isContext ? containerOrContext.actions : undefined;
      const cfg =
        contextState?.config && typeof contextState.config === 'object'
          ? (contextState.config as { readonly language?: string })
          : undefined;
      let currentVersion =
        typeof contextState?.version === 'number' ? contextState.version : 0;
      let currentLanguage =
        mountOptions?.language ?? cfg?.language ?? defaultLanguage;
      let currentReadOnly =
        mountOptions?.readOnly ?? contextState?.readOnly ?? defaultReadOnly;
      let currentValue =
        mountOptions?.initialValue ??
        contextState?.text ??
        options?.value ??
        '';
      const onChange = (next: string) => {
        const prevLen = currentValue.length;
        currentValue = next;
        mountOptions?.onChange?.(next);
        options?.onChange?.(next);
        contextActions?.dispatch?.({
          baseVersion: currentVersion,
          changes: [{ from: 0, insert: next, to: prevLen }],
          intent: 'input',
          selection: { anchor: next.length, focus: next.length },
        });
      };
      const onFocus = mountOptions?.onFocus ?? options?.onFocus;
      const onBlur = mountOptions?.onBlur ?? options?.onBlur;

      if (options?.loadLanguage) {
        void options.loadLanguage(currentLanguage);
      }

      if (options?.createView) {
        const view = options.createView({
          container,
          doc: currentValue,
          extensions: options.extensions ?? [],
          language: currentLanguage,
          onChange,
          readOnly: currentReadOnly,
        });
        const setValue = (nextValue: string) => {
          currentValue = nextValue;
          view.setValue(nextValue);
        };
        const setLanguage = (nextLang: string) => {
          currentLanguage = nextLang;
          options.loadLanguage?.(nextLang);
        };
        const setReadOnly = (ro: boolean) => {
          currentReadOnly = ro;
        };
        return {
          destroy: () => {
            view.destroy();
          },
          focus: () => {
            view.focus();
          },
          getLanguage: () => currentLanguage,
          getSelection: () => ({
            end: currentValue.length,
            start: currentValue.length,
          }),
          getValue: () => view.getValue?.() ?? currentValue,
          setLanguage,
          setReadOnly,
          setSelection: () => {},
          setValue,
          update: ({ state }) => {
            const nextText = state.text ?? state.value;
            if (typeof nextText === 'string' && nextText !== currentValue) {
              setValue(nextText);
            }
            if (typeof state.readOnly === 'boolean') {
              setReadOnly(state.readOnly);
            }
            const nextCfg =
              state.config && typeof state.config === 'object'
                ? (state.config as { readonly language?: string })
                : undefined;
            if (nextCfg?.language && nextCfg.language !== currentLanguage) {
              setLanguage(nextCfg.language);
            }
          },
        };
      }

      const ownerDoc = container.ownerDocument;
      const textarea = ownerDoc.createElement('textarea');
      textarea.value = currentValue;
      textarea.readOnly = currentReadOnly;
      textarea.spellcheck = false;
      textarea.dataset.codeEditor = 'codemirror-surface';
      textarea.dataset.language = currentLanguage;
      textarea.style.width = '100%';
      textarea.style.fontFamily = 'monospace';
      textarea.style.resize = 'none';
      textarea.style.outline = 'none';
      textarea.style.background = 'transparent';
      textarea.style.border = '0';

      const handleInput = () => {
        currentValue = textarea.value;
        onChange?.(currentValue);
      };

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Tab' && !currentReadOnly) {
          // native-override: insert two-space code indentation on Tab inside mounted code textarea
          event.preventDefault();
          const start = textarea.selectionStart ?? currentValue.length;
          const end = textarea.selectionEnd ?? start;
          const next = `${textarea.value.slice(0, start)}  ${textarea.value.slice(end)}`;
          textarea.value = next;
          textarea.selectionStart = start + 2;
          textarea.selectionEnd = start + 2;
          currentValue = next;
          onChange?.(currentValue);
        }
      };

      const handleFocus = () => {
        onFocus?.();
      };

      const handleBlur = () => {
        onBlur?.();
      };

      textarea.addEventListener('input', handleInput);
      textarea.addEventListener('keydown', handleKeyDown);
      textarea.addEventListener('focus', handleFocus);
      textarea.addEventListener('blur', handleBlur);
      container.append(textarea);

      const setLanguage = (nextLang: string) => {
        currentLanguage = nextLang;
        textarea.dataset.language = nextLang;
        options?.loadLanguage?.(nextLang);
      };
      const setReadOnly = (ro: boolean) => {
        currentReadOnly = ro;
        textarea.readOnly = ro;
      };
      const setValue = (nextValue: string) => {
        if (textarea.value === nextValue) return;
        const prevStart = textarea.selectionStart;
        const prevEnd = textarea.selectionEnd;
        currentValue = nextValue;
        textarea.value = nextValue;
        if (
          ownerDoc.activeElement === textarea &&
          prevStart !== null &&
          prevEnd !== null
        ) {
          const clampedStart = Math.min(prevStart, nextValue.length);
          const clampedEnd = Math.min(prevEnd, nextValue.length);
          textarea.selectionStart = clampedStart;
          textarea.selectionEnd = clampedEnd;
        }
      };

      return {
        destroy: () => {
          textarea.removeEventListener('input', handleInput);
          textarea.removeEventListener('keydown', handleKeyDown);
          textarea.removeEventListener('focus', handleFocus);
          textarea.removeEventListener('blur', handleBlur);
          textarea.remove();
        },
        focus: () => {
          textarea.focus();
        },
        getLanguage: () => currentLanguage,
        getSelection: () => ({
          end: textarea.selectionEnd ?? 0,
          start: textarea.selectionStart ?? 0,
        }),
        getValue: () => textarea.value,
        setLanguage,
        setReadOnly,
        setSelection: (start: number, end: number) => {
          textarea.selectionStart = start;
          textarea.selectionEnd = end;
        },
        setValue,
        update: ({ state }) => {
          if (typeof (state as { version?: unknown }).version === 'number') {
            currentVersion = (state as { version: number }).version;
          }
          const nextText = state.text ?? state.value;
          if (typeof nextText === 'string' && nextText !== textarea.value) {
            setValue(nextText);
          }
          if (typeof state.readOnly === 'boolean') {
            setReadOnly(state.readOnly);
          }
          const nextCfg =
            state.config && typeof state.config === 'object'
              ? (state.config as { readonly language?: string })
              : undefined;
          if (nextCfg?.language && nextCfg.language !== currentLanguage) {
            setLanguage(nextCfg.language);
          }
        },
      };
    },
    readOnly: defaultReadOnly,
  };
}
