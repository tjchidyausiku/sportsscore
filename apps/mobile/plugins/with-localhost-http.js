const { mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const NAME = 'localhost_http';
const RULES = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
  </domain-config>
</network-security-config>
`;

/**
 * Android blocks http:// in an app that is not a debug build. This lets a test build use it, for
 * the phone's own localhost only: see ALLOW_LOCALHOST_HTTP in app.config.ts.
 */
module.exports = function withLocalhostHttp(config) {
  const withRules = withDangerousMod(config, [
    'android',
    async (mod) => {
      const folder = join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, `${NAME}.xml`), RULES);
      return mod;
    },
  ]);
  return withAndroidManifest(withRules, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:networkSecurityConfig'] = `@xml/${NAME}`;
    return mod;
  });
};
