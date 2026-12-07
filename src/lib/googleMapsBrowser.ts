/// <reference types="google.maps" />
// Google Maps Platform in the BROWSER: address search (Places API (New)),
// pin → address (Geocoding API) and the draggable pin map (Maps JavaScript API).
//
// Same file in every Sync360 app; only the two env lines below differ.
//
// One key, restricted in Google Cloud to our websites (HTTP referrers) and to
// those three APIs. That is why Google runs here and not in /api/address: a
// website-restricted key is refused when called from a server.
//
// Everything is OPTIONAL. With no key, or when Google refuses it (billing,
// domain, API not enabled) or is too slow, every function reports
// "unavailable" and callers fall back to what the app used before Google
// (Geoapify, see lib/address.ts).

const API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "").trim();
/** Needed for the draggable AdvancedMarker. DEMO_MAP_ID works until a real Map ID is created. */
export const MAP_ID = (import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || "").trim() || "DEMO_MAP_ID";

/** Provider-neutral address, the shape every app's address helpers already use. */
export interface GoogleAddress {
  id: string;
  label: string;
  address: string;
  city: string;
  state: string;
  stateCode: string;
  country: string;
  countryCode: string;
  latitude: string;
  longitude: string;
  precision: string;
  placeId?: string;
  secondary?: string;
}

declare global {
  interface Window {
    __syncGmapsReady?: () => void;
    gm_authFailure?: () => void;
  }
}

// ─── Health ─────────────────────────────────────────────────────────────────
// Once Google fails we stop using it for the rest of the visit, so nobody waits
// on a provider that won't answer.

let broken = false;
const listeners = new Set<() => void>();

const markBroken = (reason: string, detail?: unknown) => {
  if (broken) return;
  broken = true;
  console.warn(`[maps] Google Maps disabled for this visit: ${reason}. Using the fallback address lookup.`, detail ?? "");
  listeners.forEach((fn) => fn());
};

/** True while Google is configured and hasn't failed. */
export const isGoogleMapsEnabled = () => typeof window !== "undefined" && Boolean(API_KEY) && !broken;

/** Called once if Google stops working (to hide the map). Returns an unsubscribe. */
export const onGoogleMapsFailure = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

// ─── Loader ─────────────────────────────────────────────────────────────────

let loading: Promise<void> | null = null;

const loadGoogleMaps = (): Promise<void> => {
  if (!isGoogleMapsEnabled()) return Promise.reject(new Error("Google Maps not available"));
  if ((window as { google?: typeof google }).google?.maps?.importLibrary) return Promise.resolve();
  if (loading) return loading;

  loading = new Promise<void>((resolve, reject) => {
    // Google calls this when the key is rejected (bad key, domain not allowed, billing off).
    window.gm_authFailure = () => markBroken("the API key was rejected");
    window.__syncGmapsReady = () => resolve();
    const params = new URLSearchParams({ key: API_KEY, v: "weekly", loading: "async", callback: "__syncGmapsReady", language: "en" });
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    script.async = true;
    script.onerror = () => {
      markBroken("the script could not load");
      loading = null;
      reject(new Error("Google Maps script failed to load"));
    };
    document.head.appendChild(script);
  });

  return Promise.race([
    loading,
    new Promise<void>((_, reject) => setTimeout(() => reject(new Error("Google Maps load timed out")), 10_000)),
  ]);
};

/** Start loading early (when an address form opens) so the first search isn't slowed by it. */
export const preloadGoogleMaps = () => {
  if (isGoogleMapsEnabled()) loadGoogleMaps().catch(() => undefined);
};

/** Loads one Google library, or throws (callers fall back). */
export const importGoogleLibrary = async <T,>(name: string): Promise<T> => {
  await loadGoogleMaps();
  return (await google.maps.importLibrary(name)) as T;
};

const withTimeout = <T,>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

/** Runs a Google call; a refusal (billing, permission, quota) switches Google off for the visit. */
const guarded = async <T,>(what: string, run: () => Promise<T>): Promise<T | null> => {
  if (!isGoogleMapsEnabled()) return null;
  try {
    return await run();
  } catch (error) {
    const message = String((error as Error)?.message || error);
    if (!/ZERO_RESULTS|INVALID_REQUEST|NOT_FOUND/i.test(message)) markBroken(`${what} failed`, message);
    return null;
  }
};

// ─── Mapping ────────────────────────────────────────────────────────────────

type Component = { long: string; short: string; types: string[] };

const pick = (parts: Component[], ...types: string[]) =>
  types.map((type) => parts.find((p) => p.types.includes(type))).find(Boolean);

