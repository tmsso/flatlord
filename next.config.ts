import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  // Pin explicitly: this machine has an unrelated lockfile in the user's
  // home directory that would otherwise confuse Turbopack's root inference.
  turbopack: {
    root: import.meta.dirname,
  },
  // Dev access over Tailscale (hostname "intermouse") — silences the "Next
  // dev resource blocked" warning for the HMR websocket from this origin.
  // Turned out NOT to be the fix for request-derived redirects defaulting
  // to "localhost:<port>" for remote clients (see auth/callback/route.ts) —
  // that's unrelated and still happens with or without this setting. Kept
  // anyway since it's the correct, documented fix for the HMR warning
  // itself.
  allowedDevOrigins: ["intermouse"],
  // /fonts (vendored IBM Plex Sans TTFs for @react-pdf/renderer, see
  // src/lib/documents/pdf-fonts.ts) is only ever touched via a runtime
  // `path.join(process.cwd(), "fonts", ...)` string, which Next's
  // automatic serverless file-tracing can't statically discover — without
  // this, the TTFs would work locally but be silently missing from the
  // deployed Vercel function, breaking PDF generation only in prod.
  outputFileTracingIncludes: {
    "/**": ["./fonts/**"],
  },
  // B-61. frame-ancestors (X-Frame-Options for old browsers): other sites
  // can't put the app in a frame and trick a signed-in user into clicking.
  // Only this one CSP directive; a full policy needs per-request nonces.
  // nosniff: the browser trusts the declared file type. Referrer-Policy:
  // record ids in our URLs aren't sent to other sites.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
