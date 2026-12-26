import type { Metadata, Viewport } from 'next';
import Script from 'next/script';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import React from 'react';

import { BrowserRouteResetBoundary } from '@/components/browser-route-reset';
import { Providers } from '@/components/context/providers';
import { DriveBeacon } from '@/components/drive-beacon';
import { DriveStamp } from '@/components/drive-stamp';
import { TailwindIndicator } from '@/components/tailwind-indicator';
import { Toaster } from '@/components/ui/sonner';
import { META_THEME_COLORS, siteConfig } from '@/config/site';
import { DOCS_NAV_SCROLL_RESTORE_SCRIPT } from '@/lib/docs-nav-scroll';
import { driveDirectory } from '@/lib/drive-directory';
import { fontMono, fontSans } from '@/lib/fonts';
import { cn } from '@/lib/utils';

import '@/app/globals.css';

const isEditorShellMode = process.env.PLATE_WWW_PLITE === '1';
const isBrowserHandleEnabled =
  process.env.NEXT_PUBLIC_PLATE_BROWSER_HANDLE === '1';

export const metadata: Metadata = {
  authors: [
    {
      name: siteConfig.author,
      url: siteConfig.links.github,
    },
  ],
  creator: siteConfig.author,
  description: siteConfig.description,
  icons: {
    apple: '/apple-touch-icon.png',
    icon: '/favicon.ico',
    shortcut: '/favicon-48x48.png',
  },
  keywords: [
    'Plate',
    'editor',
    'wysiwyg',
    'Tailwind CSS',
    'Radix UI',
    'shadcn/ui',
    'React',
    'Next.js',
  ],
  manifest: '/site.webmanifest',
  metadataBase: new URL(siteConfig.url),
  alternates: {
    types: {
      'application/rss+xml': `${siteConfig.url}/rss.xml`,
    },
  },
  openGraph: {
    description: siteConfig.description,
    images: [
      {
        alt: siteConfig.name,
        height: 630,
        url: siteConfig.ogImage,
        width: 1200,
      },
    ],
    locale: 'en_US',
    siteName: siteConfig.name,
    title: siteConfig.name,
    type: 'website',
    url: siteConfig.url,
  },
  title: {
    default: siteConfig.name,
    template: `%s - ${siteConfig.name}`,
  },
  twitter: {
    card: 'summary_large_image',
    creator: '@zbeyens',
    description: siteConfig.description,
    images: [siteConfig.ogImage],
    title: siteConfig.name,
  },
};

export const viewport: Viewport = {
  interactiveWidget: 'resizes-content',
  themeColor: [
    { color: META_THEME_COLORS.light, media: '(prefers-color-scheme: light)' },
    { color: META_THEME_COLORS.dark, media: '(prefers-color-scheme: dark)' },
  ],
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      className={cn(fontSans.variable, fontMono.variable)}
      lang="en"
      suppressHydrationWarning
    >
      <head>
        <Script
          id="theme-color-script"
          strategy="beforeInteractive"
          // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] This repository-owned bootstrap is a fixed script assembled only from static theme constants.
          dangerouslySetInnerHTML={{
            __html: `
              try {
                if (localStorage.theme === 'dark' || ((!('theme' in localStorage) || localStorage.theme === 'system') && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
                  document.querySelectorAll('meta[name="theme-color"]').forEach(function (el) { el.setAttribute('content', '${META_THEME_COLORS.dark}') })
                } else if (localStorage.theme === 'light') {
                  document.querySelectorAll('meta[name="theme-color"]').forEach(function (el) { el.setAttribute('content', '${META_THEME_COLORS.light}') })
                }
              } catch (_) {}
            `,
          }}
        />
        <script
          // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] This repository-owned bootstrap is a fixed script built from a module function and a constant key, and it must run while the HTML parses.
          dangerouslySetInnerHTML={{ __html: DOCS_NAV_SCROLL_RESTORE_SCRIPT }}
        />
      </head>
      <body
        className={cn(
          'group/body style-nova min-h-svh bg-background font-sans antialiased',
          '[--footer-height:calc(var(--spacing)*14)] [--header-height:calc(var(--spacing)*14)] lg:[--header-height:calc(var(--spacing)*16)] xl:[--footer-height:calc(var(--spacing)*24)]'
        )}
        suppressHydrationWarning
      >
        {isBrowserHandleEnabled ? (
          <BrowserRouteResetBoundary>
            <NuqsAdapter>
              <Providers>
                <div className="relative flex min-h-svh flex-col bg-background">
                  {children}
                </div>
              </Providers>
            </NuqsAdapter>
          </BrowserRouteResetBoundary>
        ) : (
          <NuqsAdapter>
            <Providers>
              <div className="relative flex min-h-svh flex-col bg-background">
                {children}
              </div>
            </Providers>
          </NuqsAdapter>
        )}

        {!isEditorShellMode && <TailwindIndicator />}

        <React.Suspense fallback={null}>
          <Toaster />
        </React.Suspense>
        {driveDirectory() && (
          <>
            <DriveBeacon />
            <React.Suspense fallback={null}>
              <DriveStamp />
            </React.Suspense>
          </>
        )}
      </body>
    </html>
  );
}
