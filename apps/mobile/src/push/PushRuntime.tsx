import * as Notifications from 'expo-notifications';
import { usePathname, useRouter, type Href } from 'expo-router';
import { useEffect, useRef } from 'react';
import { linkFor, NOT_SHOWN, presentation } from './open';
import type { Push } from './register';

/** While the app starts it does not know yet whether the user wants any. */
export function showNothingYet(): void {
  Notifications.setNotificationHandler({ handleNotification: async () => NOT_SHOWN });
}

/** Decides what a message in front looks like, and opens the match of one that was tapped. */
export function PushRuntime({ push }: { push: Push }) {
  const pathname = usePathname();
  const router = useRouter();

  const path = useRef(pathname);
  useEffect(() => {
    path.current = pathname;
  }, [pathname]);
  useEffect(() => {
    Notifications.setNotificationHandler({
      handleNotification: async ({ request }) =>
        presentation(request.content.data, path.current, push.state().wanted === true),
    });
    return showNothingYet;
  }, [push]);

  useEffect(() => {
    function open({ actionIdentifier, notification }: Notifications.NotificationResponse): void {
      if (actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      Notifications.clearLastNotificationResponse();
      const { identifier, content } = notification.request;
      if (!push.isNew(identifier)) return;
      const link = linkFor(content.data);
      if (link) router.navigate(link as Href);
      else router.dismissTo('/');
    }
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    // The tap that started the app, or one that came while it was starting.
    const last = Notifications.getLastNotificationResponse();
    if (last) open(last);
    return () => subscription.remove();
  }, [push, router]);

  return null;
}
