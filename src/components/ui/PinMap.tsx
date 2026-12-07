/// <reference types="google.maps" />

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import {
  MAP_ID,
  importGoogleLibrary,
  isGoogleMapsEnabled,
  onGoogleMapsFailure,
} from "@/lib/googleMapsBrowser";

interface PinMapProps {
  /** The current pin as the form stores it ("" when none yet). */
  latitude?: string;
  longitude?: string;
  /** Where to open when there is no pin yet: the picked city/state, else Lagos. */
  fallbackCenter?: { latitude: string; longitude: string } | null;
  /** The user tapped the map or finished dragging the pin. */
  onPin: (lat: number, lng: number) => void;
  /** Heading above the map. */
  label?: string;
  /** Set when the current pin came from the map itself (shows a short confirmation). */
  pinnedOnMap?: boolean;
  className?: string;
}

const LAGOS = { lat: 6.5244, lng: 3.3792 };
const PIN_ZOOM = 17;

const toNumber = (v?: string) => {
  const n = Number(v);
  return v && Number.isFinite(n) ? n : null;
};

/**
 * Google map with one draggable pin: the final word on where the door is.
 * Renders nothing without a working Google key (VITE_GOOGLE_MAPS_API_KEY),
 * so forms look exactly as they did before the map existed.
 */
const PinMap = ({ latitude, longitude, fallbackCenter, onPin, label, pinnedOnMap, className }: PinMapProps) => {
  const [available, setAvailable] = useState(isGoogleMapsEnabled);
  const [ready, setReady] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const markerRef = useRef<google.maps.marker.AdvancedMarkerElement | null>(null);
  const onPinRef = useRef(onPin);
  useEffect(() => {
    onPinRef.current = onPin;
  }, [onPin]);

  const lat = toNumber(latitude);
  const lng = toNumber(longitude);
  const hasPin = lat !== null && lng !== null;
  // Numbers, so a fresh centroid object each render doesn't re-pan the map.
  const centerLat = toNumber(fallbackCenter?.latitude);
  const centerLng = toNumber(fallbackCenter?.longitude);
  const center = centerLat !== null && centerLng !== null ? { lat: centerLat, lng: centerLng } : null;

  useEffect(() => onGoogleMapsFailure(() => setAvailable(false)), []);

  // Build the map once.
  useEffect(() => {
    if (!available || !boxRef.current || mapRef.current) return;
    let cancelled = false;

    (async () => {
      try {
        const { Map } = await importGoogleLibrary<google.maps.MapsLibrary>("maps");
        const { AdvancedMarkerElement } = await importGoogleLibrary<google.maps.MarkerLibrary>("marker");
        if (cancelled || !boxRef.current) return;

        const map = new Map(boxRef.current, {
          center: hasPin ? { lat: lat!, lng: lng! } : center || LAGOS,
          zoom: hasPin ? PIN_ZOOM : 12,
          mapId: MAP_ID,
          gestureHandling: "greedy",
          disableDefaultUI: true,
          zoomControl: true,
          clickableIcons: false,
        });
        const marker = new AdvancedMarkerElement({
          map: hasPin ? map : null,
          position: hasPin ? { lat: lat!, lng: lng! } : null,
          gmpDraggable: true,
          title: "Delivery spot",
        });

        const report = (p: google.maps.LatLng | google.maps.LatLngLiteral | null | undefined) => {
          if (!p) return;
          const ll = typeof (p as google.maps.LatLng).lat === "function"
            ? { lat: (p as google.maps.LatLng).lat(), lng: (p as google.maps.LatLng).lng() }
            : (p as google.maps.LatLngLiteral);
          onPinRef.current(ll.lat, ll.lng);
        };

        // The address lookup happens upstream on these two events only, never mid-drag.
        marker.addListener("dragend", () => report(marker.position));
        map.addListener("click", (e: google.maps.MapMouseEvent) => {
          if (!e.latLng) return;
          marker.position = e.latLng;
          marker.map = map;
          report(e.latLng);
        });

        mapRef.current = map;
        markerRef.current = marker;
        setReady(true);
      } catch {
        if (!cancelled) setAvailable(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // Built once; later pin changes are applied by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available]);

  // Follow pins set elsewhere (search pick, GPS fix) and zoom in so small errors show.
  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!ready || !map || !marker) return;
    if (!hasPin) {
      marker.map = null;
      if (centerLat !== null && centerLng !== null) map.panTo({ lat: centerLat, lng: centerLng });
      return;
    }
    const current = marker.position as google.maps.LatLngLiteral | null;
    const moved = !current || Math.abs(Number(current.lat) - lat!) > 1e-6 || Math.abs(Number(current.lng) - lng!) > 1e-6;
    marker.position = { lat: lat!, lng: lng! };
    marker.map = map;
    if (moved) {
      map.panTo({ lat: lat!, lng: lng! });
      if ((map.getZoom() ?? 0) < PIN_ZOOM - 1) map.setZoom(PIN_ZOOM);
    }
  }, [ready, hasPin, lat, lng, centerLat, centerLng]);

  if (!available) return null;

  return (
    <div className={className ? `space-y-1.5 ${className}` : "space-y-1.5"}>
      <p className="flex items-center gap-1.5 text-xs font-bold text-[#17382C]">
        <Icon name="location" size={14} />
        {label || (hasPin ? "Check the pin: drag it to the exact gate" : "Or tap the map to drop a pin")}
      </p>
      <div className="relative h-56 w-full overflow-hidden rounded-xl border border-[#DDE7E1] bg-[#F4F7F5] sm:h-64">
        <div ref={boxRef} className="absolute inset-0" />
        {!ready && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-[#7C8D85]">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#C9D6CF] border-t-[#438352]" /> Loading map…
          </div>
        )}
      </div>
      <p className="text-[11px] text-[#7C8D85]">
        Riders go to the pin, so place it on the building or gate, not the middle of the road.
      </p>
      {pinnedOnMap && hasPin && <p className="text-[11px] font-semibold text-[#438352]">You placed this pin on the map. Edit the address text freely; the pin stays.</p>}
    </div>
  );
};

export default PinMap;
