'use client';

import { cn } from 'cn';
import {
  TriangleAlert,
  Ban,
  CheckIcon,
  Code2,
  Columns2,
  CopyIcon,
  EyeIcon,
  FrameIcon,
  GitBranchIcon,
  Loader2Icon,
  LockIcon,
  MoreHorizontalIcon,
  PaletteIcon,
  RefreshCwIcon,
  Scan,
  ShieldCheckIcon,
  SquareSplitHorizontal,
  ZoomOutIcon,
} from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import {
  buildMcpAppChipRef,
  buildNestedSrcdocShellHtml,
  compileMcpUiCsp,
  MCP_APP_MIME_TYPE,
  MCP_APPS_PROTOCOL_VERSION,
  type McpUiDisplayMode,
  type McpUiHostContext,
  type McpUiResourceCsp,
  type McpUiTheme,
  type OpenLinkPolicy,
  parseMcpUiRpcMessage,
  parseMcpUiUri,
  serializeHostContextCss,
  validateMcpOpenLinkUrl,
  validateSandboxBoundary,
} from 'platejs/labs/mcp-apps';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import { observeResize } from '@/registry/lib/resize-observer';

import { DIFF_PLUGINS } from './artifact-diff-plugins';
import {
  ARTIFACT_HEADER_ICON_BUTTON,
  ARTIFACT_MENU_ICON,
  ARTIFACT_MENU_ITEM,
  ARTIFACT_MENU_LABEL,
  ARTIFACT_SEGMENT_GROUP,
  ArtifactModalityShell,
  useArtifactHostChrome,
} from './artifact-modality-shell';
import { ArtifactSandboxSource } from './artifact-sandbox-shell';
import {
  ArtifactStatusDot,
  type ArtifactStatusTone,
  getArtifactStatusPillClassName,
} from './artifact-status-pill';
import { DocumentDiff } from './diff';
import { MiddleTruncate } from './middle-truncate';

export {
  type ArtifactSandboxTabContract,
  createArtifactSandboxTab,
} from 'platejs/labs/mcp-apps';

/** One entry of the pane's sandbox activity log. */
export type ArtifactSandboxRpcEvent = Readonly<{
  detail: string;
  direction: 'in' | 'out';
  id: number;
  method: string;
  tone: 'blocked' | 'info' | 'ok';
}>;

