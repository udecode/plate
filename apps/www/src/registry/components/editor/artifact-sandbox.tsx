'use client';

import { cn } from 'cn';
import {
  Ban,
  Code2,
  Columns2,
  EyeIcon,
  FrameIcon,
  GitBranchIcon,
  Lightbulb,
  LockIcon,
  MoreHorizontalIcon,
  PaletteIcon,
  Scan,
  ShieldCheckIcon,
  SquareSplitHorizontal,
  TriangleAlert,
  ZoomOutIcon,
} from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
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
} from 'platejs/mcp-apps';
import { CodeBlockPlugin } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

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

import { ArtifactSandboxSource } from './artifact-sandbox-static';
import { BasicNodesKit } from './basic-nodes';
import { CodeBlockElement, CodeBlockKit } from './code-block';
import type { CodeBlockElementProps } from './code-block-container';
import { DocumentDiff } from './diff';
import { MiddleTruncate } from './middle-truncate';

export {
  type ArtifactSandboxTabContract,
  createArtifactSandboxTab,
} from 'platejs/mcp-apps';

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
  /**
   * `undefined` renders the pane's own header row; an element receives the
   * header actions through a portal; `null` renders them nowhere yet.
   */
  headerTarget?: HTMLElement | null;
  /**
   * `undefined` renders a narrow overflow popover in the header; an element
   * receives the folded controls through a portal; `null` defers to the host's
   * closed overflow menu.
   */
  moreMenuTarget?: HTMLElement | null;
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
  note?: string;
  saveLabel?: string;
  verified?: boolean;
}>;

type Lifecycle = 'idle' | 'initialized' | 'initializing';

const DISPLAY_MODES: readonly McpUiDisplayMode[] = [
  'inline',
  'fullscreen',
  'pip',
];
const PROXY_SANDBOX = 'allow-scripts allow-same-origin';
const HOST_INFO = { name: 'artifact-sandbox-pane', version: '1.0.0' };
const MAX_EVENTS = 24;
const SANDBOX_INLINE_CONTROLS_MIN_WIDTH = 760;
const SANDBOX_PIP_INLINE_MIN_WIDTH = 860;
const OVERFLOW_MENU_ITEM =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors outline-none hover:bg-muted focus-visible:bg-muted';
const OVERFLOW_MENU_ICON = 'size-4 shrink-0 text-muted-foreground';
function DiffCodeBlockElement(props: CodeBlockElementProps) {
  return <CodeBlockElement {...props} defaultLineWrap />;
}

