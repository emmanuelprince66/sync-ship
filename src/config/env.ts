const withTrailingSlash = (url: string) => (url.endsWith('/') ? url : `${url}/`)

export const env = {
  apiBaseUrl: withTrailingSlash(import.meta.env.VITE_API_BASE_URL || '/api/v1/'),
  authMode: (import.meta.env.VITE_AUTH_MODE === 'mock' ? 'mock' : 'api') as 'api' | 'mock',
  /**
   * Transfers carry an Idempotency-Key header, so one can never run twice. A browser may only send it across sites
   * when the API lists it in CORS_ALLOW_HEADERS, or the transfer itself is blocked: automatic where the API is on our
   * own origin (Netlify, local dev), VITE_IDEMPOTENCY_KEYS=on elsewhere (cPanel).
   */
  idempotencyKeys: !/^https?:/i.test(import.meta.env.VITE_API_BASE_URL || '') || import.meta.env.VITE_IDEMPOTENCY_KEYS === 'on',
  /** Browser key for Geoapify address search (Shipbubble pickup). Optional: without it the form uses state/city pickers. */
  geoapifyKey: import.meta.env.VITE_GEOAPIFY_KEY?.trim() || '',
}