export type ArtifactSandboxPaneProps = Readonly<{
  className?: string;
  /** Domains the artifact declares; everything else stays blocked. */
  csp?: McpUiResourceCsp;
  defaultDisplayMode?: McpUiDisplayMode;
  defaultTab?: 'code' | 'diff' | 'preview';
  defaultTheme?: McpUiTheme;
  /** Milliseconds before a cross-origin sandbox handshake fails cleanly. */
  handshakeTimeoutMs?: number;
  /** Per-theme CSS variables merged over the pane's neutral host palette. */
  hostCssVariables?: Readonly<
    Partial<Record<McpUiTheme, Readonly<Record<string, string>>>>
  >;
  html: string;
  /** Called with each event the pane logs, including blocked attempts. */
  onEvent?: (event: ArtifactSandboxRpcEvent) => void;
  /** Called for `ui/message`, with a host-built chip the widget cannot forge. */
  onMessage?: (
    message: Readonly<{
      chip: Readonly<{ label: string; ref: string }>;
      text: string;
    }>
  ) => void;
  /** Makes the Code tab an editable source field. */
  onHtmlChange?: (nextHtml: string) => void;
  onModelContext?: (context: Readonly<Record<string, unknown>>) => void;
  /** Shows a Reset action in the Code tab once `html` differs from `previousHtml`. */
  onResetHtml?: () => void;
  onToolCall?: (
    call: Readonly<{
      arguments: Readonly<Record<string, unknown>>;
      name: string;
    }>
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  openLinkPolicy?: OpenLinkPolicy;
  previousHtml?: string;
  resourceUri?: string;
  /** A cross-origin proxy page; without it the pane uses a nested srcdoc shell. */
  sandboxProxyUrl?: string;
  /** Connection and save state merged into the CSP status badge. */
  sandboxStatus?: ArtifactSandboxStatus;
  syncStatusSlot?: React.ReactNode;
  title: string;
}>;

export type ArtifactSandboxStatus = Readonly<{
  action?: React.ReactNode;
  badgeLabel?: string;
  /** True while the host is compiling the launch token or proxy URL. */
  compiling?: boolean;
  note?: string;
  /** Invoked when the user retries after a sandbox handshake failure. */
  onRetry?: () => void;
  saveLabel?: string;
  verified?: boolean;
}>;

type Lifecycle =
  | 'compiling'
  | 'error'
  | 'idle'
  | 'initialized'
  | 'initializing';

const DISPLAY_MODES: readonly McpUiDisplayMode[] = [
  'inline',
  'fullscreen',
  'pip',
];
const PROXY_SANDBOX = 'allow-scripts allow-same-origin';
const HOST_INFO = { name: 'artifact-sandbox-pane', version: '1.0.0' };
const MAX_EVENTS = 24;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 8000;
const SANDBOX_INLINE_CONTROLS_MIN_WIDTH = 700;
const SANDBOX_PIP_INLINE_MIN_WIDTH = 860;

const HOST_PALETTE: Record<McpUiTheme, Readonly<Record<string, string>>> = {
  dark: {
    '--color-accent': '#fafafa',
    '--color-background-primary': '#0a0a0a',
    '--color-background-secondary': '#171717',
    '--color-border-primary': '#262626',
    '--color-text-primary': '#fafafa',
    '--color-text-secondary': '#a3a3a3',
  },
  light: {
    '--color-accent': '#171717',
    '--color-background-primary': '#ffffff',
    '--color-background-secondary': '#f5f5f5',
    '--color-border-primary': '#e5e5e5',
    '--color-text-primary': '#0a0a0a',
    '--color-text-secondary': '#525252',
  },
};

const subscribeNever = () => () => {};

const originOf = (url: string) => {
  try {
    const { origin } = new URL(url);

    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
};

const contextKey = (context: McpUiHostContext) =>
  `${context.displayMode}|${context.platform}|${serializeHostContextCss(context)}`;

const toSlug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

const contentText = (content: unknown) =>
  Array.isArray(content)
    ? content
        .flatMap((block) =>
          typeof block === 'object' &&
          block !== null &&
          'text' in block &&
          typeof block.text === 'string'
            ? [block.text]
            : []
        )
        .join(' ')
        .trim()
    : '';

const rawRequestId = (raw: unknown) =>
  typeof raw === 'object' &&
  raw !== null &&
  'id' in raw &&
  (typeof raw.id === 'string' || typeof raw.id === 'number')
    ? raw.id
    : undefined;

const hostOf = (url: unknown) =>
  typeof url === 'string'
    ? (originOf(url) ?? url).replace(/^https?:\/\//, '')
    : '';

const toCodeDocument = (html: string): EditorDocumentValue => ({
  children: [
    {
      children: [{ text: html }],
      id: 'sandbox-source',
      language: 'html',
      type: 'codeBlock',
    },
  ],
});

/**
 * Runs an MCP App (SEP-1865) or generated HTML artifact in an isolated iframe
 * with Preview, Code and Diff tabs, a live CSP shield and host theming.
 */
export function ArtifactSandboxPane({
  className,
  csp,
  defaultDisplayMode = 'inline',
  defaultTab = 'preview',
  defaultTheme = 'light',
  handshakeTimeoutMs,
  hostCssVariables,
  html,
  onEvent,
  onHtmlChange,
  onMessage,
  onModelContext,
  onResetHtml,
  onToolCall,
  openLinkPolicy,
  previousHtml,
  resourceUri,
  sandboxProxyUrl,
  sandboxStatus,
  syncStatusSlot,
  title,
}: ArtifactSandboxPaneProps) {
  const sectionRef = React.useRef<HTMLElement>(null);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const sendRef = React.useRef<((payload: object) => void) | null>(null);
  const lifecycleRef = React.useRef<Lifecycle>('idle');
  const sentContextRef = React.useRef('');
  const resourceSentRef = React.useRef(false);
  const proxyReadyRef = React.useRef(false);
  const eventIdRef = React.useRef(0);
  const [paneWidth, setPaneWidth] = React.useState<number | null>(null);
  const [overflowOpen, setOverflowOpen] = React.useState(false);
  const [tab, setTab] = React.useState(defaultTab);
  const [viewport, setViewport] = React.useState<'desktop' | 'mobile'>(
    'desktop'
  );
  const [theme, setTheme] = React.useState(defaultTheme);
  React.useEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      setTheme(root.classList.contains('dark') ? 'dark' : 'light');
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributeFilter: ['class'], attributes: true });

    return () => observer.disconnect();
  }, []);
  const [displayMode, setDisplayMode] = React.useState(defaultDisplayMode);
  const [events, setEvents] = React.useState<
    readonly ArtifactSandboxRpcEvent[]
  >([]);
  const [blockedCount, setBlockedCount] = React.useState(0);
  const [reloadKey, setReloadKey] = React.useState(0);
  const hostOrigin = React.useSyncExternalStore(
    subscribeNever,
    () => window.location.origin,
    () => null
  );

  const compiled = compileMcpUiCsp(csp);
  const compiling = Boolean(sandboxStatus?.compiling);
  const shellHtml = sandboxProxyUrl ? null : html;
  const shellCsp = sandboxProxyUrl ? null : compiled.metaValue;
  const frameSessionKey = compiling
    ? 'compiling'
    : `${sandboxProxyUrl ?? `srcdoc:${shellCsp ?? ''}:${shellHtml ?? ''}`}:${reloadKey}`;
  const [runtimeState, setRuntimeState] = React.useState<{
    lifecycle: 'idle' | 'initialized' | 'initializing';
    sandboxError: string | null;
    sessionKey: string;
    shellReady: boolean;
  }>({
    lifecycle: 'idle',
    sandboxError: null,
    sessionKey: frameSessionKey,
    shellReady: false,
  });
  const activeRuntime =
    runtimeState.sessionKey === frameSessionKey
      ? runtimeState
      : {
          lifecycle: 'idle' as const,
          sandboxError: null,
          sessionKey: frameSessionKey,
          shellReady: false,
        };
  const { lifecycle, sandboxError, shellReady } = activeRuntime;
  const patchRuntime = (
    patch: Partial<{
      lifecycle: 'idle' | 'initialized' | 'initializing';
      sandboxError: string | null;
      shellReady: boolean;
    }>
  ) => {
    setRuntimeState((current) => ({
      ...(current.sessionKey === frameSessionKey
        ? current
        : {
            lifecycle: 'idle' as const,
            sandboxError: null,
            sessionKey: frameSessionKey,
            shellReady: false,
          }),
      ...patch,
    }));
  };
  const proxyOrigin = sandboxProxyUrl ? originOf(sandboxProxyUrl) : undefined;
  const boundary =
    sandboxProxyUrl && hostOrigin
      ? validateSandboxBoundary({
          hostOrigin,
          proxyOrigin,
          sandbox: PROXY_SANDBOX,
          topology: 'double-iframe-proxy',
        })
      : null;
  const refusal = boundary && !boundary.ok ? boundary.reason : null;
  const parsedUri = resourceUri ? parseMcpUiUri(resourceUri) : null;
  const hostContext: McpUiHostContext = {
    availableDisplayModes: DISPLAY_MODES,
    displayMode,
    platform: viewport === 'mobile' ? 'mobile' : 'web',
    styles: {
      variables: { ...HOST_PALETTE[theme], ...hostCssVariables?.[theme] },
    },
    theme,
  };
  const currentContextKey = contextKey(hostContext);

  const record = (
    method: string,
    detail: string,
    tone: ArtifactSandboxRpcEvent['tone'],
    direction: ArtifactSandboxRpcEvent['direction'] = 'in'
  ) => {
    eventIdRef.current += 1;
    const event = { detail, direction, id: eventIdRef.current, method, tone };

    setEvents((current) => [event, ...current].slice(0, MAX_EVENTS));
    if (tone === 'blocked') setBlockedCount((count) => count + 1);
    onEvent?.(event);
  };

  const reply = (id: number | string | undefined, result: object) => {
    if (id !== undefined) sendRef.current?.({ id, jsonrpc: '2.0', result });
  };

  const fail = (
    id: number | string | undefined,
    code: number,
    message: string
  ) => {
    if (id !== undefined) {
      sendRef.current?.({ error: { code, message }, id, jsonrpc: '2.0' });
    }
  };

  const flushHostContext = () => {
    if (lifecycleRef.current !== 'initialized') return;
    if (sentContextRef.current === currentContextKey) return;

    sentContextRef.current = currentContextKey;
    sendRef.current?.({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: hostContext,
    });
    record('host-context-changed', `${theme} · ${displayMode}`, 'info', 'out');
  };

  const sendProxyResource = () => {
    if (!proxyOrigin) return;
    resourceSentRef.current = true;
    sendRef.current?.({
      jsonrpc: '2.0',
      method: 'ui/notifications/sandbox-resource-ready',
      params: {
        csp: compiled.effectiveCsp,
        html,
        sandbox: 'allow-scripts',
      },
    });
    record('sandbox-resource-ready', proxyOrigin, 'info', 'out');
  };

  const handleRpc = React.useEffectEvent((raw: unknown) => {
    const parsed = parseMcpUiRpcMessage(raw);

    if (!parsed.ok) {
      record('rejected', parsed.reason, 'blocked');
      fail(rawRequestId(raw), parsed.code, parsed.reason);

      return;
    }
    if (parsed.message.kind === 'response') return;

    const { id, kind, method, params } = parsed.message;

    if (
      kind === 'request' &&
      lifecycleRef.current !== 'initialized' &&
      method !== 'ui/initialize' &&
      method !== 'ping'
    ) {
      record(method, 'Rejected before initialization', 'blocked');
      fail(id, -32_600, 'App is not initialized.');

      return;
    }

    switch (method) {
      case 'ui/initialize': {
        lifecycleRef.current = 'initializing';
        patchRuntime({ lifecycle: 'initializing' });
        sentContextRef.current = currentContextKey;
        reply(id, {
          hostCapabilities: {
            message: {},
            openLinks: {},
            updateModelContext: {},
            ...(onToolCall ? { serverTools: {} } : {}),
          },
          hostContext,
          hostInfo: HOST_INFO,
          protocolVersion: MCP_APPS_PROTOCOL_VERSION,
        });
        record(method, `Protocol ${MCP_APPS_PROTOCOL_VERSION}`, 'ok');
        break;
      }
      case 'ui/notifications/initialized': {
        if (lifecycleRef.current !== 'initializing') break;
        lifecycleRef.current = 'initialized';
        patchRuntime({ lifecycle: 'initialized', sandboxError: null });
        record(method, 'Widget ready', 'ok');
        flushHostContext();
        break;
      }
      case 'ui/notifications/sandbox-proxy-ready': {
        if (!proxyOrigin || resourceSentRef.current) break;
        proxyReadyRef.current = true;
        sendProxyResource();
        break;
      }
      case 'ui/message': {
        const text = contentText(params.content);

        if (!text) {
          fail(id, -32_602, 'ui/message needs text content.');
          break;
        }

        const chip = buildMcpAppChipRef({
          label: text,
          serverId: parsedUri?.host ?? 'local',
          slug: `${parsedUri?.path.replace(/^\/+/, '') ?? 'widget'}/${toSlug(text)}`,
        });

        onMessage?.({ chip, text });
        reply(id, {});
        record(method, chip.ref, 'ok');
        break;
      }
      case 'ui/open-link': {
        const check = validateMcpOpenLinkUrl(
          String(params.url),
          openLinkPolicy
        );

        if (check.ok) {
          window.open(check.normalizedUrl, '_blank', 'noopener,noreferrer');
          reply(id, {});
          record(method, check.hostname, 'ok');
        } else {
          fail(id, -32_602, check.reason);
          record(
            method,
            `Blocked ${check.code.replaceAll('-', ' ')}`,
            'blocked'
          );
        }
        break;
      }
      case 'ui/request-display-mode': {
        const mode =
          DISPLAY_MODES.find((item) => item === params.mode) ?? displayMode;

        setDisplayMode(mode);
        reply(id, { mode });
        record(method, mode, 'info');
        break;
      }
      case 'ui/update-model-context': {
        onModelContext?.(params);
        reply(id, {});
        record(method, 'Model context updated', 'info');
        break;
      }
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';

        if (!onToolCall) {
          fail(id, -32_601, 'This host exposes no tools.');
          record(method, `${name} · no tool handler`, 'blocked');
          break;
        }
        const args =
          typeof params.arguments === 'object' && params.arguments !== null
            ? { ...params.arguments }
            : {};

        Promise.resolve(onToolCall({ arguments: args, name })).then(
          (result) => reply(id, result),
          (error: unknown) => fail(id, -32_603, String(error))
        );
        record(method, name, 'info');
        break;
      }
      case 'resources/read': {
        if (resourceUri && params.uri === resourceUri) {
          reply(id, {
            contents: [
              { mimeType: MCP_APP_MIME_TYPE, text: html, uri: resourceUri },
            ],
          });
        } else {
          fail(id, -32_602, 'Unknown resource.');
        }
        record(method, String(params.uri), 'info');
        break;
      }
      case 'notifications/message': {
        if (params.logger === 'csp') {
          const data =
            typeof params.data === 'object' && params.data !== null
              ? params.data
              : {};
          const directive =
            'violatedDirective' in data
              ? String(data.violatedDirective)
              : 'csp';
          const target = 'blockedURI' in data ? hostOf(data.blockedURI) : '';

          record('egress', `${directive} · ${target || 'inline'}`, 'blocked');
        } else if (params.level === 'error') {
          const data =
            typeof params.data === 'object' && params.data !== null
              ? params.data
              : null;
          const code =
            data && 'code' in data && typeof data.code === 'string'
              ? data.code
              : '';
          const detail =
            code === 'template-sha256-mismatch'
              ? 'HTML digest did not match the signed sandbox launch token.'
              : code === 'unexpected-guest-navigation'
                ? 'The app tried to navigate inside the sandbox and was blocked.'
                : typeof params.data === 'string' && params.data.trim()
                  ? params.data
                  : code
                    ? `Sandbox reported an error (${code}).`
                    : 'Sandbox failed to start the app preview.';

          record(code || 'sandbox-error', detail, 'blocked');
          if (
            code === 'template-sha256-mismatch' ||
            code === 'unexpected-guest-navigation' ||
            lifecycleRef.current !== 'initialized'
          ) {
            patchRuntime({ sandboxError: detail });
          }
        } else {
          record(
            'log',
            typeof params.data === 'string' ? params.data : 'Widget log',
            'info'
          );
        }
        break;
      }
      case 'ping': {
        reply(id, {});
        break;
      }
      case 'ui/notifications/size-changed': {
        break;
      }
      default: {
        if (kind === 'request') fail(id, -32_601, `${method} is not handled.`);
        record(method, 'Not handled by this host', 'info');
      }
    }
  });

  const onUnexpectedNavigation = React.useEffectEvent(() => {
    record(
      'navigation',
      'Widget tried to navigate; sandbox reloaded',
      'blocked'
    );
    setReloadKey((key) => key + 1);
  });

  const onShellReady = React.useEffectEvent(() => {
    patchRuntime({ shellReady: true });
  });

  const onHandshakeTimeout = React.useEffectEvent(() => {
    const reason = proxyReadyRef.current
      ? 'The app did not complete its sandbox ready handshake in time.'
      : 'The sandbox proxy did not respond in time.';

    record('handshake-timeout', reason, 'blocked');
    patchRuntime({ sandboxError: reason });
  });

  const buildShell = React.useEffectEvent((channelId: string, origin: string) =>
    buildNestedSrcdocShellHtml({
      channelId,
      cspMetaValue: compiled.metaValue,
      guestHtml: html,
      hostContext,
      hostOrigin: origin,
    })
  );

  const syncHostContext = React.useEffectEvent(() => flushHostContext());

  // The proxy announces itself once per iframe load, so later `html` edits
  // are pushed to the already-ready proxy, which reloads its inner guest.
  const resendProxyResource = React.useEffectEvent(() => {
    if (!proxyReadyRef.current) return;
    lifecycleRef.current = 'idle';
    resourceSentRef.current = false;
    patchRuntime({ lifecycle: 'idle', sandboxError: null, shellReady: false });
    sendProxyResource();
  });

  const effectiveTimeoutMs = Math.max(
    50,
    handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
  );

  React.useEffect(() => {
    const frame = iframeRef.current;

    proxyReadyRef.current = false;
    lifecycleRef.current = 'idle';
    resourceSentRef.current = false;
    if (compiling || !frame || !hostOrigin || refusal) return undefined;

    let listener: (event: MessageEvent) => void;
    let blobUrl: string | null = null;
    let onCspViolation: ((event: SecurityPolicyViolationEvent) => void) | null =
      null;

    if (sandboxProxyUrl) {
      if (!proxyOrigin) return undefined;
      sendRef.current = (payload) =>
        frame.contentWindow?.postMessage(payload, proxyOrigin);
      listener = (event) => {
        if (event.origin !== proxyOrigin) return;
        if (event.source !== frame.contentWindow) return;
        handleRpc(event.data);
      };
      window.addEventListener('message', listener);
    } else {
      const channelId = crypto.randomUUID();

      // The shell runs in an opaque origin, so '*' is the only target that
      // reaches it; the channel id and source check bind both directions.
      sendRef.current = (payload) =>
        frame.contentWindow?.postMessage(
          { __sandboxShell: true, channelId, payload },
          '*'
        );
      listener = (event) => {
        if (event.source !== frame.contentWindow) return;

        const data: unknown = event.data;

        if (
          typeof data !== 'object' ||
          data === null ||
          !('__sandboxShell' in data) ||
          data.__sandboxShell !== true ||
          !('channelId' in data) ||
          data.channelId !== channelId
        ) {
          return;
        }
        if ('event' in data && data.event === 'shell-ready') {
          if (onCspViolation) {
            document.removeEventListener(
              'securitypolicyviolation',
              onCspViolation
            );
            onCspViolation = null;
          }
          onShellReady();
        } else if ('event' in data && data.event === 'unexpected-navigation') {
          onUnexpectedNavigation();
        } else if ('payload' in data) {
          handleRpc(data.payload);
        }
      };

      window.addEventListener('message', listener);

      const shellDoc = buildShell(channelId, hostOrigin);

      // Load the outer opaque shell via a blob URL when permitted so Chromium's
      // sandboxed OOPIF navigation attaches cleanly before the inner srcdoc
      // guest mounts; fall back to srcdoc if a host CSP blocks blob frames.
      if (
        typeof Blob !== 'undefined' &&
        typeof URL.createObjectURL === 'function'
      ) {
        const nextBlobUrl = URL.createObjectURL(
          new Blob([shellDoc], { type: 'text/html' })
        );
        blobUrl = nextBlobUrl;
        onCspViolation = (event) => {
          if (event.disposition === 'report') return;

          const directive =
            event.effectiveDirective || event.violatedDirective || '';
          const blockedUri = event.blockedURI || '';

          if (
            (directive.startsWith('frame-src') ||
              directive.startsWith('child-src') ||
              directive.startsWith('default-src')) &&
            (blockedUri === 'blob' ||
              blockedUri === nextBlobUrl ||
              blockedUri.startsWith('blob:'))
          ) {
            if (onCspViolation) {
              document.removeEventListener(
                'securitypolicyviolation',
                onCspViolation
              );
              onCspViolation = null;
            }
            if (blobUrl) {
              URL.revokeObjectURL(blobUrl);
              blobUrl = null;
            }
            frame.removeAttribute('src');
            frame.srcdoc = shellDoc;
          }
        };
        document.addEventListener('securitypolicyviolation', onCspViolation);
        frame.removeAttribute('srcdoc');
        frame.src = nextBlobUrl;
      } else {
        frame.srcdoc = shellDoc;
      }
    }

    return () => {
      window.removeEventListener('message', listener);
      if (onCspViolation) {
        document.removeEventListener('securitypolicyviolation', onCspViolation);
      }
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
      sendRef.current = null;
    };
  }, [
    compiling,
    hostOrigin,
    shellCsp,
    shellHtml,
    proxyOrigin,
    refusal,
    reloadKey,
    sandboxProxyUrl,
  ]);

  React.useEffect(() => {
    if (sandboxProxyUrl && !compiling) resendProxyResource();
  }, [compiling, html, sandboxProxyUrl]);

  React.useEffect(() => {
    if (
      !sandboxProxyUrl ||
      compiling ||
      refusal ||
      sandboxError ||
      lifecycle === 'initialized'
    ) {
      return undefined;
    }

    const timer = window.setTimeout(() => {
      onHandshakeTimeout();
    }, effectiveTimeoutMs);

    return () => window.clearTimeout(timer);
  }, [
    compiling,
    effectiveTimeoutMs,
    lifecycle,
    refusal,
    reloadKey,
    sandboxError,
    sandboxProxyUrl,
  ]);

  const hostChrome = useArtifactHostChrome();
  const isHosted = hostChrome !== null;

  React.useEffect(() => {
    const node = sectionRef.current;
    if (!node) return undefined;

    const measure = () => {
      setPaneWidth(Math.round(node.getBoundingClientRect().width));
    };

    measure();

    return observeResize(node, measure);
  }, [isHosted]);

  React.useEffect(() => {
    syncHostContext();
  }, [currentContextKey]);

  const floating = displayMode !== 'inline';
  const effectiveLifecycle: Lifecycle = compiling
    ? 'compiling'
    : sandboxError
      ? 'error'
      : lifecycle;
  const requiresHandshake = Boolean(sandboxProxyUrl || sandboxStatus?.verified);
  const isFrameReady =
    !compiling &&
    !sandboxError &&
    (requiresHandshake
      ? lifecycle === 'initialized'
      : shellReady || lifecycle === 'initialized');
  const handleRetry = () => {
    lifecycleRef.current = 'idle';
    resourceSentRef.current = false;
    setReloadKey((key) => key + 1);
    sandboxStatus?.onRetry?.();
  };
  const connectSrc = compiled.directives['connect-src']?.join(' ') ?? "'none'";
  const inlineSyncStatus = !sandboxStatus && !isHosted ? syncStatusSlot : null;
  const toggleViewport = () =>
    setViewport((current) => (current === 'mobile' ? 'desktop' : 'mobile'));
  const toggleTheme = () =>
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  const toggleFullscreen = () =>
    setDisplayMode((current) =>
      current === 'fullscreen' ? 'inline' : 'fullscreen'
    );
  const togglePip = () =>
    setDisplayMode((current) => (current === 'pip' ? 'inline' : 'pip'));
  const viewportLabel =
    viewport === 'mobile' ? 'Desktop width' : 'Mobile width';
  const themeLabel =
    theme === 'dark' ? 'Light widget theme' : 'Dark widget theme';
  const fullscreenLabel =
    displayMode === 'fullscreen' ? 'Exit fullscreen' : 'Fullscreen';
  const pipLabel = displayMode === 'pip' ? 'Dock widget' : 'Picture in picture';
  const showPrimaryOverflow =
    paneWidth === null || paneWidth < SANDBOX_INLINE_CONTROLS_MIN_WIDTH;
  const showPipOverflow =
    paneWidth === null || paneWidth < SANDBOX_PIP_INLINE_MIN_WIDTH;

  const renderOverflowMenuItems = (
    withDivider: boolean,
    onSelect?: () => void
  ) => {
    if (!showPrimaryOverflow && !showPipOverflow) return null;

    return (
      <>
        <p className={ARTIFACT_MENU_LABEL}>Sandbox</p>
        {showPrimaryOverflow ? (
          <>
            <button
              aria-pressed={viewport === 'mobile'}
              className={ARTIFACT_MENU_ITEM}
              data-slot="sandbox-overflow-viewport"
              onClick={() => {
                toggleViewport();
                onSelect?.();
              }}
              type="button"
            >
              {viewport === 'mobile' ? (
                <FrameIcon className={ARTIFACT_MENU_ICON} />
              ) : (
                <Columns2 className={ARTIFACT_MENU_ICON} />
              )}
              {viewportLabel}
            </button>
            <button
              aria-pressed={theme === 'dark'}
              className={ARTIFACT_MENU_ITEM}
              data-slot="sandbox-overflow-theme"
              onClick={() => {
                toggleTheme();
                onSelect?.();
              }}
              type="button"
            >
              <PaletteIcon className={ARTIFACT_MENU_ICON} />
              {themeLabel}
            </button>
            <button
              aria-pressed={displayMode === 'fullscreen'}
              className={ARTIFACT_MENU_ITEM}
              data-slot="sandbox-overflow-fullscreen"
              onClick={() => {
                toggleFullscreen();
                onSelect?.();
              }}
              type="button"
            >
              <Scan className={ARTIFACT_MENU_ICON} />
              {fullscreenLabel}
            </button>
          </>
        ) : null}
        {showPipOverflow ? (
          <button
            aria-pressed={displayMode === 'pip'}
            className={ARTIFACT_MENU_ITEM}
            data-slot="sandbox-overflow-pip"
            onClick={() => {
              togglePip();
              onSelect?.();
            }}
            type="button"
          >
            <SquareSplitHorizontal className={ARTIFACT_MENU_ICON} />
            {pipLabel}
          </button>
        ) : null}
        {withDivider ? <div className="my-1 h-px bg-border" /> : null}
      </>
    );
  };

  const statusNode = (
    <>
      {inlineSyncStatus ? (
        <div className="flex shrink-0 items-center">{inlineSyncStatus}</div>
      ) : null}
      <SandboxStatusBadge
        blockedCount={blockedCount}
        connectSrc={connectSrc}
        errorMessage={sandboxError}
        events={events}
        lifecycle={effectiveLifecycle}
        proxyMode={Boolean(sandboxProxyUrl)}
        resourceUri={resourceUri}
        status={sandboxStatus}
        syncStatusSlot={inlineSyncStatus ? null : syncStatusSlot}
      />
    </>
  );

  const headerActions = (
    <>
      <div aria-label="View" className={ARTIFACT_SEGMENT_GROUP} role="tablist">
        {(
          [
            [
              'preview',
              'Preview',
              <EyeIcon key="preview" className="size-3.5 shrink-0" />,
            ],
            [
              'code',
              'Code',
              <Code2 key="code" className="size-3.5 shrink-0" />,
            ],
            [
              'diff',
              'Diff',
              <GitBranchIcon key="diff" className="size-3.5 shrink-0" />,
            ],
          ] as ReadonlyArray<
            readonly ['code' | 'diff' | 'preview', string, React.ReactNode]
          >
        ).map(([value, label, icon]) => (
          <button
            key={value}
            aria-label={label}
            aria-selected={tab === value}
            className="extend-touch-target inline-flex h-9 w-auto shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium text-foreground/75 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs md:h-6.5 md:px-2"
            data-state={tab === value ? 'active' : 'inactive'}
            onClick={() => setTab(value)}
            role="tab"
            title={label}
            type="button"
          >
            <span className="hidden @[700px]:inline-flex">{icon}</span>
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="hidden shrink-0 items-center gap-0.5 @[700px]:flex">
        <Button
          aria-label={viewportLabel}
          className={ARTIFACT_HEADER_ICON_BUTTON}
          onClick={toggleViewport}
          size="icon-sm"
          title={viewportLabel}
          type="button"
          variant="ghost"
        >
          {viewport === 'mobile' ? <FrameIcon /> : <Columns2 />}
        </Button>
        <Button
          aria-label={themeLabel}
          className={ARTIFACT_HEADER_ICON_BUTTON}
          onClick={toggleTheme}
          size="icon-sm"
          title={themeLabel}
          type="button"
          variant="ghost"
        >
          <PaletteIcon />
        </Button>
        <Button
          aria-label="Fullscreen"
          aria-pressed={displayMode === 'fullscreen'}
          className={ARTIFACT_HEADER_ICON_BUTTON}
          onClick={toggleFullscreen}
          size="icon-sm"
          title="Fullscreen"
          type="button"
          variant="ghost"
        >
          <Scan />
        </Button>
        <Button
          aria-label="Picture in picture"
          aria-pressed={displayMode === 'pip'}
          className={cn(
            ARTIFACT_HEADER_ICON_BUTTON,
            'hidden @[860px]:inline-flex'
          )}
          onClick={togglePip}
          size="icon-sm"
          title="Picture in picture"
          type="button"
          variant="ghost"
        >
          <SquareSplitHorizontal />
        </Button>
      </div>
    </>
  );

  const standaloneOverflow = (
    <Popover onOpenChange={setOverflowOpen} open={overflowOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label="Sandbox options"
          className={cn(ARTIFACT_HEADER_ICON_BUTTON, '@[860px]:hidden')}
          data-slot="sandbox-more-trigger"
          size="icon-sm"
          title="Sandbox options"
          type="button"
          variant="ghost"
        >
          <MoreHorizontalIcon className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-56 gap-0 p-1.5"
        data-slot="sandbox-more-menu"
      >
        {renderOverflowMenuItems(false, () => setOverflowOpen(false))}
      </PopoverContent>
    </Popover>
  );

  return (
    <ArtifactModalityShell
      ref={sectionRef}
      className={cn('overflow-hidden', className)}
      dataSlot="artifact-sandbox-pane"
      dataState={effectiveLifecycle}
      dataTab={tab}
      headerActions={headerActions}
      headerSlot="artifact-sandbox-header"
      moreMenuItems={({ close }) => renderOverflowMenuItems(true, close)}
      standaloneRight={standaloneOverflow}
      status={statusNode}
      title={title}
    >
      <div
        className={cn(
          'relative min-h-0 flex-1 bg-muted/40',
          tab === 'code' || (tab === 'diff' && previousHtml !== undefined)
            ? 'overflow-hidden'
            : 'overflow-auto'
        )}
        data-slot="artifact-sandbox-body"
      >
        {refusal ? (
          <div
            className="m-4 flex gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-800 dark:text-rose-200"
            data-slot="artifact-sandbox-refusal"
            role="alert"
          >
            <Ban className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-medium">Sandbox refused to mount</p>
              <p className="mt-1 text-rose-800/80 dark:text-rose-200/80">
                {refusal}
              </p>
            </div>
          </div>
        ) : (
          <div
            className={cn(
              floating && 'contents',
              !floating && tab === 'preview' && 'flex h-full p-3',
              !floating && tab !== 'preview' && 'hidden'
            )}
            data-slot="artifact-sandbox-stage"
          >
            <div
              className={cn(
                'flex flex-col overflow-hidden border bg-background',
                displayMode === 'inline' &&
                  (viewport === 'mobile'
                    ? 'mx-auto h-full w-full max-w-[390px] rounded-2xl shadow-sm'
                    : 'h-full w-full rounded-lg'),
                displayMode === 'fullscreen' &&
                  'fixed inset-4 z-50 rounded-xl shadow-2xl',
                displayMode === 'pip' &&
                  'fixed right-4 bottom-4 z-50 h-[340px] w-[min(380px,calc(100vw-2rem))] rounded-xl shadow-xl'
              )}
              data-display-mode={displayMode}
              data-slot="artifact-sandbox-frame"
              data-viewport={viewport}
            >
              {floating ? (
                <div className="flex h-8 shrink-0 items-center justify-between border-b px-2 text-xs text-muted-foreground">
                  <span className="truncate">{title}</span>
                  <Button
                    aria-label="Dock widget"
                    onClick={() => setDisplayMode('inline')}
                    size="icon-xs"
                    variant="ghost"
                  >
                    <ZoomOutIcon />
                  </Button>
                </div>
              ) : null}
              <div className="relative flex min-h-0 w-full flex-1">
                {compiling ? null : sandboxProxyUrl ? (
                  <iframe
                    key={`${sandboxProxyUrl}:${reloadKey}`}
                    ref={iframeRef}
                    className="min-h-0 w-full flex-1"
                    referrerPolicy="no-referrer"
                    sandbox={PROXY_SANDBOX}
                    src={sandboxProxyUrl}
                    title={title}
                  />
                ) : (
                  <iframe
                    key={`srcdoc:${reloadKey}`}
                    ref={iframeRef}
                    className="min-h-0 w-full flex-1"
                    referrerPolicy="no-referrer"
                    sandbox="allow-scripts"
                    title={title}
                  />
                )}
                {sandboxError ? (
                  <div
                    className="absolute inset-0 z-10 flex items-center justify-center bg-background p-6"
                    data-slot="artifact-sandbox-error"
                    role="alert"
                  >
                    <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-xl border bg-card p-5 text-center shadow-xs">
                      <span className="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                        <TriangleAlert className="size-5" />
                      </span>
                      <div className="space-y-1">
                        <p className="text-sm font-medium text-foreground">
                          App preview unavailable
                        </p>
                        <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
                          {sandboxError}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        <Button
                          onClick={handleRetry}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <RefreshCwIcon />
                          Retry
                        </Button>
                        <Button
                          onClick={() => setTab('code')}
                          size="sm"
                          type="button"
                          variant="ghost"
                        >
                          <Code2 />
                          View code
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : !isFrameReady ? (
                  <div
                    aria-busy="true"
                    aria-label={
                      compiling
                        ? 'Verifying sandbox preview'
                        : 'Loading app preview'
                    }
                    className="absolute inset-0 z-10 flex flex-col bg-background p-5"
                    data-slot="artifact-sandbox-loading"
                  >
                    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
                      <div className="flex items-center justify-between gap-3">
                        <div className="space-y-2">
                          <div className="h-4 w-36 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
                          <div className="h-3 w-52 animate-pulse rounded-md bg-muted/70 motion-reduce:animate-none" />
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {compiling
                            ? 'Verifying sandbox…'
                            : 'Starting preview…'}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div className="h-20 animate-pulse rounded-xl bg-muted/70 motion-reduce:animate-none" />
                        <div className="h-20 animate-pulse rounded-xl bg-muted/70 motion-reduce:animate-none" />
                        <div className="h-20 animate-pulse rounded-xl bg-muted/70 motion-reduce:animate-none" />
                      </div>
                      <div className="h-2.5 w-full animate-pulse rounded-full bg-muted/80 motion-reduce:animate-none" />
                      <div className="grid grid-cols-3 gap-2">
                        <div className="h-14 animate-pulse rounded-lg bg-muted/60 motion-reduce:animate-none" />
                        <div className="h-14 animate-pulse rounded-lg bg-muted/60 motion-reduce:animate-none" />
                        <div className="h-14 animate-pulse rounded-lg bg-muted/60 motion-reduce:animate-none" />
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        )}
        {floating && tab === 'preview' && !refusal ? (
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            <Button
              onClick={() => setDisplayMode('inline')}
              size="sm"
              variant="outline"
            >
              <ZoomOutIcon />
              Dock widget here
            </Button>
          </div>
        ) : null}
        {tab === 'code' ? (
          onHtmlChange ? (
            <ArtifactSandboxEditableSource
              html={html}
              onHtmlChange={onHtmlChange}
              onReset={
                onResetHtml &&
                previousHtml !== undefined &&
                html !== previousHtml
                  ? onResetHtml
                  : undefined
              }
            />
          ) : (
            <ArtifactSandboxReadonlySource html={html} />
          )
        ) : null}
        {tab === 'diff' ? (
          previousHtml === undefined ? (
            <p className="p-6 text-sm text-muted-foreground">
              No earlier revision to compare yet.
            </p>
          ) : (
            <DocumentDiff
              after={toCodeDocument(html)}
              afterLabel="Current"
              before={toCodeDocument(previousHtml)}
              beforeLabel="Previous"
              className="h-full bg-background p-3 [&_[data-diff-code-row-kind=unchanged]_[data-slot=diff-code-gutter]]:bg-background! [&_[data-diff-code-split]_pre]:bg-background! [&_[data-diff-code-unified]_pre]:bg-background! [&_[data-slot=document-diff-body]]:rounded-md [&_[data-slot=document-diff-body]]:border [&_[data-slot=document-diff-body]]:bg-background"
              defaultView="unified"
              identity="authoritative"
              onBackToEdit={() => setTab('code')}
              plugins={DIFF_PLUGINS}
              unifiedContentClassName="border-0 p-0"
            />
          )
        ) : null}
      </div>
    </ArtifactModalityShell>
  );
}

function ArtifactSandboxReadonlySource({ html }: { html: string }) {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<number | null>(null);
  const lines = html === '' ? 0 : html.split('\n').length;

  React.useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  const handleCopy = () => {
    void navigator.clipboard?.writeText(html).then(() => {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col gap-2 bg-background p-3"
      data-slot="artifact-sandbox-readonly-source"
    >
      <div className="flex min-h-8 shrink-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
          {lines.toLocaleString()} {lines === 1 ? 'line' : 'lines'} · HTML
        </span>
        <Button
          className="h-7 gap-1.5 px-2 text-xs"
          onClick={handleCopy}
          size="xs"
          type="button"
          variant="outline"
        >
          {copied ? (
            <CheckIcon className="size-3.5" />
          ) : (
            <CopyIcon className="size-3.5" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <ArtifactSandboxSource
        className="min-h-0 flex-1 rounded-md border bg-background"
        html={html}
      />
    </div>
  );
}

function ArtifactSandboxEditableSource({
  html,
  onHtmlChange,
  onReset,
}: {
  html: string;
  onHtmlChange: (nextHtml: string) => void;
  onReset?: () => void;
}) {
  const lines = html === '' ? 0 : html.split('\n').length;

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="artifact-sandbox-editable-source"
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b px-3 text-xs text-muted-foreground">
        <span className="min-w-0 truncate tabular-nums">
          {lines.toLocaleString()} {lines === 1 ? 'line' : 'lines'} ·{' '}
          {html.length.toLocaleString()} chars
        </span>
        {onReset ? (
          <Button
            className="extend-touch-target h-6 px-2 text-xs"
            onClick={onReset}
            size="sm"
            type="button"
            variant="ghost"
          >
            Reset
          </Button>
        ) : null}
      </div>
      <textarea
        aria-label="Artifact HTML source"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        className="min-h-0 w-full flex-1 resize-none bg-background p-3 font-mono [font-feature-settings:'liga'_0,'calt'_0] text-xs leading-5 text-foreground outline-none [font-variant-ligatures:none] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:text-base"
        onChange={(event) => onHtmlChange(event.target.value)}
        spellCheck={false}
        value={html}
        wrap="off"
      />
    </div>
  );
}

function SandboxStatusBadge({
  blockedCount,
  connectSrc,
  errorMessage,
  events,
  lifecycle,
  proxyMode,
  resourceUri,
  status,
  syncStatusSlot,
}: {
  blockedCount: number;
  connectSrc: string;
  errorMessage: string | null;
  events: readonly ArtifactSandboxRpcEvent[];
  lifecycle: Lifecycle;
  proxyMode: boolean;
  resourceUri?: string;
  status?: ArtifactSandboxStatus;
  syncStatusSlot?: React.ReactNode;
}) {
  const blocked = blockedCount > 0;
  const isError = lifecycle === 'error';
  const isReady = lifecycle === 'initialized';
  const isVerified = Boolean(status?.verified && isReady);
  const isPending =
    lifecycle === 'compiling' ||
    ((Boolean(status?.verified) || proxyMode) && !isReady && !isError);
  const badgeLabel = isError
    ? 'Error'
    : isPending
      ? lifecycle === 'compiling'
        ? 'Loading'
        : 'Connecting'
      : isVerified
        ? (status?.badgeLabel ?? 'Verified')
        : status?.badgeLabel === 'Verified'
          ? 'Sandboxed'
          : (status?.badgeLabel ?? (status ? 'Sandboxed' : 'CSP'));
  const note = isError
    ? (errorMessage ?? 'Sandbox failed to start.')
    : isPending
      ? lifecycle === 'compiling'
        ? 'Verifying sandbox policy…'
        : 'Waiting for app ready handshake…'
      : (status?.note ?? 'CSP Shield');
  const tone: ArtifactStatusTone = isError
    ? 'danger'
    : blocked
      ? 'warning'
      : isReady
        ? 'success'
        : 'neutral';
  const shieldState = isError
    ? 'error'
    : blocked
      ? 'blocked'
      : isPending
        ? 'loading'
        : 'clear';
  const cspSummary = blocked
    ? `Blocked egress (${blockedCount})`
    : `CSP · connect-src ${connectSrc}`;
  const renderStatusIcon = (className: string) =>
    isError ? (
      <TriangleAlert className={className} />
    ) : status ? (
      <ShieldCheckIcon className={className} />
    ) : (
      <LockIcon className={className} />
    );

  return (
    <TooltipProvider>
      <Tooltip>
        <Popover>
          <TooltipTrigger asChild>
            <span className="inline-flex shrink-0">
              <PopoverTrigger asChild>
                <button
                  aria-label={`${isError ? 'Error' : blocked ? 'Blocked' : badgeLabel} · ${cspSummary}`}
                  className={getArtifactStatusPillClassName({
                    className: cn(
                      'h-10 rounded-lg px-2 md:h-7.5 md:px-2.5',
                      tone === 'success' && 'text-foreground'
                    ),
                    compactOnMobile: false,
                    interactive: true,
                    tone,
                  })}
                  data-slot="csp-shield"
                  data-state={shieldState}
                  type="button"
                >
                  {isPending ? (
                    <Loader2Icon
                      aria-hidden="true"
                      className="size-3 shrink-0 animate-spin text-foreground/75 motion-reduce:animate-none"
                    />
                  ) : (
                    <>
                      <ArtifactStatusDot compactOnMobile={false} tone={tone} />
                      {renderStatusIcon('size-3 shrink-0')}
                    </>
                  )}
                  <span>
                    {isError ? 'Error' : blocked ? 'Blocked' : badgeLabel}
                  </span>
                  {blocked && !isError ? (
                    <span className="rounded-full bg-rose-600 px-1.5 text-[10px] leading-4 text-white tabular-nums">
                      {blockedCount}
                    </span>
                  ) : null}
                </button>
              </PopoverTrigger>
            </span>
          </TooltipTrigger>
          <TooltipContent
            align="end"
            className="max-w-xs text-xs"
            side="bottom"
          >
            <div className="space-y-0.5 text-left">
              <p>
                {note}
                {isVerified ? ' · Verified' : ''}
              </p>
              <p>
                {cspSummary}
                {status?.saveLabel ? ` · ${status.saveLabel}` : ''}
              </p>
              {resourceUri ? (
                <p className="truncate font-mono">{resourceUri}</p>
              ) : null}
            </div>
          </TooltipContent>
          <PopoverContent align="end" className="w-80 p-0">
            <div
              className="space-y-1.5 border-b px-3 py-2.5 text-xs"
              data-slot="sandbox-status"
            >
              <div className="flex items-start gap-2">
                {renderStatusIcon(
                  cn(
                    'mt-px size-3.5 shrink-0',
                    isError
                      ? 'text-destructive'
                      : isVerified
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-muted-foreground'
                  )
                )}
                <p className="min-w-0 flex-1 font-medium text-foreground">
                  {note}
                </p>
                {isVerified ? (
                  <span className="shrink-0 rounded border bg-background px-1.5 font-mono text-xs">
                    Verified
                  </span>
                ) : null}
                {status?.action ? (
                  <span className="shrink-0">{status.action}</span>
                ) : null}
              </div>
              {resourceUri ? (
                <p className="flex min-w-0 font-mono whitespace-nowrap text-muted-foreground">
                  <MiddleTruncate className="whitespace-nowrap">
                    {resourceUri}
                  </MiddleTruncate>
                </p>
              ) : null}
              <p className="text-muted-foreground">
                CSP · connect-src {connectSrc}
              </p>
              {status?.saveLabel || syncStatusSlot ? (
                <div className="flex items-center gap-2 text-muted-foreground">
                  {status?.saveLabel ? (
                    <span data-slot="sandbox-save-state">
                      {status.saveLabel}
                    </span>
                  ) : null}
                  {syncStatusSlot}
                </div>
              ) : null}
            </div>
            <div className="flex items-center justify-between border-b px-3 py-2">
              <p className="text-sm font-medium">Sandbox activity</p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {blockedCount} blocked
              </p>
            </div>
            {events.length === 0 ? (
              <p className="px-3 py-4 text-xs text-muted-foreground">
                Waiting for the widget to connect.
              </p>
            ) : (
              <ol
                className="max-h-72 overflow-y-auto py-1"
                data-slot="csp-shield-log"
              >
                {events.map((event) => (
                  <li
                    key={event.id}
                    className="flex items-start gap-2 px-3 py-1.5 text-xs"
                    data-state={event.tone}
                  >
                    <span
                      className={cn(
                        'mt-1 size-1.5 shrink-0 rounded-full',
                        event.tone === 'blocked' && 'bg-rose-500',
                        event.tone === 'ok' && 'bg-emerald-500',
                        event.tone === 'info' && 'bg-muted-foreground/50'
                      )}
                    />
                    <span className="min-w-0">
                      <span className="font-mono text-xs text-foreground">
                        {event.direction === 'out' ? '→ ' : ''}
                        {event.method}
                      </span>
                      <span className="block truncate text-muted-foreground">
                        {event.detail}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </PopoverContent>
        </Popover>
      </Tooltip>
    </TooltipProvider>
  );
}
