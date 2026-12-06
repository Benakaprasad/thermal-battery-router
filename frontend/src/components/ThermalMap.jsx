import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  ArrowLeftRight,
  Crosshair,
  MapPin,
  Navigation,
  Pause,
  Play,
  RotateCcw,
  Search,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { geocodePlace } from '../api/client';
import { SOS_STATES } from '../emergency/sosEngine';
import { NAV_STATUS } from '../navigation/navEngine';
import NavigationOverlay from './NavigationOverlay';
import SosEmergencyOverlay from './SosEmergencyOverlay';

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

function createNavPuckEl() {
  const wrap = document.createElement('div');
  wrap.className = 'relative flex items-center justify-center';
  wrap.style.width = '40px';
  wrap.style.height = '40px';

  const halo = document.createElement('div');
  halo.className = 'absolute inset-0 rounded-full bg-sky-400/25 ring-2 ring-sky-400/70 animate-pulse';

  const arrow = document.createElement('div');
  arrow.className =
    'relative flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-sky-500 text-xs font-bold text-white shadow-xl transition-transform duration-200';
  arrow.innerHTML =
    '<svg viewBox="0 0 24 24" class="h-4 w-4 fill-current"><path d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z"/></svg>';

  wrap.appendChild(halo);
  wrap.appendChild(arrow);
  return { wrap, arrow };
}

