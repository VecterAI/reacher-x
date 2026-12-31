import { cacheLife } from "next/cache";
import { FooterClient } from "./FooterClient";

// Provides the cached server fallback year for SSR, crawlers, and no-JS HTML.
// FooterClient resolves the visitor's local year after hydration so the year
// advances immediately at local midnight without waiting for UTC or ISR refresh.
async function getCurrentYear() {
  "use cache";
  cacheLife("days");

  return new Date().getFullYear();
}

export async function Footer({ className }: { className?: string }) {
  const currentYear = await getCurrentYear();

  return <FooterClient className={className} currentYear={currentYear} />;
}
