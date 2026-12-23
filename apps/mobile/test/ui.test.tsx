import { createLiveClient, type LiveMatch } from '@ss/sdk/live';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { renderRouter } from 'expo-router/testing-library';
import { DeviceEventEmitter, Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { usePublicApi } from '@/api/public';
import { I18nProvider } from '@/i18n';
import { MatchRow } from '@/scoring/MatchRow';
import {
  Banner,
  Button,
  ConfirmSheet,
  Empty,
  ListRow,
  QUIET_MS,
  Screen,
  TeamBadge,
  Text,
} from '@/ui';
import { network } from './fakes';
import { fixture, ORG } from './server';

const METRICS = {
  frame: { x: 0, y: 0, width: 320, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 34 },
};
const size = (style: unknown) =>
  StyleSheet.flatten(style as never) as { minHeight?: number; minWidth?: number };

it('gives everything that can be pressed at least 48 by 48', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-23T12:00:00.000Z') });
  await renderRouter(
    {
      index: () => (
        <I18nProvider initial="en" onChoice={async () => {}}>
          <Button label="Go" onPress={() => {}} />
          <ListRow title="Row" onPress={() => {}} />
          <Banner tone="info" text="Hello" action={{ label: 'Act', onPress: () => {} }} />
          <Empty title="None" text="Nothing" action={{ label: 'Do', onPress: () => {} }} />
          <MatchRow
            match={{ org: ORG, fixture: fixture('f', 'A', 'B', '2026-12-23T13:00:00Z') }}
            unsent={0}
            problems={0}
            showOrg={false}
          />
        </I18nProvider>
      ),
    },
    { initialUrl: '/' },
  );
  const buttons = screen.getAllByRole('button');
  expect(buttons).toHaveLength(5);
  for (const button of buttons) {
    expect(size(button.props.style).minHeight).toBeGreaterThanOrEqual(48);
    expect(size(button.props.style).minWidth).toBeGreaterThanOrEqual(48);
  }
});

it('lets the system decide the size of the text', async () => {
  await render(<Button label="Go" onPress={() => {}} />);
  expect(screen.getByText('Go').props.allowFontScaling).not.toBe(false);
  expect(screen.getByText('Go').props.maxFontSizeMultiplier).toBeUndefined();
});

it('does nothing on a press while busy, and says that it is busy', async () => {
  const onPress = jest.fn();
  await render(<Button label="Send" busy onPress={onPress} />);
  const button = screen.getByRole('button', { name: 'Send' });
  expect(button).toBeBusy();
  await fireEvent.press(button);
  expect(onPress).not.toHaveBeenCalled();
});

it('stands two letters in for a crest, and leaves them out for a screen reader', async () => {
  await render(<TeamBadge name="Highlanders FC" />);
  const letters = screen.getByText('HF', { includeHiddenElements: true });
  expect(letters).toBeTruthy();
  expect(screen.queryByText('HF')).toBeNull();
});

it("shows the team's crest from the API, and no picture from anywhere else", async () => {
  const pictures = () => screen.container.queryAll((element) => element.type === 'Image');
  const key = '0b0f4c1e-1111-4222-8333-444455556666.webp';
  await render(<TeamBadge name="Highlanders" logoUrl={`/media/${key}`} />);
  expect(pictures()[0]?.props.source).toEqual({
    uri: `http://localhost:4000/v1/public/media/${key}`,
  });
  await screen.rerender(<TeamBadge name="Highlanders" logoUrl="https://example.com/x.webp" />);
  expect(pictures()).toEqual([]);
});

it('asks the public API without an account, with the credential of the phone if there is one', async () => {
  network.on('GET /public/sites/*/teams', { status: 200, body: [] });
  const credential = () => 'device.secret';
  const { result } = await renderHook(() => usePublicApi('dynamos', credential));
  await expect(result.current.teams()).resolves.toEqual([]);
  expect(network.requests).toMatchObject([
    { path: '/public/sites/dynamos/teams', token: null, device: 'device.secret' },
  ]);
});

it('asks with every choice, and cancels on the back button', async () => {
  const onCancel = jest.fn();
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <ConfirmSheet
        visible
        title="Sure?"
        text="It is final."
        choices={[{ label: 'Delete', kind: 'danger', onPress: () => {} }]}
        onCancel={onCancel}
        cancelLabel="Cancel"
        error="It failed"
      />
    </SafeAreaProvider>,
  );
  expect(screen.getByRole('header', { name: 'Sure?' })).toBeOnTheScreen();
  expect(screen.getByRole('alert')).toHaveTextContent(/It failed/);
  expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
  // Nobody has read it yet.
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).not.toHaveBeenCalled();
  await act(() => jest.advanceTimersByTimeAsync(QUIET_MS));
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  const [modal] = screen.container.queryAll((element) => element.type === 'Modal');
  if (!modal) throw new Error('No sheet');
  await fireEvent(modal, 'requestClose');
  expect(onCancel).toHaveBeenCalledTimes(2);
});

it('keeps a page clear of the keyboard on Android, below a header too', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'android');
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <HeaderHeightContext.Provider value={80}>
        <Screen>
          <Text>Form</Text>
        </Screen>
      </HeaderHeightContext.Provider>
    </SafeAreaProvider>,
  );
  const [around] = screen.container.queryAll((element) => element.props.onLayout !== undefined);
  if (!around) throw new Error('Nothing keeps the page clear of the keyboard');
  // 560 high under a header of 80, so it ends at 640; the keyboard starts at 340.
  await fireEvent(around, 'layout', {
    persist() {},
    nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 560 } },
  });
  await act(async () =>
    DeviceEventEmitter.emit('keyboardDidShow', {
      duration: 0,
      endCoordinates: { screenX: 0, screenY: 340, width: 320, height: 300 },
    }),
  );
  const padded = screen.container.queryAll(
    (e) => (StyleSheet.flatten(e.props.style) as { paddingBottom?: number })?.paddingBottom === 300,
  );
  expect(padded).toHaveLength(1);
  os.restore();
});

it('finds the live client of the SDK through its package exports', () => {
  const onMatch = (match: LiveMatch) => match.slug;
  expect(typeof createLiveClient).toBe('function');
  expect(onMatch({ slug: 'x' } as LiveMatch)).toBe('x');
});
