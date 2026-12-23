import { createLiveClient, type LiveMatch } from '@ss/sdk/live';
import { fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { usePublicApi } from '@/api/public';
import { Banner, Button, ConfirmSheet, Empty, ListRow, TeamBadge } from '@/ui';
import { network } from './fakes';

const size = (style: unknown) => StyleSheet.flatten(style as never) as { minHeight?: number };

it('gives everything that can be pressed at least 48 by 48', async () => {
  await render(
    <>
      <Button label="Go" onPress={() => {}} />
      <ListRow title="Row" onPress={() => {}} />
      <Banner tone="info" text="Hello" action={{ label: 'Act', onPress: () => {} }} />
      <Empty title="None" text="Nothing" action={{ label: 'Do', onPress: () => {} }} />
    </>,
  );
  const buttons = screen.getAllByRole('button');
  expect(buttons).toHaveLength(4);
  for (const button of buttons) {
    expect(size(button.props.style).minHeight).toBeGreaterThanOrEqual(48);
    expect(button.props.style).toBeDefined();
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
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 320, height: 640 },
        insets: { top: 0, left: 0, right: 0, bottom: 34 },
      }}
    >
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
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  const [modal] = screen.container.queryAll((element) => element.type === 'Modal');
  if (!modal) throw new Error('No sheet');
  await fireEvent(modal, 'requestClose');
  expect(onCancel).toHaveBeenCalledTimes(2);
});

it('finds the live client of the SDK through its package exports', () => {
  const onMatch = (match: LiveMatch) => match.slug;
  expect(typeof createLiveClient).toBe('function');
  expect(onMatch({ slug: 'x' } as LiveMatch)).toBe('x');
});
