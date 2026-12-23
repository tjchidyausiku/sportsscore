/** The text inputs of the site settings, in page order. */
export const SITE_TEXT_FIELDS = {
  primaryColor: { type: 'text', maxLength: 20, error: 'site.error.colour' },
  tagline: { type: 'text', maxLength: 160, error: 'site.error.text' },
  about: { type: 'textarea', maxLength: 4000, error: 'site.error.text' },
  contactEmail: { type: 'email', maxLength: 254, error: 'site.error.email' },
  contactPhone: { type: 'tel', maxLength: 40, error: 'site.error.text' },
  facebookUrl: { type: 'url', maxLength: 300, error: 'site.error.link' },
  instagramUrl: { type: 'url', maxLength: 300, error: 'site.error.link' },
  xUrl: { type: 'url', maxLength: 300, error: 'site.error.link' },
  youtubeUrl: { type: 'url', maxLength: 300, error: 'site.error.link' },
} as const;

export type SiteTextField = keyof typeof SITE_TEXT_FIELDS;

export const SITE_TEXT_FIELD_NAMES = Object.keys(SITE_TEXT_FIELDS) as SiteTextField[];
