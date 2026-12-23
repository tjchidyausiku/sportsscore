import type { TokenPair } from '@ss/sdk';
import * as SecureStore from 'expo-secure-store';

export interface Tokens extends TokenPair {
  /** When to renew the access token, by the phone's clock; null when it does not say. */
  renewAt: number | null;
}

/** Renewed this long before it ends, so that it outlasts a whole sync attempt. */
const MARGIN_MS = 60_000;
const KEY = 'session';
const OPTIONS: SecureStore.SecureStoreOptions = {
  // Readable while the phone is locked in a pocket, but never copied to another phone.
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/** `askedAt`: when the pair was asked for. Its lifetime counts, as the phone's clock may be wrong. */
export function toTokens({ accessToken, refreshToken }: TokenPair, askedAt: number): Tokens {
  let renewAt: number | null = null;
  try {
    const payload = (accessToken.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/');
    const { iat, exp } = JSON.parse(atob(payload)) as { iat?: unknown; exp?: unknown };
    if (typeof iat === 'number' && typeof exp === 'number') {
      renewAt = askedAt + (exp - iat) * 1000 - MARGIN_MS;
    }
  } catch {
    // Then it is renewed when the API refuses it.
  }
  return { accessToken, refreshToken, renewAt };
}

export function isPair(value: unknown): value is TokenPair {
  const pair = value as Partial<TokenPair> | null | undefined;
  return typeof pair?.accessToken === 'string' && typeof pair.refreshToken === 'string';
}

export interface TokenStore {
  /** Null when there are none, or damaged ones. Rejects when SecureStore cannot be read now. */
  read(): Promise<Tokens | null>;
  /**
   * Makes these the saved ones; null deletes them. Never fails: what could not be saved is
   * tried again by `retry`.
   */
  save(tokens: Tokens | null): Promise<void>;
  retry(): Promise<void>;
}

/** The only place that writes tokens down. */
export function createTokenStore(): TokenStore {
  let wanted: Tokens | null = null;
  let saved = true;
  let last: Promise<void> = Promise.resolve();

  // One at a time, and always the latest wish: a slow save must not undo a sign-out.
  function retry(): Promise<void> {
    last = last.then(async () => {
      if (saved) return;
      const now = wanted;
      try {
        if (now) await SecureStore.setItemAsync(KEY, JSON.stringify(now), OPTIONS);
        else await SecureStore.deleteItemAsync(KEY, OPTIONS);
        if (wanted === now) saved = true;
      } catch {
        // Still not saved.
      }
    });
    return last;
  }

  return {
    async read() {
      const text = await SecureStore.getItemAsync(KEY, OPTIONS);
      try {
        const found: unknown = text === null ? null : JSON.parse(text);
        return isPair(found) ? (found as Tokens) : null;
      } catch {
        return null;
      }
    },
    save(tokens) {
      wanted = tokens;
      saved = false;
      return retry();
    },
    retry,
  };
}
