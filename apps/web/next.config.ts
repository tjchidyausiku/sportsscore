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
};

export default nextConfig;
