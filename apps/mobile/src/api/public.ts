import { createPublicClient, type DeviceCredential } from '@ss/sdk';
import { useMemo } from 'react';
import { apiUrl } from '@/config';
import { limitedFetch } from './http';

/**
 * The public API of the organisation `slug`: needs no account. With the phone's credential
 * the requests count against the phone's own limit, not its address's. Pass a stable function.
 */
export function usePublicApi(slug: string, deviceCredential?: DeviceCredential) {
  return useMemo(
    () =>
      createPublicClient({ baseUrl: apiUrl(), fetch: limitedFetch(), deviceCredential }).site(slug),
    [slug, deviceCredential],
  );
}
