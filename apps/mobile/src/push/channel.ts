/**
 * Android's channel for all match notifications. A message without a channel, or with one that
 * this phone does not have, falls back to this id, which expo-notifications has built in; while
 * the app is closed Firebase uses the one in the manifest, which `app.config.ts` sets to the
 * same. So whatever the server sends, there is one channel, with the name that the app gives it.
 */
export const CHANNEL = 'expo_notifications_fallback_notification_channel';