const DIFF_PLUGINS = [
  ...BasicNodesKit,
  ...CodeBlockKit,
  CodeBlockPlugin.configure({ component: DiffCodeBlockElement }),
  AuthoredPlugin,
];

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
  headerTarget,
  hostCssVariables,
  html,
  moreMenuTarget,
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
  const [lifecycle, setLifecycle] = React.useState<Lifecycle>('idle');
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
        setLifecycle('initializing');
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
        setLifecycle('initialized');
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

  const resetLifecycle = React.useEffectEvent(() => {
    lifecycleRef.current = 'idle';
    resourceSentRef.current = false;
    setLifecycle('idle');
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
    resetLifecycle();
    sendProxyResource();
  });

  // Only the srcdoc shell embeds `html`; the proxy iframe must not remount
  // the listener on every edit.
  const shellHtml = sandboxProxyUrl ? null : html;
  const shellCsp = sandboxProxyUrl ? null : compiled.metaValue;

  React.useEffect(() => {
    const frame = iframeRef.current;

    proxyReadyRef.current = false;
    if (!frame || !hostOrigin || refusal) return undefined;
    resetLifecycle();

    let listener: (event: MessageEvent) => void;

    if (sandboxProxyUrl) {
      if (!proxyOrigin) return undefined;
      sendRef.current = (payload) =>
        frame.contentWindow?.postMessage(payload, proxyOrigin);
      listener = (event) => {
        if (event.origin !== proxyOrigin) return;
        if (event.source !== frame.contentWindow) return;
        handleRpc(event.data);
      };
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
        if ('event' in data && data.event === 'unexpected-navigation') {
          onUnexpectedNavigation();
        } else if ('payload' in data) {
          handleRpc(data.payload);
        }
      };
      frame.srcdoc = buildShell(channelId, hostOrigin);
    }

    window.addEventListener('message', listener);

    return () => {
      window.removeEventListener('message', listener);
      sendRef.current = null;
    };
  }, [
    hostOrigin,
    shellCsp,
    shellHtml,
    proxyOrigin,
    refusal,
    reloadKey,
    sandboxProxyUrl,
  ]);

  React.useEffect(() => {
    if (sandboxProxyUrl) resendProxyResource();
  }, [html, sandboxProxyUrl]);

  const overflowVisible = Boolean(moreMenuTarget) || overflowOpen;

  React.useEffect(() => {
    if (!overflowVisible) return undefined;
    const node = sectionRef.current;
    if (!node) return undefined;

    const measure = () => {
      setPaneWidth(Math.round(node.getBoundingClientRect().width));
    };

    measure();
    window.addEventListener('resize', measure);

    return () => window.removeEventListener('resize', measure);
  }, [overflowVisible]);

  React.useEffect(() => {
    syncHostContext();
  }, [currentContextKey]);

  const floating = displayMode !== 'inline';
  const connectSrc = compiled.directives['connect-src']?.join(' ') ?? "'none'";
  const inlineSyncStatus =
    !sandboxStatus && headerTarget === undefined ? syncStatusSlot : null;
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
        <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
          Sandbox
        </p>
        {showPrimaryOverflow ? (
          <>
            <button
              aria-pressed={viewport === 'mobile'}
              className={OVERFLOW_MENU_ITEM}
              data-slot="sandbox-overflow-viewport"
              onClick={() => {
                toggleViewport();
                onSelect?.();
              }}
              type="button"
            >
              {viewport === 'mobile' ? (
                <FrameIcon className={OVERFLOW_MENU_ICON} />
              ) : (
                <Columns2 className={OVERFLOW_MENU_ICON} />
              )}
              {viewportLabel}
            </button>
            <button
              aria-pressed={theme === 'dark'}
              className={OVERFLOW_MENU_ITEM}
              data-slot="sandbox-overflow-theme"
              onClick={() => {
                toggleTheme();
                onSelect?.();
              }}
              type="button"
            >
              {theme === 'dark' ? (
                <PaletteIcon className={OVERFLOW_MENU_ICON} />
              ) : (
                <Lightbulb className={OVERFLOW_MENU_ICON} />
              )}
              {themeLabel}
            </button>
            <button
              aria-pressed={displayMode === 'fullscreen'}
              className={OVERFLOW_MENU_ITEM}
              data-slot="sandbox-overflow-fullscreen"
              onClick={() => {
                toggleFullscreen();
                onSelect?.();
              }}
              type="button"
            >
              <Scan className={OVERFLOW_MENU_ICON} />
              {fullscreenLabel}
            </button>
          </>
        ) : null}
        {showPipOverflow ? (
          <button
            aria-pressed={displayMode === 'pip'}
            className={OVERFLOW_MENU_ITEM}
            data-slot="sandbox-overflow-pip"
            onClick={() => {
              togglePip();
              onSelect?.();
            }}
            type="button"
          >
            <SquareSplitHorizontal className={OVERFLOW_MENU_ICON} />
            {pipLabel}
          </button>
        ) : null}
        {withDivider ? <div className="my-1 h-px bg-border" /> : null}
      </>
    );
  };

  const headerActions = (
    <>
      <div
        aria-label="View"
        className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5"
        role="tablist"
      >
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
            className="inline-flex h-6.5 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs"
            data-state={tab === value ? 'active' : 'inactive'}
            onClick={() => setTab(value)}
            role="tab"
            title={label}
            type="button"
          >
            {icon}
            <span className="hidden @[760px]:inline">{label}</span>
          </button>
        ))}
      </div>
      <div className="hidden shrink-0 items-center gap-0.5 @[760px]:flex">
        <Button
          aria-label={viewportLabel}
          className="extend-touch-target size-7"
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
          className="extend-touch-target size-7"
          onClick={toggleTheme}
          size="icon-sm"
          title={themeLabel}
          type="button"
          variant="ghost"
        >
          {theme === 'dark' ? <PaletteIcon /> : <Lightbulb />}
        </Button>
        <Button
          aria-label="Fullscreen"
          aria-pressed={displayMode === 'fullscreen'}
          className="extend-touch-target size-7"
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
          className="extend-touch-target hidden size-7 @[860px]:inline-flex"
          onClick={togglePip}
          size="icon-sm"
          title="Picture in picture"
          type="button"
          variant="ghost"
        >
          <SquareSplitHorizontal />
        </Button>
      </div>
      {inlineSyncStatus ? (
        <div className="flex shrink-0 items-center">{inlineSyncStatus}</div>
      ) : null}
      <SandboxStatusBadge
        blockedCount={blockedCount}
        connectSrc={connectSrc}
        events={events}
        pip={displayMode === 'pip'}
        resourceUri={resourceUri}
        status={sandboxStatus}
        syncStatusSlot={inlineSyncStatus ? null : syncStatusSlot}
        onTogglePip={togglePip}
      />
      {moreMenuTarget === undefined ? (
        <Popover onOpenChange={setOverflowOpen} open={overflowOpen}>
          <PopoverTrigger asChild>
            <Button
              aria-label="Sandbox options"
              className="extend-touch-target size-7 @[860px]:hidden"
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
      ) : null}
    </>
  );

  return (
    <section
      ref={sectionRef}
      aria-label={title}
      className={cn(
        '@container flex min-h-0 min-w-0 flex-col overflow-hidden bg-background',
        className
      )}
      data-slot="artifact-sandbox-pane"
      data-state={lifecycle}
      data-tab={tab}
    >
      {headerTarget === undefined ? (
        <header
          className="flex h-11 shrink-0 items-center justify-between gap-1.5 border-b px-2.5 sm:gap-2 sm:px-3"
          data-slot="artifact-sandbox-header"
        >
          <h3
            className="min-w-[min(140px,100%)] flex-1 truncate text-sm font-medium"
            title={title}
          >
            {title}
          </h3>
          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
            {headerActions}
          </div>
        </header>
      ) : headerTarget ? (
        createPortal(headerActions, headerTarget)
      ) : null}
      {moreMenuTarget
        ? createPortal(renderOverflowMenuItems(true), moreMenuTarget)
        : null}
      <div
        className={cn(
          'relative min-h-0 flex-1 bg-muted/40',
          tab === 'diff' && previousHtml !== undefined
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
              {sandboxProxyUrl ? (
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
            <ArtifactSandboxSource className="bg-background" html={html} />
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
              className="h-full bg-background p-3"
              defaultView="unified"
              identity="authoritative"
              onBackToEdit={() => setTab('code')}
              plugins={DIFF_PLUGINS}
            />
          )
        ) : null}
      </div>
    </section>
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
        className="min-h-0 w-full flex-1 resize-none bg-background p-3 font-mono text-xs leading-5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:text-base"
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
  events,
  onTogglePip,
  pip,
  resourceUri,
  status,
  syncStatusSlot,
}: {
  blockedCount: number;
  connectSrc: string;
  events: readonly ArtifactSandboxRpcEvent[];
  onTogglePip: () => void;
  pip: boolean;
  resourceUri?: string;
  status?: ArtifactSandboxStatus;
  syncStatusSlot?: React.ReactNode;
}) {
  const blocked = blockedCount > 0;
  const badgeLabel =
    status?.badgeLabel ??
    (status?.verified ? 'Verified' : status ? 'Sandboxed' : 'CSP');
  const note = status?.note ?? 'CSP Shield';
  const cspSummary = blocked
    ? `Blocked egress (${blockedCount})`
    : `CSP · connect-src ${connectSrc}`;
  const renderStatusIcon = (className: string) =>
    status ? (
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
                  aria-label={`${blocked ? 'Blocked' : badgeLabel} · ${cspSummary}`}
                  className={cn(
                    'extend-touch-target inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                    blocked
                      ? 'border-amber-500/40 bg-amber-500/10 px-2 text-amber-800 dark:text-amber-200'
                      : 'size-7 justify-center border-border bg-muted/40 px-0 text-foreground hover:bg-muted/70 @[540px]:w-auto @[540px]:px-2.5'
                  )}
                  data-slot="csp-shield"
                  data-state={blocked ? 'blocked' : 'clear'}
                  type="button"
                >
                  {blocked ? (
                    <TriangleAlert className="size-3.5 shrink-0" />
                  ) : (
                    renderStatusIcon(
                      'size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400'
                    )
                  )}
                  <span className="hidden @[540px]:inline">
                    {blocked ? 'Blocked' : badgeLabel}
                  </span>
                  {blocked ? (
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
                {status?.verified ? ' · Verified' : ''}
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
                  'mt-px size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400'
                )}
                <p className="min-w-0 flex-1 text-foreground">{note}</p>
                {status?.verified ? (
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
              <Button
                aria-pressed={pip}
                className="extend-touch-target -ml-2 h-7 px-2 text-xs"
                onClick={onTogglePip}
                size="sm"
                type="button"
                variant="ghost"
              >
                <SquareSplitHorizontal />
                {pip ? 'Dock widget' : 'Float as picture in picture'}
              </Button>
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
