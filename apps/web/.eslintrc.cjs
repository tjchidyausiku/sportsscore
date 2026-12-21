/** Web app: browser + node globals, React JSX via the TS parser. */
module.exports = {
  env: { browser: true, node: true },
  parserOptions: { ecmaFeatures: { jsx: true } },
  ignorePatterns: [
    '.next-e2e',
    'next-env.d.ts',
    'test-results',
    'playwright-report',
    'postcss.config.mjs',
  ],
};
