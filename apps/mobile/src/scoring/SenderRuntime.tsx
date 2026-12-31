import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useOnline } from '@/useOnline';
import type { Sender } from './sender';

/** Tells the sender what happens to the app: that it runs, the front, the network. */
export function SenderRuntime({ sender }: { sender: Sender }) {
  const online = useOnline();
  useEffect(() => sender.start(), [sender]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      // iOS is `inactive` while something lies over the app, which changes nothing.
      if (state === 'background') sender.back();
      else if (state === 'active') sender.front();
    });
    return () => subscription.remove();
  }, [sender]);
  const was = useRef(online);
  useEffect(() => {
    if (online && !was.current) sender.connected();
    was.current = online;
  }, [online, sender]);
  return null;
}
