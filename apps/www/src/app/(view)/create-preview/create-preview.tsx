'use client';

import './create-preview.css';
import * as React from 'react';

import {
  createPreviewPages,
  preloadCreatePreviewPage,
} from '@/__registry__/create-preview';
import { isEditableEventTarget } from '@/lib/is-editable-target';
import {
  getPlateCreatePreset,
  getPlateCreatePreviewPath,
  type PlateCreateConfig,
  readPlateCreateConfig,
} from '@/lib/plate-create';
import {
  DEFAULT_PLATE_CREATE_THEME,
  ensureExternalFontStylesheets,
  getPlateCreateThemeKey,
  isDefaultPlateCreateThemeConfig,
  LOCAL_FONT_DEPENDENCIES,
  type PlateCreateTheme,
  type PlateCreateThemeFont,
} from '@/lib/plate-create-theme-shared';
import type { PlateRegistryStyleName } from '@/lib/plate-registry-styles';

import { CreatePreviewConfigContext } from './create-preview-context';
import { IconLibraryContext } from './icon-placeholder';

type PreviewTheme = PlateCreateTheme & { preset: string; themeKey: string };

const STYLE_LOADERS: Partial<
  Record<PlateRegistryStyleName, () => Promise<unknown>>
> = {
  luma: () => import('./styles/luma.css'),
  lyra: () => import('./styles/lyra.css'),
  maia: () => import('./styles/maia.css'),
  mira: () => import('./styles/mira.css'),
  rhea: () => import('./styles/rhea.css'),
  sera: () => import('./styles/sera.css'),
  vega: () => import('./styles/vega.css'),
};

const loadedStyles = new Set<PlateRegistryStyleName>(['nova']);
const themeCache = new Map<string, PlateCreateTheme>();
const themeRequests = new Map<string, Promise<PlateCreateTheme>>();

function loadPreviewTheme(
  base: PlateCreateConfig['base'],
  preset: string,
  themeKey: string
) {
  const inFlight = themeRequests.get(themeKey);

  if (inFlight) return inFlight;

  const request = fetch(
    `/api/create/theme?${new URLSearchParams({ base, preset })}`
  )
    .then(async (response) => {
      if (!response.ok) throw new Error(`theme ${response.status}`);

      const loaded = (await response.json()) as PlateCreateTheme;
      themeCache.set(themeKey, loaded);

      return loaded;
    })
    .finally(() => {
      themeRequests.delete(themeKey);
    });

  themeRequests.set(themeKey, request);

  return request;
}

function ensureStyleLoaded(style: PlateRegistryStyleName) {
  if (loadedStyles.has(style)) return;
  loadedStyles.add(style);
  void STYLE_LOADERS[style]?.();
}

const isLocalDefaultFont = (font: PlateCreateThemeFont) =>
  (font.dependency === '@fontsource-variable/inter' &&
    font.variable === '--font-sans') ||
  (font.dependency === '@fontsource-variable/geist-mono' &&
    font.variable === '--font-mono');

const getExternalFontDependencies = ({
  fonts,
  monoFont,
}: PlateCreateTheme): string[] => {
  const deps = new Set<string>();

  for (const font of [...fonts, ...(monoFont ? [monoFont] : [])]) {
    if (
      !LOCAL_FONT_DEPENDENCIES.has(font.dependency) ||
      !isLocalDefaultFont(font)
    ) {
      deps.add(font.dependency);
    }
  }

  return [...deps];
};

const toDeclarations = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(
      ([name, value]) =>
        `${name.startsWith('--') ? name : `--${name}`}: ${value};`
    )
    .join(' ');

const getThemeCss = ({ cssVars, fonts, monoFont }: PlateCreateTheme) =>
  [
    `:root { ${toDeclarations({
      ...cssVars.light,
      ...cssVars.theme,
      ...(monoFont && !isLocalDefaultFont(monoFont)
        ? { [monoFont.variable]: monoFont.family }
        : null),
      ...Object.fromEntries(
        fonts.flatMap((font) => {
          if (isLocalDefaultFont(font)) return [];
          // shadcn's install puts a mono or serif body font's utility class on
          // <html>, so the preview's font-sans text takes that font too.
          return font.variable === '--font-heading'
            ? [[font.variable, font.family]]
            : [
                [font.variable, font.family],
                ['--font-sans', font.family],
              ];
        })
      ),
    })} }`,
    `.dark { ${toDeclarations(cssVars.dark)} }`,
  ].join('\n');

function applyMenuTargetStyle(
  element: Element,
  inverted: boolean,
  translucent: boolean
) {
  element.classList.toggle('dark', inverted);

  if (translucent && element.hasAttribute('data-menu-translucent')) {
    element.classList.add('cn-menu-translucent');
    element.removeAttribute('data-menu-translucent');
  } else if (
    !translucent &&
    element.classList.contains('cn-menu-translucent')
  ) {
    element.classList.remove('cn-menu-translucent');
    element.setAttribute('data-menu-translucent', '');
  }
}

