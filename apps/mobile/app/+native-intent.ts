import { takeLink } from '@/links';

/** The router calls this for every link that the phone gives to the app. */
export const redirectSystemPath = ({ path, initial }: { path: string; initial: boolean }) =>
  takeLink(path, initial);
