import { useNetworkState } from 'expo-network';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useI18n } from '@/i18n';
import type { Fan } from './fan';

/** Tells the fan's half what happens to the app: its language, the front, the network. */
export function FanRuntime({ fan }: { fan: Fan }) {
  const { locale } = useI18n();
  const { type, isConnected, isInternetReachable } = useNetworkState();

  const first = useRef(locale);
  useEffect(() => fan.start(first.current), [fan]);
  useEffect(() => fan.setLocale(locale), [fan, locale]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      // iOS is `inactive` while something lies over the app, which changes nothing.
      if (state === 'background') fan.back();
      else if (state === 'active') fan.front();
    });
    return () => subscription.remove();
  }, [fan]);

  const before = useRef<string | null>(null);
  useEffect(() => {
    // The first answer only says what there was all along.
    if (type === undefined && isConnected === undefined) return;
    const now = [type, isConnected, isInternetReachable].join();
    const last = before.current;
    before.current = now;
    if (last === null || last === now) return;
    if (isConnected === false || isInternetReachable === false) fan.live.renew();
    else fan.connected();
  }, [fan, type, isConnected, isInternetReachable]);

  return null;
}
