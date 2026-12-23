import Constants from 'expo-constants';

/** The API's address, as app.config.ts checked it when the app was built. */
export function apiUrl(): string {
  const url: unknown = Constants.expoConfig?.extra?.apiUrl;
  if (typeof url !== 'string') throw new Error('The app was built without the address of the API');
  return url;
}
