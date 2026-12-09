import React, { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

const WIDE_ZOOM = 5;
const CLOSE_ZOOM = 12;
const FLY_SECONDS = 2.8;
// The flight starts once the wide view's tiles are in (a flight over an empty map
// shows nothing), and never later than this.
const TILES_WAIT_MS = 1_200;

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia
  && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A Samsara event's place on a real map (the same tiles as Live Locations),
 * for the race screens' safety show (SafetyOverlay.jsx). Nothing on it can be
 * touched: it is a picture on a TV.
 *
 * `fly`: start wide over the region and fly down to the place — the first
 * stage of the show (the owner's variant B, 9 December 2026). Otherwise it
 * opens close in, as the small map beside the clip.
 */
export default function SafetyMap({ lat, lng, tiles: source, fly = false, className = "" }) {
  const box = useRef(null);
  useEffect(() => {
    if (!box.current || !Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
    let map;
    let tiles = null;
    const timers = [];
    try {
      map = L.map(box.current, {
        zoomControl: false, attributionControl: true, dragging: false, scrollWheelZoom: false,
        doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false,
      });
      if (source && source.tileUrl) {
        tiles = L.tileLayer(source.tileUrl, { attribution: source.attribution || "", maxZoom: 19 }).addTo(map);
      }
      L.marker([lat, lng], {
        icon: L.divIcon({
          className: "gr-safety-pin",
          html: '<span class="gr-safety-pin-pulse"></span><span class="gr-safety-pin-dot"></span>',
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        }),
        interactive: false,
      }).addTo(map);
      if (fly && !reducedMotion()) {
        map.setView([lat, lng], WIDE_ZOOM, { animate: false });
        let flown = false;
        const go = () => {
          if (flown) return;
          flown = true;
          map.flyTo([lat, lng], CLOSE_ZOOM, { duration: FLY_SECONDS });
        };
        if (tiles) tiles.once("load", () => { timers.push(setTimeout(go, 150)); });
        timers.push(setTimeout(go, TILES_WAIT_MS));
      } else {
        map.setView([lat, lng], CLOSE_ZOOM, { animate: false });
      }
    } catch {
      // A map that cannot be drawn leaves its box empty; the clip and the facts still show.
    }
    return () => {
      timers.forEach(clearTimeout);
      if (map) map.remove();
    };
  }, [lat, lng, source, fly]);
  return <div ref={box} className={`gr-safety-map ${className}`} aria-hidden="true" />;
}