const toAddress = (id: string, parts: Component[], formatted: string, lat: number, lng: number, precision: string): GoogleAddress => {
  const route = [pick(parts, "street_number")?.long, pick(parts, "route")?.long].filter(Boolean).join(" ");
  const premise = pick(parts, "premise", "establishment", "point_of_interest")?.long || "";
  const state = pick(parts, "administrative_area_level_1");
  const country = pick(parts, "country");
  return {
    id,
    placeId: id,
    label: formatted,
    address: route || premise || formatted.split(",")[0] || "",
    city: pick(parts, "locality", "postal_town", "administrative_area_level_2", "sublocality", "neighborhood")?.long || "",
    state: (state?.long || "").replace(/\s+state$/i, "").trim(),
    // Google's short form is often the ISO code ("LA"), sometimes just the name again.
    stateCode: state && state.short.length <= 3 ? state.short.toUpperCase() : "",
    country: country?.long || "",
    countryCode: (country?.short || "").toUpperCase(),
    latitude: lat.toFixed(6),
    longitude: lng.toFixed(6),
    precision,
  };
};

// ─── Address search (session billed) ────────────────────────────────────────
// One session token covers the keystrokes of one search plus the single details
// call made when a suggestion is picked. Picking ends it; the next search gets
// a new one. Callers debounce and need 3+ characters before asking.

let sessionToken: google.maps.places.AutocompleteSessionToken | null = null;
const predictions = new Map<string, google.maps.places.PlacePrediction>();

/** Suggestions without coordinates (Google gives none until a pick), or null = use the fallback. */
export const googleSuggestions = (
  query: string,
  opts?: { countryCode?: string; near?: { lat: number; lng: number } | null },
): Promise<GoogleAddress[] | null> =>
  withTimeout(
    guarded("address search", async () => {
      const { AutocompleteSuggestion, AutocompleteSessionToken } = await importGoogleLibrary<google.maps.PlacesLibrary>("places");
      sessionToken ??= new AutocompleteSessionToken();
      const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input: query,
        sessionToken,
        language: "en",
        includedRegionCodes: [(opts?.countryCode || "ng").toLowerCase()],
        // Rank streets near the business above same-named streets in another state.
        ...(opts?.near ? { locationBias: { center: opts.near, radius: 50_000 } } : {}),
      });
      return suggestions
        .map((s) => s.placePrediction)
        .filter((p): p is google.maps.places.PlacePrediction => Boolean(p))
        .slice(0, 6)
        .map((p): GoogleAddress => {
          predictions.set(p.placeId, p);
          const secondary = p.secondaryText?.toString() || "";
          return {
            id: p.placeId,
            placeId: p.placeId,
            label: p.text.toString(),
            address: p.mainText?.toString() || p.text.toString(),
            secondary,
            city: "",
            state: "",
            stateCode: "",
            country: "",
            countryCode: "",
            latitude: "",
            longitude: "",
            precision: (p.types || [])[0] || "google",
          };
        });
    }),
    3000,
    null,
  );

/** The picked suggestion with coordinates. Null = Google couldn't (caller falls back). */
export const googlePlaceDetails = async (placeId: string): Promise<GoogleAddress | null> => {
  if (!placeId || !isGoogleMapsEnabled()) return null;
  const result = await withTimeout(
    guarded("place details", async () => {
      const { Place } = await importGoogleLibrary<google.maps.PlacesLibrary>("places");
      // toPlace() ties this call to the search session (billed as one lookup).
      const place = predictions.get(placeId)?.toPlace() ?? new Place({ id: placeId });
      await place.fetchFields({ fields: ["location", "addressComponents", "formattedAddress", "types"] });
      const location = place.location;
      if (!location) return null;
      const parts = (place.addressComponents || []).map((c) => ({ long: c.longText || "", short: c.shortText || "", types: c.types }));
      return toAddress(place.id, parts, place.formattedAddress || "", location.lat(), location.lng(), (place.types || [])[0] || "google");
    }),
    5000,
    null,
  );
  sessionToken = null; // the pick ends this billing session
  predictions.clear();
  return result;
};

// ─── Reverse geocoding (pin → readable address) ─────────────────────────────
// Only after a pin settles (GPS fix, tap, drag end), cached by ~1 m.

const reverseCache = new Map<string, GoogleAddress | null>();

/** undefined = Google unavailable or too slow (use the fallback); null = Google found nothing. */
export const googleReverseGeocode = async (lat: number, lng: number): Promise<GoogleAddress | null | undefined> => {
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  if (reverseCache.has(key)) return reverseCache.get(key);
  if (!isGoogleMapsEnabled()) return undefined;

  const result = await withTimeout<GoogleAddress | null | undefined>(
    guarded("reverse geocoding", async () => {
      const { Geocoder } = await importGoogleLibrary<google.maps.GeocodingLibrary>("geocoding");
      const { results } = await new Geocoder().geocode({ location: { lat, lng }, language: "en" });
      const best = results.find((r) => !r.types.includes("plus_code")) || results[0];
      if (!best) return null;
      const parts = best.address_components.map((c) => ({ long: c.long_name, short: c.short_name, types: c.types }));
      // Keep the PIN's coordinates: the user placed it.
      return toAddress(best.place_id, parts, best.formatted_address, lat, lng, best.types[0] || "google");
    }),
    5000,
    undefined,
  );
  if (result === undefined || (result === null && !isGoogleMapsEnabled())) return undefined;
  reverseCache.set(key, result);
  return result;
};
