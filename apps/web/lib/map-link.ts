import type { PublicFixture } from '@ss/sdk';

/** Where a venue is on a map: by its coordinates, else by searching for its name and address. */
export function mapHref(venue: NonNullable<PublicFixture['venue']>): string {
  const { name, address, latitude, longitude } = venue;
  const place =
    latitude !== null && longitude !== null
      ? `${latitude},${longitude}`
      : [name, address].filter(Boolean).join(', ');
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: place })}`;
}
