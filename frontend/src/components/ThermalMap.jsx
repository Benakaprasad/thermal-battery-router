import React, { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import { Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';

const FALLBACK_STYLE = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [
    {
      id: 'osm-tiles',
      type: 'raster',
      source: 'osm',
      paint: {
        'raster-brightness-max': 0.55,
        'raster-saturation': -0.5,
      },
    },
  ],
};

function createBadgeEl(bgClass, text, title) {
  const el = document.createElement('div');
  el.className = `flex items-center justify-center rounded-full border-2 border-white shadow-lg font-mono text-xs font-bold text-white ${bgClass}`;
  el.style.width = '28px';
  el.style.height = '28px';
  el.textContent = text;
  if (title) el.title = title;
  return el;
}

function createWalkerEl(variant) {
  const wrap = document.createElement('div');
  wrap.className = 'flex flex-col items-center pointer-events-none select-none';

  const pill = document.createElement('div');
  pill.className =
    variant === 'fast'
      ? 'mb-1 whitespace-nowrap rounded-full border border-rose-400/80 bg-slate-950/95 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-300 shadow-lg'
      : 'mb-1 whitespace-nowrap rounded-full border border-emerald-400/80 bg-slate-950/95 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300 shadow-lg';
  pill.textContent = '37.0°C';

  const dot = document.createElement('div');
  dot.className =
    variant === 'fast'
      ? 'flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-rose-600 text-xs shadow-xl ring-4 ring-rose-500/35'
      : 'flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-emerald-500 text-sm shadow-xl ring-4 ring-emerald-400/40';
  dot.textContent = '🚶';

  wrap.appendChild(pill);
  wrap.appendChild(dot);
  return { wrap, pill, dot };
}

export default function ThermalMap({
  pitstopsGeoJson,
  routeData,
  origin,
  destination,
  cityCenter,
  pickMode,
  onMapPick,
  simState,
  simPlaying,
  simTimeMin,
  simMaxMin,
  simSpeed,
  voiceEnabled,
  onToggleVoice,
  onTogglePlay,
  onResetSim,
  onScrubSim,
  onChangeSpeed,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const mapReadyRef = useRef(false);
  const markersRef = useRef([]);
  const walkerFastRef = useRef(null);
  const walkerSafeRef = useRef(null);
  const pickModeRef = useRef(pickMode);
  const onMapPickRef = useRef(onMapPick);

  useEffect(() => {
    pickModeRef.current = pickMode;
    if (mapRef.current) {
      mapRef.current.getCanvas().style.cursor = pickMode ? 'crosshair' : '';
    }
  }, [pickMode]);

  useEffect(() => {
    onMapPickRef.current = onMapPick;
  }, [onMapPick]);

  // Initialize MapLibre once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [77.5865, 12.9315],
      zoom: 13.7,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

    let switchedFallback = false;
    map.on('error', () => {
      if (!switchedFallback && !mapReadyRef.current) {
        switchedFallback = true;
        map.setStyle(FALLBACK_STYLE);
      }
    });

    const setupLayers = () => {
      mapReadyRef.current = true;

      if (!map.getSource('pitstops')) {
        map.addSource('pitstops', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'pitstops-circle',
          type: 'circle',
          source: 'pitstops',
          paint: {
            'circle-radius': 5.5,
            'circle-stroke-width': 1.5,
            'circle-stroke-color': '#0f172a',
            'circle-opacity': 0.85,
            'circle-color': [
              'case',
              ['==', ['get', 'status'], 'unavailable'],
              '#64748b',
              [
                'match',
                ['get', 'category'],
                'ac_pharmacy', '#06b6d4',
                'clinic', '#22d3ee',
                'metro_ac', '#38bdf8',
                'water_kiosk', '#3b82f6',
                'shaded_park', '#84cc16',
                '#94a3b8',
              ],
            ],
          },
        });
      }

      if (!map.getSource('fastest-route')) {
        map.addSource('fastest-route', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'fastest-route-line',
          type: 'line',
          source: 'fastest-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#ef4444',
            'line-width': 4,
            'line-dasharray': [2, 1.5],
            'line-opacity': 0.9,
          },
        });
      }

      if (!map.getSource('coolest-route')) {
        map.addSource('coolest-route', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'coolest-route-line',
          type: 'line',
          source: 'coolest-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#f59e0b',
            'line-width': 3.5,
            'line-dasharray': [1.5, 1.5],
            'line-opacity': 0.75,
          },
        });
      }

      if (!map.getSource('safe-route')) {
        map.addSource('safe-route', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'safe-route-glow',
          type: 'line',
          source: 'safe-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#10b981',
            'line-width': 9,
            'line-opacity': 0.25,
          },
        });
        map.addLayer({
          id: 'safe-route-line',
          type: 'line',
          source: 'safe-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#10b981',
            'line-width': 5,
            'line-opacity': 0.95,
          },
        });
      }
    };

    map.on('style.load', setupLayers);

    map.on('click', 'pitstops-circle', (e) => {
      const feat = e.features?.[0];
      if (!feat) return;
      const p = feat.properties;
      const closedNote =
        p.status === 'unavailable'
          ? `<div class="mt-1 font-bold text-rose-400">CLOSED / UNAVAILABLE (${p.unavailable_reason || 'Reported'})</div>`
          : `<div class="font-mono text-emerald-300 mt-1">5-min drop: -${Number(p.cooling_drop_c).toFixed(2)}°C</div>`;
      new maplibregl.Popup({ offset: 12 })
        .setLngLat(feat.geometry.coordinates)
        .setHTML(
          `<div class="text-xs">
            <div class="font-bold text-cyan-300">${p.name}</div>
            <div class="text-slate-300 mt-0.5">${p.category_label}</div>
            ${closedNote}
          </div>`
        )
        .addTo(map);
    });

    map.on('mouseenter', 'pitstops-circle', () => {
      if (!pickModeRef.current) map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', 'pitstops-circle', () => {
      map.getCanvas().style.cursor = pickModeRef.current ? 'crosshair' : '';
    });

    map.on('click', (e) => {
      if (!pickModeRef.current || !onMapPickRef.current) return;
      onMapPickRef.current(pickModeRef.current, {
        lat: Number(e.lngLat.lat.toFixed(6)),
        lon: Number(e.lngLat.lng.toFixed(6)),
        label: pickModeRef.current === 'origin' ? 'Custom Start' : 'Custom Dest',
      });
    });

    mapRef.current = map;
    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
      walkerFastRef.current?.marker?.remove();
      walkerSafeRef.current?.marker?.remove();
      walkerFastRef.current = null;
      walkerSafeRef.current = null;
      map.remove();
      mapRef.current = null;
      mapReadyRef.current = false;
    };
  }, []);

  // Fly map center when city switches
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !cityCenter) return;
    map.flyTo({ center: [cityCenter.lon, cityCenter.lat], zoom: 13.7, duration: 600 });
  }, [cityCenter]);

  // Update pitstops layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pitstopsGeoJson) return;
    const apply = () => {
      const src = map.getSource('pitstops');
      if (src) src.setData(pitstopsGeoJson);
    };
    if (map.isStyleLoaded()) apply();
    else map.once('style.load', apply);
  }, [pitstopsGeoJson]);

  // Update static routes + endpoint/pitstop markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyRoutes = () => {
      const fastestFeat = routeData?.routes?.fastest_direct?.geojson;
      const coolestFeat = routeData?.routes?.coolest_direct?.geojson;
      const safeFeat = routeData?.routes?.safe_route?.geojson;

      map.getSource('fastest-route')?.setData(fastestFeat || { type: 'FeatureCollection', features: [] });
      map.getSource('coolest-route')?.setData(
        routeData?.selected_pitstops?.length && !routeData?.triage_override
          ? coolestFeat
          : { type: 'FeatureCollection', features: [] }
      );
      map.getSource('safe-route')?.setData(safeFeat || { type: 'FeatureCollection', features: [] });

      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];

      if (origin) {
        const startM = new maplibregl.Marker({ element: createBadgeEl('bg-sky-600', 'A', origin.label) })
          .setLngLat([origin.lon, origin.lat])
          .setPopup(new maplibregl.Popup({ offset: 14 }).setHTML(`<div class="text-xs font-semibold">Start: ${origin.label}</div>`))
          .addTo(map);
        markersRef.current.push(startM);
      }

      if (destination) {
        const endM = new maplibregl.Marker({ element: createBadgeEl('bg-indigo-600', 'B', destination.label) })
          .setLngLat([destination.lon, destination.lat])
          .setPopup(new maplibregl.Popup({ offset: 14 }).setHTML(`<div class="text-xs font-semibold">Destination: ${destination.label}</div>`))
          .addTo(map);
        markersRef.current.push(endM);
      }

      const breach = routeData?.routes?.fastest_direct?.breach_point;
      if (breach) {
        const warnEl = document.createElement('div');
        warnEl.className =
          'flex items-center justify-center rounded-full border-2 border-white bg-rose-600 text-white font-bold text-xs shadow-xl animate-pulse';
        warnEl.style.width = '30px';
        warnEl.style.height = '30px';
        warnEl.textContent = '!';
        const warnM = new maplibregl.Marker({ element: warnEl })
          .setLngLat([breach.lon, breach.lat])
          .setPopup(
            new maplibregl.Popup({ offset: 14 }).setHTML(
              `<div class="text-xs">
                <div class="font-bold text-rose-400">Clinical Heat-Exhaustion Breach</div>
                <div class="mt-0.5">Crosses ${breach.tcore_c}°C at meter ${Math.round(breach.distance_m)}</div>
                <div class="text-slate-400">${breach.street_name}</div>
              </div>`
            )
          )
          .addTo(map);
        markersRef.current.push(warnM);
      }

      const pitstops = routeData?.selected_pitstops || [];
      const isTriage = Boolean(routeData?.triage_override);
      pitstops.forEach((p, idx) => {
        const stopEl = document.createElement('div');
        stopEl.className = isTriage
          ? 'flex items-center justify-center rounded-full border-2 border-white bg-rose-500 text-white font-bold text-sm shadow-xl animate-pulse'
          : 'flex items-center justify-center rounded-full border-2 border-white bg-cyan-500 text-slate-950 font-bold text-sm shadow-xl';
        stopEl.style.width = '34px';
        stopEl.style.height = '34px';
        stopEl.textContent = isTriage ? '+' : '❄';
        const stopM = new maplibregl.Marker({ element: stopEl })
          .setLngLat([p.lon, p.lat])
          .setPopup(
            new maplibregl.Popup({ offset: 16 }).setHTML(
              `<div class="text-xs max-w-[220px]">
                <div class="font-bold ${isTriage ? 'text-rose-300' : 'text-cyan-300'}">${
                  isTriage ? 'Emergency Nearest AC / Medical Shelter' : `Mandatory 5-Min Cooling Stop #${idx + 1}`
                }</div>
                <div class="font-semibold text-white mt-0.5">${p.name}</div>
                <div class="text-slate-300">${p.category_label}</div>
                <div class="font-mono text-emerald-300 mt-1">Core Temp Recovery: -${Number(p.cooling_drop_c).toFixed(2)}°C</div>
                ${p.pitstop_rationale ? `<div class="mt-1 text-[10px] text-cyan-100/90 leading-snug">${p.pitstop_rationale}</div>` : ''}
              </div>`
            )
          )
          .addTo(map);
        markersRef.current.push(stopM);
      });

      const allCoords = [
        ...(fastestFeat?.geometry?.coordinates || []),
        ...(safeFeat?.geometry?.coordinates || []),
      ];
      if (allCoords.length > 1) {
        const bounds = new maplibregl.LngLatBounds(allCoords[0], allCoords[0]);
        for (const c of allCoords) bounds.extend(c);
        map.fitBounds(bounds, { padding: 68, maxZoom: 15.2, duration: 500 });
      }
    };

    if (map.isStyleLoaded()) applyRoutes();
    else map.once('style.load', applyRoutes);
  }, [routeData, origin, destination]);

  // Move live animated walker markers on every simState tick
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !simState) return;

    const ensureWalkers = () => {
      if (!walkerFastRef.current) {
        const els = createWalkerEl('fast');
        const marker = new maplibregl.Marker({ element: els.wrap, anchor: 'bottom' })
          .setLngLat([77.5865, 12.9315])
          .addTo(map);
        walkerFastRef.current = { marker, ...els };
      }
      if (!walkerSafeRef.current) {
        const els = createWalkerEl('safe');
        const marker = new maplibregl.Marker({ element: els.wrap, anchor: 'bottom' })
          .setLngLat([77.5865, 12.9315])
          .addTo(map);
        walkerSafeRef.current = { marker, ...els };
      }

      if (simState.fast?.lngLat) {
        const f = simState.fast;
        const wf = walkerFastRef.current;
        wf.marker.setLngLat(f.lngLat);
        wf.pill.textContent = f.breached
          ? `Direct: ${f.tcoreC.toFixed(1)}°C BREACH!`
          : `Direct: ${f.tcoreC.toFixed(1)}°C`;
        wf.pill.className = f.breached
          ? 'mb-1 whitespace-nowrap rounded-full border border-rose-400 bg-rose-950/95 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-200 shadow-lg animate-pulse'
          : 'mb-1 whitespace-nowrap rounded-full border border-rose-400/80 bg-slate-950/95 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-300 shadow-lg';
      }

      if (simState.safe?.lngLat) {
        const s = simState.safe;
        const ws = walkerSafeRef.current;
        ws.marker.setLngLat(s.lngLat);
        if (s.isCoolingStop) {
          ws.pill.textContent = `❄ Cooling 5m: ${s.tcoreC.toFixed(1)}°C`;
          ws.pill.className =
            'mb-1 whitespace-nowrap rounded-full border border-cyan-300 bg-cyan-950/95 px-2 py-0.5 font-mono text-[10px] font-bold text-cyan-200 shadow-lg animate-pulse';
          ws.dot.textContent = '❄';
          ws.dot.className =
            'flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-cyan-500 text-sm text-slate-950 font-bold shadow-xl ring-4 ring-cyan-400/50';
        } else {
          ws.pill.textContent = s.finished
            ? `Safe: ${s.tcoreC.toFixed(1)}°C ARRIVED`
            : `Safe: ${s.tcoreC.toFixed(1)}°C`;
          ws.pill.className =
            'mb-1 whitespace-nowrap rounded-full border border-emerald-400/80 bg-slate-950/95 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300 shadow-lg';
          ws.dot.textContent = '🚶';
          ws.dot.className =
            'flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-emerald-500 text-sm shadow-xl ring-4 ring-emerald-400/40';
        }
      }
    };

    if (map.isStyleLoaded()) ensureWalkers();
    else map.once('style.load', ensureWalkers);
  }, [simState]);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
      <div ref={containerRef} className="h-full w-full" aria-label="Interactive Bengaluru Thermal Routing Map" />

      {/* Floating Legend (compact on phones, expanded on sm+) */}
      <div className="pointer-events-none absolute top-2.5 left-2.5 flex max-w-[210px] flex-col gap-1 rounded-xl border border-slate-700/80 bg-slate-950/88 px-2.5 py-1.5 text-[10px] backdrop-blur-md sm:top-3 sm:left-3 sm:max-w-none sm:gap-1.5 sm:px-3 sm:py-2 sm:text-[11px]">
        <div className="flex items-center gap-2">
          <span className="inline-block h-1 w-4 rounded bg-emerald-400 sm:w-5" />
          <span className="font-medium text-emerald-200">Safe Pitstop Route</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-rose-500 sm:w-5" />
          <span className="text-rose-200">Fastest (Unmitigated)</span>
        </div>
        {routeData?.selected_pitstops?.length > 0 && (
          <div className="hidden items-center gap-2 sm:flex">
            <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-amber-400" />
            <span className="text-amber-200">Shade-Only Direct (Still Breaches)</span>
          </div>
        )}
        <div className="mt-0.5 hidden items-center gap-3 border-t border-slate-800 pt-1 text-[10px] text-slate-300 sm:flex">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-cyan-400" /> AC Pharmacy/Clinic
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-blue-500" /> Water Kiosk
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-lime-500" /> Park
          </span>
        </div>
      </div>

      {/* Live Walk Simulator Dock */}
      {routeData && (
        <div className="absolute right-2 bottom-2 left-2 flex flex-wrap items-center gap-2 rounded-xl border border-slate-700/90 bg-slate-950/92 px-2.5 py-2 shadow-2xl backdrop-blur-md sm:right-3 sm:bottom-3 sm:left-auto sm:min-w-[440px] sm:gap-3 sm:px-3">
          <button
            type="button"
            onClick={onTogglePlay}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold shadow transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300 ${
              simPlaying
                ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
            }`}
          >
            {simPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                Pause Walk
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {simTimeMin > 0.1 && simTimeMin < simMaxMin ? 'Resume Walk' : 'Start Walk'}
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onResetSim}
            aria-label="Reset walk simulation"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-slate-400"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset
          </button>

          <div className="flex min-w-[140px] flex-1 items-center gap-2">
            <label htmlFor="sim-scrubber" className="sr-only">
              Walk timeline
            </label>
            <input
              id="sim-scrubber"
              type="range"
              min="0"
              max={Math.max(1, simMaxMin)}
              step="0.2"
              value={simTimeMin}
              onChange={(e) => onScrubSim(parseFloat(e.target.value))}
              className="w-full cursor-pointer accent-emerald-400"
            />
            <span className="whitespace-nowrap font-mono text-[11px] text-slate-300">
              {simTimeMin.toFixed(1)}/{Math.round(simMaxMin)}m
            </span>
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5 font-mono text-[10px]">
            {[2, 5, 10].map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onChangeSpeed(spd)}
                className={`rounded px-1.5 py-0.5 font-semibold transition ${
                  simSpeed === spd ? 'bg-emerald-500/25 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-pressed={voiceEnabled}
            aria-label="Toggle voice and vibration pitstop alerts"
            onClick={onToggleVoice}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-semibold transition ${
              voiceEnabled
                ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }`}
          >
            {voiceEnabled ? <Volume2 className="h-3.5 w-3.5" aria-hidden="true" /> : <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        </div>
      )}
    </div>
  );
}
