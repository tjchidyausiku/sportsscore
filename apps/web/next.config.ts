import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Lets the e2e production build live beside a running `next dev`.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  poweredByHeader: false,
  // Linting runs once, via `pnpm lint` (root ESLint config).
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
