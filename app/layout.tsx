// app/layout.tsx
import type { Metadata } from "next";
import Script from "next/script";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { PostHogProvider } from "./PostHogProvider";
import { ThemeProvider } from "@/shared/ui/components/ThemeProvider";
import { Toaster } from "@/shared/ui/components/Sonner";
import MediaChromeYTTemplate from "@/shared/ui/components/MediaChromeYTTemplate";
import { BackendStatusBanner } from "@/shared/ui/components/BackendStatusBanner";
import { isBackendStatusBannerEnabled } from "@/shared/lib/backendStatusBanner";
import { geistSans, geistMono, geistPixelSquare } from "./fonts";
import "./globals.css";
import "@/features/blog/ui/blog.css";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { APP_DESCRIPTION, APP_NAME } from "@/shared/lib/metadata";

const metadataBase = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000");
  } catch {
    return new URL("http://localhost:3000");
  }
})();

export const metadata: Metadata = {
  metadataBase,
  title: APP_NAME,
  description: APP_DESCRIPTION,
  openGraph: {
    siteName: "ReacherX",
    type: "website",
    images: [
      {
        url: "/home/opengraph-image",
        width: 1200,
        height: 630,
        alt: "ReacherX",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    images: [{ url: "/home/opengraph-image", alt: "ReacherX" }],
  },
  icons: {
    icon: [
      {
        url: "/favicon-light.png?v=2",
        media: "(prefers-color-scheme: light)",
        type: "image/png",
      },
      {
        url: "/favicon-dark.png?v=2",
        media: "(prefers-color-scheme: dark)",
        type: "image/png",
      },
    ],
  },
};

/** Keep STORAGE_KEY in sync with `WORKSPACE_USE_CASE_STORAGE_KEY` in workspaceUseCaseCache.ts */
const workspaceUseCaseCookieSyncScript = `
(function(){
  try {
    var STORAGE_KEY = 'rx.workspaceUseCaseKey';
    var k = localStorage.getItem(STORAGE_KEY);
    if (!k) return;
    var maxAge = 60 * 60 * 24 * 400;
    var secure = location.protocol === 'https:';
    document.cookie = STORAGE_KEY + '=' + encodeURIComponent(k) + ';path=/;max-age=' + maxAge + ';SameSite=Lax' + (secure ? ';Secure' : '');
  } catch (e) {}
})();
`.trim();

const themeInitScript = `
(function(){
  try {
    var storageKey = 'theme';
    var mql = window.matchMedia('(prefers-color-scheme: dark)');
    var stored = localStorage.getItem(storageKey);
    var theme = stored ? stored.replace('"','').replace('"','') : 'system';
    var resolved = theme === 'dark' || (theme === 'system' && mql.matches) ? 'dark' : 'light';
    var root = document.documentElement;
    root.classList.remove('light','dark');
    root.classList.add(resolved);
    root.style.colorScheme = resolved;
  } catch (e) {}
})();
`.trim();

const authHintInitScript = `
(function(){
  try {
    if (/(?:^|;\\s*)(?:rx-auth=1|workos-access-token=)/.test(document.cookie)) {
      document.documentElement.dataset.rxSignedIn = '1';
    }
  } catch (e) {}
})();
`.trim();

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const backendStatusBanner = isBackendStatusBannerEnabled();

  return (
    <html
      lang="en"
      suppressHydrationWarning
      data-backend-status-banner={backendStatusBanner ? "" : undefined}
    >
      <head>
        <link
          rel="preconnect"
          href="https://8xibu2ksfzfcma9o.public.blob.vercel-storage.com"
          crossOrigin="anonymous"
        />
        <link
          rel="dns-prefetch"
          href="https://8xibu2ksfzfcma9o.public.blob.vercel-storage.com"
        />
        <Script id="theme-init" strategy="beforeInteractive">
          {themeInitScript}
        </Script>
        <script
          id="auth-hint-init"
          dangerouslySetInnerHTML={{ __html: authHintInitScript }}
        />
        <Script
          id="workspace-use-case-cookie-sync"
          strategy="beforeInteractive"
        >
          {workspaceUseCaseCookieSyncScript}
        </Script>
      </head>
      <body
        suppressHydrationWarning
        className={`${geistSans.variable} ${geistMono.variable} ${geistPixelSquare.variable} antialiased`}
      >
        <noscript>
          <nav aria-label="Read without JavaScript" className="p-6">
            <p>Read ReacherX without JavaScript:</p>
            <ul className="list-inside list-disc">
              <li>
                <a href="/markdown/home">Home</a>
              </li>
              <li>
                <a href="/markdown/pricing">Pricing</a>
              </li>
              <li>
                <a href="/markdown/blog">Blog and guides</a>
              </li>
              <li>
                <a href="/llms.txt">All public pages</a>
              </li>
            </ul>
          </nav>
        </noscript>
        <PostHogProvider>
          <ThemeProvider
            attribute="class"
            defaultTheme="system"
            enableSystem
            disableTransitionOnChange
          >
            <NuqsAdapter>
              <BackendStatusBanner />
              <MediaChromeYTTemplate />
              {children}
              <Toaster />
              <Analytics />
              <SpeedInsights />
            </NuqsAdapter>
          </ThemeProvider>
        </PostHogProvider>
      </body>
    </html>
  );
}
