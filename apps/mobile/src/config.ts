import Constants from 'expo-constants';

/** The API's address, as app.config.ts checked it when the app was built. */
export function apiUrl(): string {
  const url: unknown = Constants.expoConfig?.extra?.apiUrl;
  if (typeof url !== 'string') throw new Error('The app was built without the address of the API');
  return url;
}

/** The website's address, without a slash at the end; null for a build that was not told. */
export function webUrl(): string | null {
  const url: unknown = Constants.expoConfig?.extra?.webUrl;
  return typeof url === 'string' ? url : null;
}

/** Our project at Expo, which sends the notifications. Null for a build without one. */
export function projectId(): string | null {
  const eas = Constants.expoConfig?.extra?.eas as { projectId?: unknown } | undefined;
  return typeof eas?.projectId === 'string' ? eas.projectId : null;
}
