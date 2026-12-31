/**
 * Every limit of the live socket, counted per process. docs/public-api.md names
 * those a client can meet. Many phones share one address on mobile networks, so
 * verified phones are counted apart from everybody else there.
 */

/** Connections of one phone. One more takes the place of the oldest. */
export const MAX_PER_PHONE = 3;
/** Connections of verified phones at one address. */
export const MAX_PHONES_PER_ADDRESS = 5000;
/** All other connections at one address. */
export const MAX_PER_ADDRESS = 500;
/** Connections at one address that have not said who they are yet, or are being refused. */
export const MAX_PENDING_PER_ADDRESS = 1000;

/** Matches a connection may watch. */
export const MAX_WATCHED = 50;

/**
 * `watch` calls in a window. The SDK makes one for each site after every
 * reconnect, so 50 at worst: a phone can do that 5 times a minute and more.
 */
export const WATCH_WINDOW_MS = 60_000;
export const WATCHES_PER_CONNECTION = 60;
export const WATCHES_PER_PHONE = 300;
/** All verified phones of an address together. */
export const PHONE_WATCHES_PER_ADDRESS = 30_000;
/** Everybody else at an address together. */
export const WATCHES_PER_ADDRESS = 3000;
/** Phones and addresses counted at a time; then the one counted longest is forgotten. */
export const MAX_COUNTED = 100_000;

/** More than 50 ids and the longest slug take. */
export const MAX_MESSAGE_BYTES = 8 * 1024;
/**
 * Matches go into a client's queue up to this, or one of any size when it is empty: a
 * basketball match can be 64 kB. The others wait as ids, and the client gets each as
 * it is by then. So a slow client only sees fewer steps in between.
 */
export const MAX_QUEUED_BYTES = 64 * 1024;
/** What was handed to a client's websocket must be gone after this, or it is cut off. */
export const STALLED_MS = 30_000;
/**
 * How long a client may take to answer a ping. On a slow line it waits behind what the
 * system's own buffers hold, which can be megabytes. With the 25 s between pings, a
 * connection that died without a word is noticed within 85 s, by either side.
 */
export const PING_TIMEOUT_MS = 60_000;
/** Answers cannot wait like that: over either, a client asks much and reads nothing. */
export const MAX_UNREAD_MESSAGES = 200;
export const MAX_UNREAD_BYTES = 512 * 1024;