export default function ThermalMap({
  pitstopsGeoJson,
  routeData,
  origin,
  destination,
  cityCenter,
  pickMode,
  onChangePickMode,
  onMapPick,
  onUseGps,
  onSwapPins,
  gpsStatus,
  routeLoading,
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
  navSnapshot,
  accessibilityMode,
  voiceConfig,
  voiceCommandListening,
  onStartLiveNav,
  onStartSimNav,
  onPauseResumeNav,
  onStopNav,
  onResumePitstopNav,
  onRepeatInstruction,
  sosSnapshot,
  sosVoiceListening,
  onConfirmSafeSos,
  onTriggerManualSos,
  onStartSosCheck,
  onDismissSosWarning,
  onResolveSosIncident,
  onFocusSosFacility,
  onRouteToSosFacility,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const mapReadyRef = useRef(false);
  const markersRef = useRef([]);
  const walkerFastRef = useRef(null);
  const walkerSafeRef = useRef(null);
  const navUserMarkerRef = useRef(null);
  const pickModeRef = useRef(pickMode);
  const onMapPickRef = useRef(onMapPick);
  const navActiveRef = useRef(false);
  const prevNavActiveRef = useRef(false);

  const [cameraFollow, setCameraFollow] = useState(true);
  const [showMobileLegend, setShowMobileLegend] = useState(false);
  const [startQuery, setStartQuery] = useState('');
  const [destQuery, setDestQuery] = useState('');
  const [activeSearchField, setActiveSearchField] = useState(null);
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    setStartQuery(origin?.label || '');
  }, [origin]);

  useEffect(() => {
    setDestQuery(destination?.label || '');
  }, [destination]);

  useEffect(() => {
    const q = activeSearchField === 'origin' ? startQuery : activeSearchField === 'destination' ? destQuery : '';
    if (!activeSearchField || q.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await geocodePlace(q.trim(), origin?.lat, origin?.lon);
        if (alive) setSearchResults(res.results || []);
      } catch {
        if (alive) setSearchResults([]);
      } finally {
        if (alive) setSearching(false);
      }
    }, 320);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [activeSearchField, startQuery, destQuery, origin?.lat, origin?.lon]);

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
            'line-width': 2.5,
            'line-dasharray': [2, 1.5],
            'line-opacity': 0.35,
          },
        });
      }

      if (!map.getSource('fastest-heat-segments')) {
        map.addSource('fastest-heat-segments', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'fastest-heat-segments-line',
          type: 'line',
          source: 'fastest-heat-segments',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'est_tmrt_c'], 45],
              36, '#fecaca',
              40, '#fca5a5',
              44, '#f87171',
              48, '#ef4444',
              52, '#dc2626',
              56, '#7f1d1d',
            ],
            'line-width': 4,
            'line-dasharray': [2, 1.5],
            'line-opacity': 0.92,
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
            'line-color': '#fb7185',
            'line-width': 3,
            'line-dasharray': [1.5, 1.5],
            'line-opacity': 0.7,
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
            'line-width': 10,
            'line-opacity': 0.42,
          },
        });
        map.addLayer({
          id: 'safe-route-line',
          type: 'line',
          source: 'safe-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#fca5a5',
            'line-width': 4,
            'line-opacity': 0.5,
          },
        });
      }

      if (!map.getSource('safe-heat-segments')) {
        map.addSource('safe-heat-segments', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'safe-heat-segments-line',
          type: 'line',
          source: 'safe-heat-segments',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'est_tmrt_c'], 42],
              36, '#fecaca',
              40, '#fca5a5',
              44, '#f87171',
              48, '#ef4444',
              52, '#dc2626',
              56, '#7f1d1d',
            ],
            'line-width': 5.5,
            'line-opacity': 0.98,
          },
        });
      }

      if (!map.getSource('nav-active-step')) {
        map.addSource('nav-active-step', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'nav-active-step-glow',
          type: 'line',
          source: 'nav-active-step',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#38bdf8',
            'line-width': 13,
            'line-opacity': 0.35,
          },
        });
        map.addLayer({
          id: 'nav-active-step-line',
          type: 'line',
          source: 'nav-active-step',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#38bdf8',
            'line-width': 6,
            'line-opacity': 0.98,
          },
        });
      }

      if (!map.getSource('nav-next-turn')) {
        map.addSource('nav-next-turn', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'nav-next-turn-circle',
          type: 'circle',
          source: 'nav-next-turn',
          paint: {
            'circle-radius': 8,
            'circle-color': '#facc15',
            'circle-stroke-width': 3,
            'circle-stroke-color': '#0f172a',
          },
        });
      }

      if (!map.getSource('sos-facilities')) {
        map.addSource('sos-facilities', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'sos-facilities-circle',
          type: 'circle',
          source: 'sos-facilities',
          paint: {
            'circle-radius': ['case', ['boolean', ['get', 'selected'], false], 12, 9],
            'circle-color': ['case', ['boolean', ['get', 'is_medical'], false], '#f43f5e', '#06b6d4'],
            'circle-stroke-width': 3,
            'circle-stroke-color': '#ffffff',
          },
        });
      }

      if (!map.getSource('sos-shared-pin')) {
        map.addSource('sos-shared-pin', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'sos-shared-pin-ring',
          type: 'circle',
          source: 'sos-shared-pin',
          paint: {
            'circle-radius': 16,
            'circle-color': '#f43f5e',
            'circle-opacity': 0.25,
            'circle-stroke-width': 2.5,
            'circle-stroke-color': '#fb7185',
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
          ? `<div class="mt-1 font-bold text-rose-400">UNAVAILABLE (${p.unavailable_reason || 'Reported'})</div>`
          : `<div class="font-mono text-emerald-300 mt-1">Cooling drop: -${Number(p.cooling_drop_c).toFixed(2)}°C</div>`;
      const seatNote = p.seating_label
        ? `<div class="text-[10px] text-cyan-200 mt-0.5">${p.seating_label}</div>`
        : '';
      new maplibregl.Popup({ offset: 12 })
        .setLngLat(feat.geometry.coordinates)
        .setHTML(
          `<div class="text-xs">
            <div class="font-bold text-cyan-300">${p.name}</div>
            <div class="text-slate-300 mt-0.5">${p.category_label}</div>
            ${seatNote}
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

    const handleLaneClick = (e) => {
      if (pickModeRef.current) return;
      try {
        if (map.getLayer('pitstops-circle') && map.queryRenderedFeatures(e.point, { layers: ['pitstops-circle'] }).length) {
          return;
        }
      } catch {
        // Ignore if layer is not yet initialized
      }
      const feat = e.features?.[0];
      if (!feat) return;
      const p = feat.properties || {};
      const tmrt = Number(p.est_tmrt_c ?? 0).toFixed(1);
      const shade = Number(p.shade_pct ?? 0);
      const laneTitle = p.role === 'fastest_direct' ? 'Fastest Direct Lane' : 'Safe Route Lane';
      const heatTone = Number(p.est_tmrt_c ?? 0) >= 50 ? 'text-rose-400' : 'text-amber-300';
      new maplibregl.Popup({ offset: 10 })
        .setLngLat(e.lngLat)
        .setHTML(
          `<div class="text-xs">
            <div class="font-bold text-slate-100">${p.street_name || 'Street segment'}</div>
            <div class="text-[10px] text-slate-400">${laneTitle}</div>
            <div class="mt-1 font-mono ${heatTone}">Est. T_mrt: ${tmrt}°C</div>
            <div class="text-[10px] text-emerald-300">Tree/Canopy Shade: ${shade}%</div>
          </div>`
        )
        .addTo(map);
    };

    map.on('click', 'safe-heat-segments-line', handleLaneClick);
    map.on('click', 'fastest-heat-segments-line', handleLaneClick);
    ['safe-heat-segments-line', 'fastest-heat-segments-line'].forEach((layerId) => {
      map.on('mouseenter', layerId, () => {
        if (!pickModeRef.current) map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', layerId, () => {
        map.getCanvas().style.cursor = pickModeRef.current ? 'crosshair' : '';
      });
    });

    map.on('dragstart', () => {
      if (navActiveRef.current) {
        setCameraFollow(false);
      }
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
      navUserMarkerRef.current?.marker?.remove();
      walkerFastRef.current = null;
      walkerSafeRef.current = null;
      navUserMarkerRef.current = null;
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
      const fastestHeat = routeData?.routes?.fastest_direct?.thermal_segments_geojson;
      const coolestFeat = routeData?.routes?.coolest_direct?.geojson;
      const safeFeat = routeData?.routes?.safe_route?.geojson;
      const safeHeat = routeData?.routes?.safe_route?.thermal_segments_geojson;

      map.getSource('fastest-route')?.setData(fastestFeat || { type: 'FeatureCollection', features: [] });
      map.getSource('fastest-heat-segments')?.setData(fastestHeat || { type: 'FeatureCollection', features: [] });
      map.getSource('coolest-route')?.setData(
        routeData?.selected_pitstops?.length && !routeData?.triage_override
          ? coolestFeat
          : { type: 'FeatureCollection', features: [] }
      );
      map.getSource('safe-route')?.setData(safeFeat || { type: 'FeatureCollection', features: [] });
      map.getSource('safe-heat-segments')?.setData(safeHeat || { type: 'FeatureCollection', features: [] });

      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];

      if (origin) {
        const startEl = createBadgeEl('bg-sky-600 cursor-grab active:cursor-grabbing', 'A', `${origin.label} (Drag to move)`);
        const startM = new maplibregl.Marker({ element: startEl, draggable: true })
          .setLngLat([origin.lon, origin.lat])
          .setPopup(
            new maplibregl.Popup({ offset: 14 }).setHTML(
              `<div class="text-xs font-semibold">Start: ${origin.label}<div class="text-[10px] font-normal text-slate-400">Drag pin A anywhere on street</div></div>`
            )
          )
          .addTo(map);
        startM.on('dragend', () => {
          const pos = startM.getLngLat();
          onMapPickRef.current?.('origin', {
            lat: Number(pos.lat.toFixed(6)),
            lon: Number(pos.lng.toFixed(6)),
            label: `Pinned (${pos.lat.toFixed(3)}, ${pos.lng.toFixed(3)})`,
          });
        });
        markersRef.current.push(startM);
      }

      if (destination) {
        const endEl = createBadgeEl('bg-indigo-600 cursor-grab active:cursor-grabbing', 'B', `${destination.label} (Drag to move)`);
        const endM = new maplibregl.Marker({ element: endEl, draggable: true })
          .setLngLat([destination.lon, destination.lat])
          .setPopup(
            new maplibregl.Popup({ offset: 14 }).setHTML(
              `<div class="text-xs font-semibold">Destination: ${destination.label}<div class="text-[10px] font-normal text-slate-400">Drag pin B anywhere on street</div></div>`
            )
          )
          .addTo(map);
        endM.on('dragend', () => {
          const pos = endM.getLngLat();
          onMapPickRef.current?.('destination', {
            lat: Number(pos.lat.toFixed(6)),
            lon: Number(pos.lng.toFixed(6)),
            label: `Pinned (${pos.lat.toFixed(3)}, ${pos.lng.toFixed(3)})`,
          });
        });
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
                <div class="font-bold ${isTriage ? 'text-rose-300' : 'text-cyan-300'}">${isTriage
                ? 'Emergency Nearest AC / Medical Shelter'
                : `Mandatory ${routeData?.stop_duration_min || 5}-Min Cooling Stop #${idx + 1}`
              }</div>
                <div class="font-semibold text-white mt-0.5">${p.name}</div>
                <div class="text-slate-300">${p.category_label}</div>
                ${p.seating_label ? `<div class="text-[10px] text-amber-200 mt-0.5">${p.seating_label}</div>` : ''}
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
      if (allCoords.length > 1 && !navActiveRef.current) {
        const bounds = new maplibregl.LngLatBounds(allCoords[0], allCoords[0]);
        for (const c of allCoords) bounds.extend(c);
        map.fitBounds(bounds, { padding: 68, maxZoom: 15.2, duration: 500 });
      }
    };

    if (map.isStyleLoaded()) applyRoutes();
    else map.once('style.load', applyRoutes);
  }, [routeData, origin, destination]);

  // Synchronize live Google Maps-style navigation layers, rotating user puck, and camera follow
  useEffect(() => {
    const map = mapRef.current;
    const isNavVisible = Boolean(navSnapshot && navSnapshot.status !== NAV_STATUS.IDLE);
    const isNavActive = Boolean(navSnapshot?.isActive);
    navActiveRef.current = isNavVisible;

    if (isNavActive && !prevNavActiveRef.current) {
      setCameraFollow(true);
    }
    prevNavActiveRef.current = isNavActive;

    if (!map) return;

    const applyNavOverlay = () => {
      const activeSrc = map.getSource('nav-active-step');
      if (activeSrc) {
        if (isNavVisible && navSnapshot?.activeStepGeometry?.length >= 2) {
          activeSrc.setData({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: {
                  type: 'LineString',
                  coordinates: navSnapshot.activeStepGeometry,
                },
                properties: { step_id: navSnapshot.activeStep?.step_id || '' },
              },
            ],
          });
        } else {
          activeSrc.setData({ type: 'FeatureCollection', features: [] });
        }
      }

      const nextTurnSrc = map.getSource('nav-next-turn');
      if (nextTurnSrc) {
        if (isNavVisible && navSnapshot?.nextTurnLocation) {
          nextTurnSrc.setData({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: {
                  type: 'Point',
                  coordinates: [navSnapshot.nextTurnLocation.lon, navSnapshot.nextTurnLocation.lat],
                },
                properties: {
                  maneuver_type: navSnapshot.nextManeuver?.maneuver_type || '',
                },
              },
            ],
          });
        } else {
          nextTurnSrc.setData({ type: 'FeatureCollection', features: [] });
        }
      }

      const pos =
        navSnapshot?.snappedLngLat ||
        (navSnapshot?.gpsLocation ? [navSnapshot.gpsLocation.lon, navSnapshot.gpsLocation.lat] : null);

      const showLiveGpsPuck = isNavVisible && navSnapshot?.mode === 'live' && pos;

      if (showLiveGpsPuck) {
        if (!navUserMarkerRef.current) {
          const els = createNavPuckEl();
          const marker = new maplibregl.Marker({ element: els.wrap, anchor: 'center' })
            .setLngLat(pos)
            .addTo(map);
          navUserMarkerRef.current = { marker, ...els };
        }
        navUserMarkerRef.current.marker.setLngLat(pos);
        navUserMarkerRef.current.arrow.style.transform = `rotate(${Math.round(navSnapshot.headingDeg || 0)}deg)`;
      } else if (navUserMarkerRef.current) {
        navUserMarkerRef.current.marker.remove();
        navUserMarkerRef.current = null;
      }

      if (isNavVisible && pos && cameraFollow && navSnapshot.status !== NAV_STATUS.PAUSED) {
        map.easeTo({
          center: pos,
          bearing: navSnapshot.accessibilityMode ? 0 : Math.round(navSnapshot.headingDeg || 0),
          pitch: 32,
          duration: 380,
        });
      }
    };

    if (map.isStyleLoaded()) applyNavOverlay();
    else map.once('style.load', applyNavOverlay);
  }, [navSnapshot, cameraFollow]);

  // Synchronize verified emergency facilities & shared SOS GPS location on the interactive map
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applySosLayers = () => {
      const facSrc = map.getSource('sos-facilities');
      const isEmergencyActive =
        sosSnapshot &&
        sosSnapshot.state !== SOS_STATES.NORMAL &&
        sosSnapshot.state !== SOS_STATES.INCIDENT_RESOLVED;

      if (facSrc) {
        const list = isEmergencyActive ? (sosSnapshot.nearbyFacilities || []) : [];
        facSrc.setData({
          type: 'FeatureCollection',
          features: list.map((f) => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
            properties: {
              id: f.id,
              name: f.name,
              is_medical: Boolean(f.is_medical),
              selected: sosSnapshot.selectedFacility?.id === f.id,
            },
          })),
        });
      }

      const pinSrc = map.getSource('sos-shared-pin');
      if (pinSrc) {
        if (isEmergencyActive && sosSnapshot.sharedLocation) {
          pinSrc.setData({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: {
                  type: 'Point',
                  coordinates: [sosSnapshot.sharedLocation.lon, sosSnapshot.sharedLocation.lat],
                },
                properties: {},
              },
            ],
          });
        } else {
          pinSrc.setData({ type: 'FeatureCollection', features: [] });
        }
      }

      if (sosSnapshot?.selectedFacility) {
        map.flyTo({
          center: [sosSnapshot.selectedFacility.lon, sosSnapshot.selectedFacility.lat],
          zoom: Math.max(map.getZoom(), 15.6),
          duration: 500,
        });
      }
    };

    if (map.isStyleLoaded()) applySosLayers();
    else map.once('style.load', applySosLayers);
  }, [sosSnapshot]);

  const handleRecenterCamera = () => {
    setCameraFollow(true);
    const map = mapRef.current;
    if (!map) return;
    const pos =
      navSnapshot?.snappedLngLat ||
      (navSnapshot?.gpsLocation ? [navSnapshot.gpsLocation.lon, navSnapshot.gpsLocation.lat] : null);
    if (pos) {
      map.easeTo({
        center: pos,
        zoom: Math.max(map.getZoom(), 16.8),
        bearing: navSnapshot?.accessibilityMode ? 0 : Math.round(navSnapshot?.headingDeg || 0),
        pitch: 32,
        duration: 450,
      });
    }
  };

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

      const fPos = simState.fast?.lngLat;
      const sPos = simState.safe?.lngLat;
      const walkersClose =
        fPos &&
        sPos &&
        Math.hypot((fPos[0] - sPos[0]) * 111000, (fPos[1] - sPos[1]) * 111000) < 75;

      if (fPos) {
        const f = simState.fast;
        const wf = walkerFastRef.current;
        wf.marker.setLngLat(fPos);
        wf.marker.setOffset(walkersClose ? [-20, -10] : [0, 0]);
        wf.marker.getElement().style.zIndex = walkersClose ? '19' : '20';
        wf.pill.style.transform = walkersClose ? 'translateY(-16px)' : '';
        wf.pill.textContent = f.breached
          ? `Direct: ${f.tcoreC.toFixed(1)}°C BREACH!`
          : `Direct: ${f.tcoreC.toFixed(1)}°C`;
        wf.pill.className = f.breached
          ? 'mb-1 whitespace-nowrap rounded-full border border-rose-400 bg-rose-950/95 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-200 shadow-lg animate-pulse'
          : 'mb-1 whitespace-nowrap rounded-full border border-rose-400/80 bg-slate-950/95 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-300 shadow-lg';
      }

      if (sPos) {
        const s = simState.safe;
        const ws = walkerSafeRef.current;
        ws.marker.setLngLat(sPos);
        ws.marker.setOffset(walkersClose ? [18, 0] : [0, 0]);
        ws.marker.getElement().style.zIndex = '22';
        if (s.isCoolingStop) {
          const remSec = Math.max(0, Math.round((s.coolingRemainingMin || 0) * 60));
          const remMinStr = `${Math.floor(remSec / 60)}:${String(remSec % 60).padStart(2, '0')}`;
          ws.pill.textContent = `❄ Cool ${remMinStr} · ${s.tcoreC.toFixed(1)}°C`;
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

  const handlePickSuggestion = (which, item) => {
    onMapPick?.(which, { lat: item.lat, lon: item.lon, label: item.label });
    setActiveSearchField(null);
    setSearchResults([]);
    mapRef.current?.flyTo({ center: [item.lon, item.lat], zoom: 14.5, duration: 500 });
  };

  const isNavVisible = Boolean(navSnapshot && navSnapshot.status !== NAV_STATUS.IDLE);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
      <div ref={containerRef} className="h-full w-full" aria-label="Interactive Thermal Routing Map" />

      {/* 30-Second Intelligent Thermal SOS Warning / Confirmation / Alert Panel (keeps map visible) */}
      <SosEmergencyOverlay
        sosSnapshot={sosSnapshot}
        voiceListening={sosVoiceListening}
        onConfirmSafe={onConfirmSafeSos}
        onTriggerManualSos={onTriggerManualSos}
        onStartCheck={onStartSosCheck}
        onDismissWarning={onDismissSosWarning}
        onResolveIncident={onResolveSosIncident}
        onFocusFacilityOnMap={onFocusSosFacility}
        onRouteToFacility={onRouteToSosFacility}
      />

      {/* Google Maps-Style Navigation Banner & Controls (never hides or replaces interactive map) */}
      {isNavVisible && (
        <NavigationOverlay
          navSnapshot={navSnapshot}
          cameraFollow={cameraFollow}
          simState={simState?.safe}
          simTimeMin={simTimeMin}
          simMaxMin={simMaxMin}
          simSpeed={simSpeed}
          onRecenter={handleRecenterCamera}
          onToggleMute={onToggleVoice}
          onPauseResume={onPauseResumeNav}
          onStop={onStopNav}
          onResumePitstop={onResumePitstopNav}
          onRepeatInstruction={onRepeatInstruction}
          onScrubSim={onScrubSim}
          onChangeSimSpeed={() => {
            const speeds = [0.25, 0.5, 1, 2, 5];
            const idx = speeds.indexOf(simSpeed);
            onChangeSpeed(speeds[(idx + 1) % speeds.length]);
          }}
        />
      )}

      {/* Always-accessible Immediate SOS Trigger when navigating (placed cleanly clear of HUD bottom bar) */}
      {isNavVisible &&
        (!sosSnapshot ||
          sosSnapshot.state === SOS_STATES.NORMAL ||
          sosSnapshot.state === SOS_STATES.INCIDENT_RESOLVED) && (
          <button
            type="button"
            onClick={onTriggerManualSos}
            aria-label="Send Immediate Thermal SOS Emergency Alert"
            className="absolute right-2.5 bottom-[148px] z-20 inline-flex items-center gap-1.5 rounded-full border-2 border-rose-300 bg-rose-600 px-3.5 py-2 text-xs font-black tracking-wide text-white shadow-xl hover:bg-rose-500 sm:right-3 sm:bottom-[104px]"
          >
            <span>SOS</span>
          </button>
        )}

      {/* Interactive Locate Me, Place Search & Pin Picker Bar (shown when not navigating) */}
      {!isNavVisible && (
      <div className="absolute top-2.5 right-12 left-2.5 z-10 max-w-[540px]">
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-700/90 bg-slate-950/92 p-1.5 shadow-2xl backdrop-blur-md">
          <button
            type="button"
            onClick={() => onUseGps?.()}
            title="Locate myself & auto-predict nearby route"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 shadow hover:bg-emerald-400"
          >
            <Crosshair className={`h-3.5 w-3.5 ${routeLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Locate Me</span>
          </button>

          {/* Start Input + Tap A */}
          <div className="relative flex min-w-[125px] flex-1 items-center rounded-lg border border-slate-700/80 bg-slate-900/90 px-2 py-1">
            <span className="mr-1.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-sky-600 font-mono text-[9px] font-bold text-white">
              A
            </span>
            <Search className="mr-1 h-3 w-3 shrink-0 text-slate-500" aria-hidden="true" />
            <input
              type="text"
              value={startQuery}
              onFocus={() => setActiveSearchField('origin')}
              onChange={(e) => {
                setStartQuery(e.target.value);
                setActiveSearchField('origin');
              }}
              placeholder="Search start or drag A"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => onChangePickMode?.(pickMode === 'origin' ? null : 'origin')}
              title="Tap on map to move Start (A)"
              className={`ml-1 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${pickMode === 'origin' ? 'bg-sky-500 text-slate-950' : 'text-sky-300 hover:bg-sky-500/20'
                }`}
            >
              <MapPin className="inline h-3 w-3" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            aria-label="Swap start and destination"
            onClick={() => onSwapPins?.()}
            className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:border-slate-500 hover:text-white"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {/* Dest Input + Tap B */}
          <div className="relative flex min-w-[125px] flex-1 items-center rounded-lg border border-slate-700/80 bg-slate-900/90 px-2 py-1">
            <span className="mr-1.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-600 font-mono text-[9px] font-bold text-white">
              B
            </span>
            <Search className="mr-1 h-3 w-3 shrink-0 text-slate-500" aria-hidden="true" />
            <input
              type="text"
              value={destQuery}
              onFocus={() => setActiveSearchField('destination')}
              onChange={(e) => {
                setDestQuery(e.target.value);
                setActiveSearchField('destination');
              }}
              placeholder="Search dest or drag B"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => onChangePickMode?.(pickMode === 'destination' ? null : 'destination')}
              title="Tap on map to move Destination (B)"
              className={`ml-1 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${pickMode === 'destination' ? 'bg-indigo-500 text-white' : 'text-indigo-300 hover:bg-indigo-500/20'
                }`}
            >
              <MapPin className="inline h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Autocomplete Dropdown */}
        {activeSearchField && (searching || searchResults.length > 0) && (
          <div className="mt-1 overflow-hidden rounded-xl border border-slate-700 bg-slate-950/95 shadow-2xl backdrop-blur-md">
            {searching && <div className="px-3 py-1.5 text-[11px] text-slate-400">Searching OpenStreetMap…</div>}
            {searchResults.map((item, idx) => (
              <button
                key={`${item.lat}-${item.lon}-${idx}`}
                type="button"
                onClick={() => handlePickSuggestion(activeSearchField, item)}
                className="flex w-full items-start gap-2 border-t border-slate-800/80 px-3 py-1.5 text-left hover:bg-slate-800/80 first:border-t-0"
              >
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-slate-100">{item.label}</div>
                  <div className="truncate text-[10px] text-slate-400">{item.full_name}</div>
                </div>
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setActiveSearchField(null);
                setSearchResults([]);
              }}
              className="w-full border-t border-slate-800 px-3 py-1 text-center text-[10px] text-slate-400 hover:text-slate-200"
            >
              Close
            </button>
          </div>
        )}

        {/* Active Mode / GPS Status Banner */}
        {(pickMode || gpsStatus) && (
          <div className="mt-1 inline-flex items-center gap-2 rounded-lg border border-sky-500/40 bg-slate-950/90 px-2.5 py-1 text-[10px] font-medium text-sky-200 backdrop-blur-md">
            {pickMode
              ? `Tap anywhere on the street map to place ${pickMode === 'origin' ? 'Start (A)' : 'Destination (B)'}`
              : gpsStatus}
          </div>
        )}
      </div>
      )}

      {/* Mobile Compact Heat Legend Pill (< sm screens) */}
      {!isNavVisible && (
        <div className="absolute top-[116px] left-2 z-10 sm:hidden">
          <button
            type="button"
            onClick={() => setShowMobileLegend((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/90 bg-slate-950/90 px-2.5 py-1 text-[10px] font-semibold text-rose-100 shadow-lg backdrop-blur-md"
          >
            <span className="inline-block h-2 w-4 rounded-full bg-gradient-to-r from-red-200 via-red-500 to-red-900 ring-1 ring-emerald-500/80" />
            <span>T_mrt Key</span>
          </button>
          {showMobileLegend && (
            <div className="mt-1.5 w-[210px] rounded-xl border border-slate-700/90 bg-slate-950/95 p-2.5 text-[10px] shadow-2xl backdrop-blur-md">
              <div className="mb-1 font-semibold text-slate-200">Radiant Heat Scale (Est. T_mrt)</div>
              <div className="h-1.5 w-full rounded-full bg-gradient-to-r from-red-200 via-red-500 to-red-900" />
              <div className="mt-0.5 flex justify-between font-mono text-[9px] text-slate-300">
                <span>36°C Shaded</span>
                <span>46°C</span>
                <span>56°C+</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2 border-t border-slate-800 pt-1 text-[9px] text-slate-300">
                <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-cyan-400" />AC</span>
                <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-blue-500" />Water</span>
                <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-lime-500" />Park</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Floating Legend (bottom-left above dock on sm+ so top picker and walk bar stay clear) */}
      {!isNavVisible && (
      <div className="pointer-events-none absolute bottom-[84px] left-3 hidden max-w-[250px] flex-col gap-1 rounded-xl border border-slate-700/80 bg-slate-950/88 px-3 py-2 text-[11px] backdrop-blur-md sm:flex">
        <div className="flex items-center gap-2">
          <span className="inline-block h-2 w-5 rounded-full bg-gradient-to-r from-red-200 via-red-500 to-red-900 ring-2 ring-emerald-500/70" />
          <span className="font-medium text-rose-100">Safe Route (Est. T_mrt)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-red-500" />
          <span className="text-rose-200">Fastest Direct (Est. T_mrt)</span>
        </div>
        <div className="mt-0.5 flex flex-col gap-0.5 border-t border-slate-800 pt-1">
          <div className="h-1.5 w-full rounded-full bg-gradient-to-r from-red-200 via-red-500 to-red-900" />
          <div className="flex justify-between text-[9px] font-mono text-slate-300">
            <span>36°C Shaded</span>
            <span>46°C</span>
            <span>56°C+ Hot</span>
          </div>
        </div>
        {routeData?.selected_pitstops?.length > 0 && !routeData?.triage_override && (
          <div className="flex items-center gap-2">
            <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-rose-400" />
            <span className="text-rose-200">Shade-Only Direct (Breaches)</span>
          </div>
        )}
        <div className="mt-0.5 flex items-center gap-2.5 border-t border-slate-800 pt-1 text-[10px] text-slate-300">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-cyan-400" /> AC
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-blue-500" /> Water
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-lime-500" /> Park
          </span>
          <span className="text-slate-400">· Drag A/B pins</span>
        </div>
      </div>
      )}

      {/* Bottom-Right Stack: SOS Pill sits cleanly above the Walk/Nav Launch Dock with zero overlap */}
      {!isNavVisible && (
        <div className="pointer-events-none absolute right-2 bottom-2 left-2 z-20 flex flex-col items-end gap-2 sm:right-3 sm:bottom-3 sm:left-auto">
          {(!sosSnapshot ||
            sosSnapshot.state === SOS_STATES.NORMAL ||
            sosSnapshot.state === SOS_STATES.INCIDENT_RESOLVED) && (
            <button
              type="button"
              onClick={onTriggerManualSos}
              aria-label="Send Immediate Thermal SOS Emergency Alert"
              className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border-2 border-rose-300 bg-rose-600 px-3.5 py-2 text-xs font-black tracking-wide text-white shadow-xl hover:bg-rose-500"
            >
              <span>SOS</span>
            </button>
          )}

          {routeData && (
            <div className="pointer-events-auto flex w-full flex-wrap items-center gap-2 rounded-xl border border-slate-700/90 bg-slate-950/92 px-2.5 py-2 shadow-2xl backdrop-blur-md sm:w-auto sm:min-w-[520px] sm:gap-2.5 sm:px-3">
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label="Start simulated Safest Route walk and voice directions"
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold shadow transition ${simPlaying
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
                {simTimeMin > 0.1 && simTimeMin < simMaxMin ? 'Resume Safe Walk' : 'Safe Route Nav'}
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onStartLiveNav}
            title="Outdoor real-GPS turn-by-turn navigation along Safest Route"
            aria-label="Start outdoor live phone GPS navigation along Safest Route"
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/60 bg-sky-500/20 px-2.5 py-1.5 text-xs font-bold text-sky-200 shadow transition hover:bg-sky-500/30"
          >
            <Navigation className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            Live GPS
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
            {[0.25, 0.5, 1, 2, 5].map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onChangeSpeed(spd)}
                className={`rounded px-1.5 py-0.5 font-semibold transition ${simSpeed === spd ? 'bg-emerald-500/25 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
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
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-semibold transition ${voiceEnabled
              ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
              : 'border-slate-700 bg-slate-900 text-slate-400'
              }`}
          >
            {voiceEnabled ? <Volume2 className="h-3.5 w-3.5" aria-hidden="true" /> : <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
