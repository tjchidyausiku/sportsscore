import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { Platform } from 'react-native';
import { palettes } from '@/theme';
import { serve } from './server';

// An iPhone with Liquid Glass. There a title bar lies over its page unless it is told not to.
jest.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => true }));
jest.mock('react-native/Libraries/Utilities/NativePlatformConstantsIOS', () => ({
  __esModule: true,
  default: {
    getConstants: () => ({
      forceTouchAvailable: false,
      interfaceIdiom: 'phone',
      isTesting: true,
      osVersion: '27.2',
      reactNativeVersion: { major: 0, minor: 88, patch: 2, prerelease: null },
      systemName: 'iOS',
    }),
  },
}));

/** Every page with a title bar of the root stack, also those that are added later. */
const pages = readdirSync(join(__dirname, '../app'), { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.tsx') && !file.endsWith('_layout.tsx'))
  .filter((file) => !file.startsWith('(tabs)'))
  .map((file) => `/${file.replace(/(\/index)?\.tsx$/, '').replace(/\[(\w+)\]/g, '$1')}`);

const elements = (type: string) => screen.container.queryAll((element) => element.type === type);

beforeEach(() => serve());

it('finds the pages, on a phone that puts bars over them', () => {
  expect(pages).toContain('/sign-in');
  expect(pages).toContain('/scoring/orgId/fixtureId/live');
  expect(Platform.Version).toBe('27.2');
});

it.each(pages)('starts %s below its title bar', async (page) => {
  await renderRouter('./app', { initialUrl: page });
  // The last one is on top; the tabs are under it, and their own bar is not this one.
  await waitFor(() => expect(elements('RNSScreenStackHeaderConfig')).toHaveLength(2));
  const [tabs, bar] = elements('RNSScreenStackHeaderConfig').map((element) => element.props);
  expect(bar).toMatchObject({ hidden: false, translucent: false });
  expect(bar?.backgroundColor).toBe(palettes.light.background);
  expect(tabs).toMatchObject({ hidden: true });
  // What moves the page down, by the height of the bar and nothing else.
  const room = elements('RNSSafeAreaView').map((element) => element.props.edges as unknown);
  const none = { top: false, right: false, bottom: false, left: false };
  expect(room).toEqual([none, { ...none, top: true }]);
});
