import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator, resetMissingKeyWarnings } from '@ss/i18n';

/** Every key that the app names must have a text. */
it('has a text for every key', () => {
  const root = join(__dirname, '..');
  const files = ['app', 'src'].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => join(root, dir, name)),
  );
  const keys = new Set(
    files.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/'((?:mobile|auth|common|errors)\.[\w.]+)'/g)].map(
        (m) => m[1] as string,
      ),
    ),
  );
  expect(keys.size).toBeGreaterThan(40);
  resetMissingKeyWarnings();
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const t = createTranslator('en');
  // A key that ends in a dot is the start of a longer one, checked where it is used.
  for (const key of keys) if (!key.endsWith('.')) t(key);
  expect(warn.mock.calls).toEqual([]);
  warn.mockRestore();
});
