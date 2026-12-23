import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Lets the e2e production build live beside a running `next dev`.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  poweredByHeader: false,
  // Above the API's 2 MB image limit, so a slightly too large logo gets the API's own message.
  experimental: { serverActions: { bodySizeLimit: '3mb' } },
  // Linting runs once, via `pnpm lint` (root ESLint config).
  eslint: { ignoreDuringBuilds: true },
  // Titles, descriptions and canonical addresses are always in the head. Otherwise Next
  // sends slow ones after the page, for JavaScript to move: a public page works without it.
  htmlLimitedBots: /.*/,
  // Public sites in development: {slug}.localhost:3000.
  allowedDevOrigins: ['*.localhost'],
  headers: () =>
    Promise.resolve([
      { source: '/:path*', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }] },
      {
        // Only widgets may be shown inside other websites: middleware gives them their rule.
        source: '/((?!embed(?:/|$)).*)',
        headers: [{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }],
      },
      {
        // On other people's pages, so a fix must reach them within the hour.
        source: '/embed.js',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600' }],
      },
    ]),
};

export default nextConfig;
