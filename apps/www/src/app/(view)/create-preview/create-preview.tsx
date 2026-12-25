'use client';

import './create-preview.css';
import * as React from 'react';

import {
  createPreviewPages,
  preloadCreatePreviewPage,
} from '@/__registry__/create-preview';
import {
  getPlateCreatePreset,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import {
  DEFAULT_PLATE_CREATE_THEME,
  ensureExternalFontStylesheets,
  getPlateCreateThemeKey,
  isDefaultPlateCreateThemeConfig,
} from '@/lib/plate-create-theme-shared';

import { CreatePreviewConfigContext } from './create-preview-context';
import {
  applyMenuTargetStyle,
  ensureStyleLoaded,
  getExternalFontDependencies,
  getThemeCss,
  loadPreviewTheme,
  PreviewContentFallback,
  type PreviewTheme,
  readSearchConfig,
  themeCache,
} from './create-preview-theme';
import { IconLibraryContext } from './icon-placeholder';
import {
  AnnounceShown,
  useCreatePreviewBridge,
} from './use-create-preview-bridge';

const emptySubscribe = () => () => {};
const getWindowSearch = () => window.location.search;
const getServerSearch = () => null;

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

  const isDefaultTheme = isDefaultPlateCreateThemeConfig(config);
  const cachedTheme = isDefaultTheme
    ? DEFAULT_PLATE_CREATE_THEME
    : themeCache.get(themeKey);
  const activeTheme: PreviewTheme | null = React.useMemo(
    () => (cachedTheme ? { ...cachedTheme, preset, themeKey } : theme),
    [cachedTheme, preset, theme, themeKey]
  );
  const themeFailed = !cachedTheme && failedThemeKey === themeKey;

  useCreatePreviewBridge({ activeTheme, base, editor, onConfig: setConfig });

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
