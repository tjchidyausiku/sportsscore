import type { Follow } from '@ss/sdk';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { boot } from '@/boot';
import { appState, network } from './fakes';
import { serveDevices } from './fan-server';

/** What a fan does, for the tests of the fan's pages. */

export const NOW = new Date('2026-12-23T12:00:00.000Z');

export const later = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

export async function open(url: string): Promise<void> {
  await renderRouter('./app', { initialUrl: url });
  await later(0);
  await later(0);
}

/** `renderRouter` adds this to `screen`, but not to its type. */
export const pathname = () => (screen as unknown as { getPathname(): string }).getPathname();
export const button = (name: string | RegExp) => screen.getByRole('button', { name });
export async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(button(name));
  await later(0);
}
export async function choose(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('radio', { name }));
  await later(0);
}
export async function pull(): Promise<void> {
  const [list] = screen.container.queryAll((element) => element.props.refreshControl);
  if (!list) throw new Error('Nothing here can be pulled down');
  await act(async () => list.props.refreshControl.props.onRefresh());
  await later(0);
}
export async function leaveAndReturn(ms: number): Promise<void> {
  await act(async () => appState.change('background'));
  await later(ms);
  await act(async () => appState.change('active'));
  await later(0);
}

export const teamOf = (slug: string, targetId: string): Follow => ({
  slug,
  kind: 'TEAM',
  targetId,
});
export const league = (slug: string, targetId = 'c1'): Follow => ({
  slug,
  kind: 'COMPETITION',
  targetId,
});

/** A phone that follows these already, and has sent it. */
export async function following(...follows: Follow[]): Promise<void> {
  serveDevices();
  const { fan } = await boot();
  fan.start('en');
  await fan.follows.change(follows);
  await jest.advanceTimersByTimeAsync(0);
  await jest.advanceTimersByTimeAsync(0);
  network.requests.length = 0;
}

/** The accessible name of every match on the page, in order. */
export const cards = (): string[] =>
  screen
    .queryAllByRole('button')
    .map((b) => b.props.accessibilityLabel as string)
    .filter((label) => / v /.test(label ?? ''));
export const headings = (): string[] =>
  screen.getAllByRole('header').map((h) => h.props.children as string);