function PreviewContentFallback() {
  return (
    <div
      aria-busy="true"
      className="flex min-h-screen flex-col bg-background p-4 sm:p-6"
    >
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4">
        <div className="h-10 rounded-lg border bg-muted/40" />
        <div className="flex-1 rounded-xl border bg-card/80 p-6">
          <div className="h-7 w-2/5 rounded-md bg-muted/60" />
          <div className="mt-4 space-y-2.5">
            <div className="h-4 w-full rounded bg-muted/40" />
            <div className="h-4 w-5/6 rounded bg-muted/40" />
            <div className="h-4 w-3/4 rounded bg-muted/40" />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Tells `/create` the picked editor is on screen, so it can lift its skeleton.
 * It answers each config too, because `/create` may hydrate after this frame.
 */
function AnnounceShown() {
  React.useEffect(() => {
    if (window.parent === window) return undefined;

    const announce = () =>
      window.parent.postMessage(
        { type: 'plate-create-shown' },
        window.location.origin
      );
    const onMessage = (event: MessageEvent) => {
      if (
        event.source === window.parent &&
        event.data?.type === 'plate-create-config'
      ) {
        announce();
      }
    };

    window.addEventListener('message', onMessage);
    announce();

    return () => window.removeEventListener('message', onMessage);
  }, []);

  return null;
}

const emptySubscribe = () => () => {};
const getWindowSearch = () => window.location.search;
const getServerSearch = () => null;

function readSearchConfig(search: string) {
  return readPlateCreateConfig(Object.fromEntries(new URLSearchParams(search)));
}

if (typeof window !== 'undefined') {
  const boot = readSearchConfig(window.location.search);
  ensureStyleLoaded(boot.style);
  void preloadCreatePreviewPage(boot.base, boot.editor);
}

export function CreatePreview({
  initialConfig,
  initialTheme = null,
}: {
  initialConfig?: PlateCreateConfig;
  initialTheme?: PreviewTheme | null;
}) {
  const windowSearch = React.useSyncExternalStore(
    emptySubscribe,
    getWindowSearch,
    getServerSearch
  );
  const resolvedConfig = React.useMemo(
    () =>
      initialConfig ??
      (windowSearch === null ? null : readSearchConfig(windowSearch)),
    [initialConfig, windowSearch]
  );

  if (!resolvedConfig) {
    return (
      <>
        <style>{getThemeCss(DEFAULT_PLATE_CREATE_THEME)}</style>
        <PreviewContentFallback />
      </>
    );
  }

  return (
    <CreatePreviewBody
      initialConfig={resolvedConfig}
      initialTheme={initialTheme}
    />
  );
}

function CreatePreviewBody({
  initialConfig,
  initialTheme,
}: {
  initialConfig: PlateCreateConfig;
  initialTheme: PreviewTheme | null;
}) {
  const [config, setConfig] = React.useState(initialConfig);
  const [theme, setTheme] = React.useState<PreviewTheme | null>(() => {
    if (initialTheme) {
      themeCache.set(initialTheme.themeKey, initialTheme);
      return initialTheme;
    }

    if (isDefaultPlateCreateThemeConfig(initialConfig)) {
      const themeKey = getPlateCreateThemeKey(initialConfig);
      themeCache.set(themeKey, DEFAULT_PLATE_CREATE_THEME);
      return {
        ...DEFAULT_PLATE_CREATE_THEME,
        preset: getPlateCreatePreset(initialConfig),
        themeKey,
      };
    }

    return null;
  });
  const [failedThemeKey, setFailedThemeKey] = React.useState<string | null>(
    null
  );
  const { base, editor } = initialConfig;
  const { menuColor, rtl, style } = config;
  const preset = getPlateCreatePreset(config);
  const themeKey = getPlateCreateThemeKey(config);
  const Page = createPreviewPages[`${base}/${editor}`];

  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin ||
        event.data?.type !== 'plate-create-config'
      ) {
        return;
      }

      const next = readPlateCreateConfig(event.data);
      const path = getPlateCreatePreviewPath(next);

      if (next.base !== base || next.editor !== editor) {
        window.location.replace(path);

        return;
      }

      ensureStyleLoaded(next.style);
      window.history.replaceState(null, '', path);
      setConfig(next);
    };

    window.addEventListener('message', onMessage);

    if (window.parent !== window) {
      window.parent.postMessage(
        { type: 'plate-create-ready' },
        window.location.origin
      );
    }

    return () => window.removeEventListener('message', onMessage);
  }, [base, editor]);

  const isDefaultTheme = isDefaultPlateCreateThemeConfig(config);
  const cachedTheme = isDefaultTheme
    ? DEFAULT_PLATE_CREATE_THEME
    : themeCache.get(themeKey);
  const activeTheme: PreviewTheme | null = React.useMemo(
    () => (cachedTheme ? { ...cachedTheme, preset, themeKey } : theme),
    [cachedTheme, preset, theme, themeKey]
  );
  const themeFailed = !cachedTheme && failedThemeKey === themeKey;

  React.useEffect(() => {
    if (window.parent === window || !activeTheme) return;

    window.parent.postMessage(
      {
        preset: activeTheme.preset,
        theme: activeTheme,
        type: 'plate-create-theme',
      },
      window.location.origin
    );
  }, [activeTheme]);

  React.useEffect(() => {
    if (window.parent === window) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableEventTarget(event) || typeof event.key !== 'string') return;

      const key = event.key.toLowerCase();
      let action:
        | 'open-preset'
        | 'randomize'
        | 'redo'
        | 'reset'
        | 'toggle-theme'
        | 'undo'
        | null = null;

      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        if ((key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey)) {
          action = 'redo';
        } else if (key === 'z' && !event.shiftKey) {
          action = 'undo';
        }
      } else if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        if (key === 'o' && !event.shiftKey) action = 'open-preset';
        else if (key === 'r' && !event.shiftKey) action = 'randomize';
        else if (key === 'r' && event.shiftKey) action = 'reset';
        else if (key === 'd' && !event.shiftKey) action = 'toggle-theme';
      }

      if (!action) return;

      event.preventDefault();
      window.parent.postMessage(
        { action, type: 'plate-create-shortcut' },
        window.location.origin
      );
    };

    document.addEventListener('keydown', onKeyDown);

    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  React.useEffect(() => {
    if (cachedTheme || theme?.themeKey === themeKey || themeFailed) {
      return undefined;
    }

    let active = true;

    void loadPreviewTheme(base, preset, themeKey)
      .then((loaded) => {
        if (!active) return;

        setFailedThemeKey(null);
        setTheme({ ...loaded, preset, themeKey });
      })
      .catch(() => {
        if (active) setFailedThemeKey(themeKey);
      });

    return () => {
      active = false;
    };
  }, [base, cachedTheme, preset, theme?.themeKey, themeFailed, themeKey]);

  React.useEffect(() => {
    const previousDir = document.documentElement.getAttribute('dir');
    document.documentElement.dir = rtl ? 'rtl' : 'ltr';

    return () => {
      if (previousDir === null) {
        document.documentElement.removeAttribute('dir');
      } else {
        document.documentElement.dir = previousDir;
      }
    };
  }, [rtl]);

  React.useEffect(() => {
    ensureStyleLoaded(style);
    const { classList } = document.body;
    const previous = [...classList].filter((name) => name.startsWith('style-'));

    classList.remove(...previous);
    classList.add(`style-${style}`);

    return () => {
      classList.remove(`style-${style}`);
      classList.add(...previous);
    };
  }, [style]);

  // shadcn's install rewrites each menu's cn-menu classes for the picked menu
  // color, so the preview rewrites every menu the same way as it mounts.
  React.useLayoutEffect(() => {
    const inverted = menuColor.startsWith('inverted');
    const translucent = menuColor.endsWith('-translucent');

    for (const menu of document.querySelectorAll('.cn-menu-target')) {
      applyMenuTargetStyle(menu, inverted, translucent);
    }

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches('.cn-menu-target')) {
            applyMenuTargetStyle(node, inverted, translucent);
          }
          for (const nested of node.querySelectorAll('.cn-menu-target')) {
            applyMenuTargetStyle(nested, inverted, translucent);
          }
        }
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });

    return () => observer.disconnect();
  }, [menuColor]);

  const externalFonts = React.useMemo(
    () =>
      activeTheme && !themeFailed
        ? getExternalFontDependencies(activeTheme)
        : [],
    [activeTheme, themeFailed]
  );

  React.useEffect(() => {
    ensureExternalFontStylesheets(externalFonts);
  }, [externalFonts]);

  return (
    <>
      {activeTheme && !themeFailed && <style>{getThemeCss(activeTheme)}</style>}
      <div
        className={`style-${style} relative ${editor === 'editor-ai' ? 'bg-background' : 'bg-muted/40 dark:bg-background'}`}
        data-preview-base={base}
        data-preview-editor={editor}
        data-preview-rtl={rtl ? 'true' : 'false'}
        data-preview-style={style}
        dir={rtl ? 'rtl' : 'ltr'}
      >
        {themeFailed && (
          <p
            className="border-b bg-muted px-4 py-2 text-sm text-muted-foreground"
            data-slot="theme-error"
            role="status"
          >
            The preview could not load this preset's theme from shadcn, so it
            shows the default theme.
          </p>
        )}
        <CreatePreviewConfigContext value={config}>
          <IconLibraryContext value={config.iconLibrary}>
            <React.Suspense fallback={<PreviewContentFallback />}>
              <Page />
              <AnnounceShown />
            </React.Suspense>
          </IconLibraryContext>
        </CreatePreviewConfigContext>
      </div>
    </>
  );
}
