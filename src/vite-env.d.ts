/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_IDEMPOTENCY_KEYS?: string
  readonly VITE_API_BASE_URL?: string
  readonly VITE_AUTH_MODE?: "api" | "mock"
  readonly VITE_GEOAPIFY_KEY?: string
  /** Google Maps Platform browser key (Maps JavaScript, Places (New), Geocoding). Optional. */
  readonly VITE_GOOGLE_MAPS_API_KEY?: string
  /** Google Map ID for the draggable pin. Optional: DEMO_MAP_ID without it. */
  readonly VITE_GOOGLE_MAPS_MAP_ID?: string
}
interface ImportMeta { readonly env: ImportMetaEnv }
