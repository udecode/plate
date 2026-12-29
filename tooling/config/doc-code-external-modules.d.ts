declare module 'vite' {
  export interface UserConfig {
    build?: {
      cssCodeSplit?: boolean;
      outDir?: string;
      target?: string;
    };
    plugins?: unknown[];
  }
  export function defineConfig(config: UserConfig): UserConfig;
}

declare module '@vitejs/plugin-react' {
  export default function viteReact(options?: Record<string, unknown>): unknown;
}

declare module 'vite-plugin-singlefile' {
  export function viteSingleFile(options?: Record<string, unknown>): unknown;
}

declare module 'react-native' {
  export interface KeyboardEvent {
    endCoordinates: {
      height: number;
      screenX: number;
      screenY: number;
      width: number;
    };
  }
  export interface EmitterSubscription {
    remove(): void;
  }
  export const Keyboard: {
    addListener(
      eventType: 'keyboardDidHide' | 'keyboardDidShow',
      listener: (event: KeyboardEvent) => void
    ): EmitterSubscription;
  };
  export const View: import('react').ComponentType<{
    children?: import('react').ReactNode;
    style?: Record<string, unknown>;
  }>;
  export const Text: import('react').ComponentType<{
    children?: import('react').ReactNode;
    style?: Record<string, unknown>;
  }>;
  export const Pressable: import('react').ComponentType<{
    children?: import('react').ReactNode;
    disabled?: boolean;
    onPress?: () => void;
    style?: Record<string, unknown>;
  }>;
}

declare module 'react-native-webview' {
  export interface WebViewMessageEvent {
    nativeEvent: {
      data: string;
    };
  }
  export interface WebViewProps {
    hideKeyboardAccessoryView?: boolean;
    keyboardDisplayRequiresUserAction?: boolean;
    onContentProcessDidTerminate?: () => void;
    onMessage?: (event: WebViewMessageEvent) => void;
    originWhitelist?: string[];
    ref?: import('react').Ref<WebView>;
    source: { html: string } | { uri: string };
    style?: Record<string, unknown>;
  }
  export interface WebView {
    injectJavaScript(script: string): void;
    reload(): void;
  }
  export const WebView: import('react').ForwardRefExoticComponent<
    WebViewProps & import('react').RefAttributes<WebView>
  >;
}

declare module 'unified' {
  export interface Processor {
    freeze(): Processor;
    parse(source: string): import('platejs/markdown').MdRoot;
    stringify(tree: import('platejs/markdown').MdRoot): string;
    use(plugin: unknown): Processor;
  }
  export function unified(): Processor;
}

declare module 'remark-directive' {
  export default function remarkDirective(): void;
}

declare module 'remark-parse' {
  export default function remarkParse(): void;
}

declare module 'remark-stringify' {
  export default function remarkStringify(): void;
}
