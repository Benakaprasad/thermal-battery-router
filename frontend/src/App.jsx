import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  BarChart3,
  CheckCircle2,
  Download,
  Map as MapIcon,
  Pause,
  Play,
  Route,
  Server,
  SlidersHorizontal,
  Snowflake,
} from 'lucide-react';
import {
  calculateThermalRoute,
  deleteBackendCorridor,
  fetchFamilyAlerts,
  fetchMetadata,
  fetchPitstops,
  getApiBase,
  locateAndPredict,
  reportPitstopStatus,
  saveBackendCorridor,
  setApiBase,
} from './api/client';
import ControlPanel from './components/ControlPanel';
import CoreTempChart from './components/CoreTempChart';
import FamilyAlertDrawer from './components/FamilyAlertDrawer';
import ThermalMap from './components/ThermalMap';
import { getCurrentGpsPosition, speakAlert, triggerHapticAlert } from './utils/deviceFeatures';
import { buildCumulativeCoords, stateAtTime } from './utils/simulation';

const CUSTOM_PRESETS_STORAGE_KEY = 'thermal_battery_custom_presets_v1';

const MODE_BADGE = {
  direct_safe: {
    label: 'Direct Shaded Path Safe',
    classes: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200',
    icon: CheckCircle2,
  },
  coolest_direct_safe: {
    label: 'Coolest Direct Safe',
    classes: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200',
    icon: CheckCircle2,
  },
  pitstop_rescue: {
    label: '5-Min Pitstop Rescue Active',
    classes: 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200',
    icon: Snowflake,
  },
  double_pitstop_rescue: {
    label: 'Dual Pitstop Rescue Active',
    classes: 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200',
    icon: Snowflake,
  },
  thermal_desert_alert: {
    label: 'CRITICAL HEAT — Family Alert',
    classes: 'border-rose-500/60 bg-rose-500/20 text-rose-200',
    icon: AlertOctagon,
  },
  emergency_shelter_triage: {
    label: 'EMERGENCY TRIAGE — Shelter & Family Alert',
    classes: 'border-rose-500/80 bg-rose-500/25 text-rose-100',
    icon: AlertOctagon,
  },
};

function loadSavedPresets() {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [cityId, setCityId] = useState('bengaluru');
  const [metadata, setMetadata] = useState(null);
  const [pitstops, setPitstops] = useState(null);
  const [familyAlerts, setFamilyAlerts] = useState(null);
  const [customPresets, setCustomPresets] = useState(loadSavedPresets);

  const [selectedPresetId, setSelectedPresetId] = useState('jayanagar_hospital');
  const [origin, setOrigin] = useState({ lat: 12.9295, lon: 77.5801, label: 'Jayanagar Metro' });
  const [destination, setDestination] = useState({ lat: 12.9232, lon: 77.5926, label: 'BMTC Hospital' });

  const [profileId, setProfileId] = useState('elderly_cardiac');
  const [selectedMeds, setSelectedMeds] = useState(['beta_blockers', 'diuretics']);
  const [preDehydrated, setPreDehydrated] = useState(false);
  const [heartRateBpm, setHeartRateBpm] = useState(null);
  const [symptoms, setSymptoms] = useState([]);
  const [hourOfDay, setHourOfDay] = useState(14.5);
  const [heatwaveMode, setHeatwaveMode] = useState(true);
  const [pitstopMinutes, setPitstopMinutes] = useState(5);
  const [pickMode, setPickMode] = useState(null);
  const [gpsStatus, setGpsStatus] = useState('');
  const [familyName, setFamilyName] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('thermal_family_contact_v2') || '{}').familyName || '';
    } catch {
      return '';
    }
  });
  const [familyPhone, setFamilyPhone] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('thermal_family_contact_v2') || '{}').familyPhone || '';
    } catch {
      return '';
    }
  });
  const [patientPhone, setPatientPhone] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('thermal_family_contact_v2') || '{}').patientPhone || '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(
        'thermal_family_contact_v2',
        JSON.stringify({ familyName, familyPhone, patientPhone })
      );
    } catch {
      // ignore
    }
  }, [familyName, familyPhone, patientPhone]);

  const [reportedClosedIds, setReportedClosedIds] = useState([]);
  const [routeRefreshNonce, setRouteRefreshNonce] = useState(0);

  // Mobile responsive view tab ('map' | 'controls' | 'telemetry')
  const [mobileTab, setMobileTab] = useState('map');
  const [installPromptEvent, setInstallPromptEvent] = useState(null);
  const [showServerBar, setShowServerBar] = useState(false);
  const [serverUrlDraft, setServerUrlDraft] = useState(() => getApiBase());
  const [reloadNonce, setReloadNonce] = useState(0);

  const [routeData, setRouteData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Live walk simulation + voice/haptic alerts
  const [simPlaying, setSimPlaying] = useState(false);
  const [simTimeMin, setSimTimeMin] = useState(0);
  const [simSpeed, setSimSpeed] = useState(5);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const lastFrameRef = useRef(null);
  const alertedEventsRef = useRef({ breach: false, cooling: false });

  useEffect(() => {
    const handler = (e) => {
      e.preventDefault();
      setInstallPromptEvent(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleInstallApp = useCallback(async () => {
    if (!installPromptEvent) return;
    installPromptEvent.prompt();
    await installPromptEvent.userChoice;
    setInstallPromptEvent(null);
  }, [installPromptEvent]);

  // Load city metadata, pitstops & family alerts whenever cityId or server changes
  useEffect(() => {
    let active = true;
    Promise.all([fetchMetadata(cityId, 14.5, true), fetchPitstops(cityId), fetchFamilyAlerts(cityId)])
      .then(([meta, stops, alerts]) => {
        if (!active) return;
        setMetadata(meta);
        setPitstops(stops);
        setFamilyAlerts(alerts);
        setErrorMsg('');
        if (Array.isArray(meta.custom_corridors)) {
          setCustomPresets(meta.custom_corridors);
        }
        if (meta.presets?.length) {
          const p0 = meta.presets[0];
          setSelectedPresetId(p0.id);
          setOrigin(p0.origin);
          setDestination(p0.destination);
          setHourOfDay(p0.recommended_hour || 14.5);
        }
      })
      .catch((err) => {
        if (active) setErrorMsg(`Backend connection failed: ${err.message}`);
      });
    return () => {
      active = false;
    };
  }, [cityId, reloadNonce]);

  // Recalculate route when parameters change (aborting stale in-flight fetches)
  useEffect(() => {
    if (!origin || !destination) return;
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg('');

    calculateThermalRoute(
      {
        city_id: cityId,
        origin,
        destination,
        profile_id: profileId,
        medications: selectedMeds,
        pre_dehydrated: preDehydrated,
        heart_rate_bpm: heartRateBpm,
        symptoms,
        hour_of_day: hourOfDay,
        heatwave_mode: heatwaveMode,
        pitstop_minutes: pitstopMinutes,
        allow_live_fetch: true,
        family_name: familyName,
        family_phone: familyPhone,
        patient_phone: patientPhone,
      },
      controller.signal
    )
      .then((res) => {
        if (!active) return;
        setRouteData(res);
        if (res.live_area && res.pitstops_geojson) {
          setPitstops(res.pitstops_geojson);
        }
        setSimPlaying(false);
        setSimTimeMin(0);
        alertedEventsRef.current = { breach: false, cooling: false };
        if (res.family_alert) {
          fetchFamilyAlerts(res.city_id || cityId).then((w) => active && setFamilyAlerts(w)).catch(() => {});
        }
      })
      .catch((err) => {
        if (active && err.name !== 'AbortError') setErrorMsg(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    cityId,
    origin,
    destination,
    profileId,
    selectedMeds,
    preDehydrated,
    heartRateBpm,
    symptoms,
    hourOfDay,
    heatwaveMode,
    pitstopMinutes,
    familyName,
    familyPhone,
    patientPhone,
    routeRefreshNonce,
  ]);

  const fastCumCoords = useMemo(
    () => buildCumulativeCoords(routeData?.routes?.fastest_direct?.coords),
    [routeData]
  );
  const safeCumCoords = useMemo(
    () => buildCumulativeCoords(routeData?.routes?.safe_route?.coords),
    [routeData]
  );

  const simMaxMin = useMemo(() => {
    const fDur = routeData?.routes?.fastest_direct?.duration_min || 0;
    const sDur = routeData?.routes?.safe_route?.duration_min || 0;
    return Math.max(1, fDur, sDur);
  }, [routeData]);

  useEffect(() => {
    if (!simPlaying) {
      lastFrameRef.current = null;
      return;
    }

    let rafId;
    const tick = (now) => {
      if (lastFrameRef.current !== null) {
        const dtSec = Math.min(0.1, (now - lastFrameRef.current) / 1000);
        setSimTimeMin((prev) => {
          const next = prev + dtSec * simSpeed;
          if (next >= simMaxMin) {
            setSimPlaying(false);
            return simMaxMin;
          }
          return next;
        });
      }
      lastFrameRef.current = now;
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [simPlaying, simSpeed, simMaxMin]);

  const simState = useMemo(() => {
    if (!routeData) return null;
    const safeLimit = routeData.clinical_profile?.safe_tcore_c ?? 38.2;
    return {
      fast: stateAtTime(routeData.routes.fastest_direct, fastCumCoords, simTimeMin, safeLimit),
      safe: stateAtTime(routeData.routes.safe_route, safeCumCoords, simTimeMin, safeLimit),
    };
  }, [routeData, fastCumCoords, safeCumCoords, simTimeMin]);

  // Trigger voice & haptic feedback on key simulation events
  useEffect(() => {
    if (!simPlaying || !simState) return;
    if (simState.safe?.isCoolingStop && !alertedEventsRef.current.cooling) {
      alertedEventsRef.current.cooling = true;
      triggerHapticAlert(false);
      if (voiceEnabled) {
        speakAlert(
          `Cooling pitstop reached: ${simState.safe.pitstopName || 'AC shelter'}. Stop 5 minutes for hydration and cooling.`
        );
      }
    }
    if (simState.fast?.breached && !alertedEventsRef.current.breach) {
      alertedEventsRef.current.breach = true;
      triggerHapticAlert(true);
      if (voiceEnabled && !simState.safe?.isCoolingStop) {
        speakAlert('Warning: unmitigated direct route breached safe core temperature limit.');
      }
    }
  }, [simPlaying, simState, voiceEnabled]);

  // Mid-walk / mid-run watch HR & stress spike emergency auto-reroute from current GPS
  useEffect(() => {
    if (!heartRateBpm || !simState?.safe?.lngLat || simTimeMin <= 0.25 || routeData?.triage_override) return;
    const breachedStress = Boolean(routeData?.routes?.fastest_direct?.breached);
    const hrSevere = routeData?.clinical_profile?.hr_severe_bpm ?? (profileId === 'athlete_runner' ? 175 : 130);
    const hrStress = routeData?.clinical_profile?.hr_stress_bpm ?? (profileId === 'athlete_runner' ? 158 : 115);
    if (heartRateBpm >= hrSevere || (heartRateBpm >= hrStress && breachedStress)) {
      const [lon, lat] = simState.safe.lngLat;
      setSimPlaying(false);
      setOrigin({
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
        label: profileId === 'athlete_runner' ? 'Live Runner GPS' : 'Live Walker GPS',
      });
      setSelectedPresetId('custom');
      triggerHapticAlert(true);
      if (voiceEnabled) {
        const contactName = familyName.trim() || 'your family member';
        speakAlert(
          `Emergency heart rate ${heartRateBpm} beats per minute detected. Rerouting to nearest cooling shelter and notifying ${contactName}.`
        );
      }
    }
  }, [
    heartRateBpm,
    simTimeMin,
    simState,
    profileId,
    familyName,
    routeData?.clinical_profile?.hr_severe_bpm,
    routeData?.clinical_profile?.hr_stress_bpm,
    routeData?.triage_override,
    routeData?.routes?.fastest_direct?.breached,
    voiceEnabled,
  ]);

  const handleTogglePlay = useCallback(() => {
    setSimPlaying((prev) => {
      if (!prev && simTimeMin >= simMaxMin - 0.05) {
        setSimTimeMin(0);
        alertedEventsRef.current = { breach: false, cooling: false };
      }
      return !prev;
    });
  }, [simTimeMin, simMaxMin]);

  const handleResetSim = useCallback(() => {
    setSimPlaying(false);
    setSimTimeMin(0);
    alertedEventsRef.current = { breach: false, cooling: false };
  }, []);

  const handleScrubSim = useCallback((val) => {
    setSimPlaying(false);
    setSimTimeMin(val);
  }, []);

  const handleSelectPreset = useCallback((preset) => {
    setSelectedPresetId(preset.id);
    setOrigin(preset.origin);
    setDestination(preset.destination);
    if (preset.recommended_hour) setHourOfDay(preset.recommended_hour);
    setPickMode(null);
    setMobileTab('map');
  }, []);

  const handleUseGps = useCallback(async () => {
    setGpsStatus('Acquiring GPS & mapping nearby streets…');
    setErrorMsg('');
    try {
      const pos = await getCurrentGpsPosition();
      setGpsStatus(`GPS locked (±${pos.accuracy}m) · Fetching local streets & cooling stops…`);
      const located = await locateAndPredict({
        lat: pos.lat,
        lon: pos.lon,
        label: 'My GPS',
        hour_of_day: hourOfDay,
        heatwave_mode: heatwaveMode,
      });
      setOrigin(located.origin);
      setDestination(located.destination);
      if (located.pitstops) setPitstops(located.pitstops);
      if (located.city_id && !located.live_area) setCityId(located.city_id);
      setSelectedPresetId('custom');
      setPickMode(null);
      setGpsStatus(`GPS locked (±${pos.accuracy}m) · Auto-predicted: ${located.destination.label}`);
      setMobileTab('map');
    } catch (err) {
      setGpsStatus(err.message);
      setErrorMsg(err.message);
    }
  }, [hourOfDay, heatwaveMode]);

  const handleReportPitstop = useCallback(
    async (pitstop, status = 'unavailable', reason = 'Reported closed / water empty') => {
      if (!pitstop?.id) return;
      const targetCid = routeData?.city_id || cityId;
      try {
        await reportPitstopStatus(pitstop.id, {
          city_id: targetCid,
          status,
          reason,
        });
        setReportedClosedIds((prev) => [...new Set([...prev, pitstop.id])]);
        const updatedStops = await fetchPitstops(targetCid);
        setPitstops(updatedStops);
        setRouteRefreshNonce((n) => n + 1);
      } catch (err) {
        setErrorMsg(err.message);
      }
    },
    [cityId, routeData?.city_id]
  );

  const handleRestorePitstops = useCallback(async () => {
    const targetCid = routeData?.city_id || cityId;
    try {
      await Promise.all(
        reportedClosedIds.map((pid) =>
          reportPitstopStatus(pid, { city_id: targetCid, status: 'available' })
        )
      );
      setReportedClosedIds([]);
      const updatedStops = await fetchPitstops(targetCid);
      setPitstops(updatedStops);
      setRouteRefreshNonce((n) => n + 1);
    } catch (err) {
      setErrorMsg(err.message);
    }
  }, [reportedClosedIds, cityId, routeData?.city_id]);

  const handleSaveCustomPreset = useCallback(
    async (name) => {
      const subtitle = `Saved corridor (${origin.lat.toFixed(3)}, ${origin.lon.toFixed(3)} -> ${destination.lat.toFixed(3)}, ${destination.lon.toFixed(3)})`;
      try {
        const saved = await saveBackendCorridor({
          city_id: cityId,
          name,
          subtitle,
          origin,
          destination,
          recommended_hour: hourOfDay,
        });
        setCustomPresets((prev) => [saved, ...prev]);
        setSelectedPresetId(saved.id);
        return;
      } catch {
        // fallback to localStorage
      }
      const id = `custom_${Date.now()}`;
      const nextItem = {
        id,
        city_id: cityId,
        name,
        subtitle,
        origin,
        destination,
        recommended_hour: hourOfDay,
        isCustom: true,
      };
      setCustomPresets((prev) => {
        const updated = [nextItem, ...prev];
        try {
          localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(updated));
        } catch {
          // ignore
        }
        return updated;
      });
      setSelectedPresetId(id);
    },
    [cityId, origin, destination, hourOfDay]
  );

  const handleDeleteCustomPreset = useCallback(async (id) => {
    deleteBackendCorridor(id).catch(() => {});
    setCustomPresets((prev) => {
      const updated = prev.filter((p) => p.id !== id);
      try {
        localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // ignore
      }
      return updated;
    });
  }, []);

  const handleSwapPins = useCallback(() => {
    setOrigin(destination);
    setDestination(origin);
    setSelectedPresetId('custom');
  }, [origin, destination]);

  const handleSelectProfile = useCallback((prof) => {
    setProfileId(prof.id);
    setSelectedMeds(prof.default_medications || []);
  }, []);

  const handleToggleMed = useCallback((medId) => {
    setProfileId('elderly_cardiac');
    setSelectedMeds((prev) =>
      prev.includes(medId) ? prev.filter((id) => id !== medId) : [...prev, medId]
    );
  }, []);

  const handleToggleSymptom = useCallback((symId) => {
    setSymptoms((prev) =>
      prev.includes(symId) ? prev.filter((id) => id !== symId) : [...prev, symId]
    );
  }, []);

  const handleMapPick = useCallback((mode, coords) => {
    setSelectedPresetId('custom');
    if (mode === 'origin') setOrigin(coords);
    else if (mode === 'destination') setDestination(coords);
    setPickMode(null);
  }, []);

  const activeCityCenter = useMemo(() => {
    return metadata?.cities?.find((c) => c.id === cityId)?.center || null;
  }, [metadata, cityId]);

  const modeKey = routeData?.mode_used || 'direct_safe';
  const badge = MODE_BADGE[modeKey] || MODE_BADGE.direct_safe;
  const BadgeIcon = badge.icon;
  const safeRoute = routeData?.routes?.safe_route;
  const fastestRoute = routeData?.routes?.fastest_direct;

  return (
    <div className="flex min-h-dvh flex-col bg-slate-950 text-slate-100 lg:h-dvh lg:overflow-hidden">
      {/* Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800/90 bg-slate-950/95 px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-cyan-500 text-slate-950 shadow-lg shadow-emerald-500/20">
            <Activity className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold tracking-tight text-white sm:text-base">
              Thermal-Battery & Pitstop Router
            </h1>
            <p className="hidden text-[11px] text-slate-400 sm:block">
              Elderly Meds & Smartwatch Athlete Routing · Verified Pitstops · Closest Family Escalation
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-label="Configure backend API server URL"
            aria-expanded={showServerBar}
            onClick={() => setShowServerBar((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white"
          >
            <Server className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            <span className="hidden sm:inline">API</span>
          </button>
          {installPromptEvent && (
            <button
              type="button"
              onClick={handleInstallApp}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/60 bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-200 shadow transition hover:bg-cyan-500/25"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Install App
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setMobileTab('map');
              handleTogglePlay();
            }}
            disabled={!routeData}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold shadow transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300 ${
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
                Start Walk
              </>
            )}
          </button>

          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold sm:px-3 sm:text-xs ${badge.classes}`}>
            <BadgeIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{badge.label}</span>
          </span>

          {safeRoute && fastestRoute && (
            <div className="hidden items-center gap-3 rounded-full border border-slate-800 bg-slate-900 px-3 py-1 font-mono text-xs sm:flex">
              <span>
                <span className="text-slate-400">Peak T_core: </span>
                <span className="font-bold text-emerald-300">{safeRoute.peak_tcore_c.toFixed(1)}°C</span>
                {fastestRoute.breached && (
                  <span className="ml-1 text-rose-400 line-through">{fastestRoute.peak_tcore_c.toFixed(1)}°C</span>
                )}
              </span>
              <span className="text-slate-700">|</span>
              <span className="flex items-center gap-1 text-slate-200">
                <Route className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                {(safeRoute.distance_m / 1000).toFixed(2)} km · {Math.round(safeRoute.duration_min)} min
              </span>
            </div>
          )}
        </div>
      </header>

      {showServerBar && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setApiBase(serverUrlDraft);
            setShowServerBar(false);
            setReloadNonce((n) => n + 1);
          }}
          className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2 text-xs sm:px-4"
        >
          <label htmlFor="api-base-input" className="font-semibold text-slate-300">
            Backend API URL (for APK / Remote):
          </label>
          <input
            id="api-base-input"
            type="url"
            value={serverUrlDraft}
            onChange={(e) => setServerUrlDraft(e.target.value)}
            placeholder="http://192.168.1.109:8000 or https://your-api.onrender.com"
            className="min-w-[220px] flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-base text-slate-100 placeholder:text-slate-500 sm:text-xs"
          />
          <button
            type="submit"
            className="rounded-md bg-cyan-500 px-3 py-1 font-bold text-slate-950 hover:bg-cyan-400"
          >
            Connect
          </button>
          <button
            type="button"
            onClick={() => {
              setServerUrlDraft('');
              setApiBase('');
              setShowServerBar(false);
              setReloadNonce((n) => n + 1);
            }}
            className="rounded-md border border-slate-700 px-2.5 py-1 text-slate-300 hover:bg-slate-800"
          >
            Use Local Proxy
          </button>
        </form>
      )}

      {/* Mobile Quick Profile Strip */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/90 px-3 py-2 lg:hidden">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const p = metadata?.profiles?.find((x) => x.id === 'elderly_cardiac');
              if (p) handleSelectProfile(p);
            }}
            className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
              profileId === 'elderly_cardiac'
                ? 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/50'
                : 'bg-slate-800 text-slate-300'
            }`}
          >
            Elderly + Meds
          </button>
          <button
            type="button"
            onClick={() => {
              const p = metadata?.profiles?.find((x) => x.id === 'athlete_runner');
              if (p) handleSelectProfile(p);
            }}
            className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
              profileId === 'athlete_runner'
                ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/50'
                : 'bg-slate-800 text-slate-300'
            }`}
          >
            Athlete (Watch HR)
          </button>
        </div>
        {safeRoute && (
          <span className="font-mono text-xs font-bold text-emerald-300">
            {safeRoute.peak_tcore_c.toFixed(1)}°C · {(safeRoute.distance_m / 1000).toFixed(1)}km
          </span>
        )}
      </div>

      {/* Main Workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 pb-16 lg:grid-cols-[345px_1fr] lg:pb-0">
        <div className={`${mobileTab === 'controls' ? 'block' : 'hidden'} lg:block lg:min-h-0`}>
          <ControlPanel
            metadata={metadata}
            cityId={cityId}
            onChangeCity={(cid) => {
              setCityId(cid);
              setReportedClosedIds([]);
              setMobileTab('map');
            }}
            customPresets={customPresets}
            onSaveCustomPreset={handleSaveCustomPreset}
            onDeleteCustomPreset={handleDeleteCustomPreset}
            selectedPresetId={selectedPresetId}
            onSelectPreset={handleSelectPreset}
            onSwapPins={handleSwapPins}
            onUseGps={handleUseGps}
            gpsStatus={gpsStatus}
            profileId={profileId}
            onSelectProfile={handleSelectProfile}
            selectedMeds={selectedMeds}
            onToggleMed={handleToggleMed}
            preDehydrated={preDehydrated}
            onTogglePreDehydrated={setPreDehydrated}
            heartRateBpm={heartRateBpm}
            onChangeHeartRate={setHeartRateBpm}
            symptoms={symptoms}
            onToggleSymptom={handleToggleSymptom}
            hourOfDay={hourOfDay}
            onChangeHour={setHourOfDay}
            heatwaveMode={heatwaveMode}
            onToggleHeatwave={setHeatwaveMode}
            pitstopMinutes={pitstopMinutes}
            onChangePitstopMinutes={setPitstopMinutes}
            familyName={familyName}
            onChangeFamilyName={setFamilyName}
            familyPhone={familyPhone}
            onChangeFamilyPhone={setFamilyPhone}
            patientPhone={patientPhone}
            onChangePatientPhone={setPatientPhone}
            pickMode={pickMode}
            onChangePickMode={(m) => {
              setPickMode(m);
              if (m) setMobileTab('map');
            }}
            routeData={routeData}
            loading={loading}
          />
        </div>

        <main className={`${mobileTab === 'controls' ? 'hidden lg:flex' : 'flex'} min-h-0 flex-col gap-3 bg-slate-950 p-2.5 sm:p-3 lg:overflow-y-auto`}>
          {routeData?.emergency_warning && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500 bg-rose-600/20 px-3 py-2 text-xs font-semibold text-rose-100">
              <span className="min-w-[200px] flex-1">{routeData.emergency_warning}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {routeData?.family_alert?.family_phone && (
                  <a
                    href={`tel:${routeData.family_alert.family_phone}`}
                    className="rounded-md border border-amber-400/70 bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400"
                  >
                    Call {routeData.family_alert.family_member_name || 'Family'}
                  </a>
                )}
                <a
                  href="tel:108"
                  className="rounded-md bg-rose-500 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-400"
                >
                  Call 108
                </a>
              </div>
            </div>
          )}

          {!routeData?.emergency_warning && routeData?.travel_advisory && (
            <div role="status" className="rounded-lg border border-amber-500/50 bg-amber-500/15 px-3 py-2 text-xs text-amber-100">
              {routeData.travel_advisory}
            </div>
          )}

          {errorMsg && (
            <div role="alert" className="rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          {/* Map Viewport */}
          <div className={`${mobileTab === 'map' ? 'h-[62dvh] min-h-[340px]' : 'hidden'} lg:block lg:h-auto lg:min-h-[340px] lg:flex-1`}>
            <ThermalMap
              pitstopsGeoJson={pitstops}
              routeData={routeData}
              origin={origin}
              destination={destination}
              cityCenter={activeCityCenter}
              pickMode={pickMode}
              onChangePickMode={setPickMode}
              onMapPick={handleMapPick}
              onUseGps={handleUseGps}
              onSwapPins={handleSwapPins}
              gpsStatus={gpsStatus}
              routeLoading={loading}
              simState={simState}
              simPlaying={simPlaying}
              simTimeMin={simTimeMin}
              simMaxMin={simMaxMin}
              simSpeed={simSpeed}
              voiceEnabled={voiceEnabled}
              onToggleVoice={() => setVoiceEnabled((v) => !v)}
              onTogglePlay={handleTogglePlay}
              onResetSim={handleResetSim}
              onScrubSim={handleScrubSim}
              onChangeSpeed={setSimSpeed}
            />
          </div>

          {/* Bottom Telemetry & Closest Family Alert Dock */}
          <div className={`${mobileTab === 'telemetry' ? 'grid' : 'hidden'} min-h-[245px] grid-cols-1 gap-3 lg:grid xl:grid-cols-[1.25fr_1fr]`}>
            <CoreTempChart routeData={routeData} simState={simState} />
            <FamilyAlertDrawer
              routeData={routeData}
              familyAlerts={familyAlerts}
              cityId={routeData?.city_id || cityId}
              familyName={familyName}
              familyPhone={familyPhone}
              onRefreshFamilyAlerts={() =>
                fetchFamilyAlerts(routeData?.city_id || cityId).then(setFamilyAlerts).catch(() => {})
              }
              onReportPitstop={handleReportPitstop}
              reportedClosedIds={reportedClosedIds}
              onRestorePitstop={handleRestorePitstops}
            />
          </div>
        </main>
      </div>

      {/* Mobile Sticky Bottom Navigation */}
      <nav
        aria-label="Mobile sections"
        className="safe-bottom-bar fixed right-0 bottom-0 left-0 z-30 flex items-center justify-around border-t border-slate-800 bg-slate-950/95 pt-1.5 backdrop-blur-md lg:hidden"
      >
        <button
          type="button"
          onClick={() => setMobileTab('map')}
          aria-current={mobileTab === 'map' ? 'page' : undefined}
          className={`flex flex-1 flex-col items-center gap-0.5 py-1 text-[11px] font-semibold ${
            mobileTab === 'map' ? 'text-emerald-400' : 'text-slate-400'
          }`}
        >
          <MapIcon className="h-4 w-4" aria-hidden="true" />
          <span>Live Map</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('controls')}
          aria-current={mobileTab === 'controls' ? 'page' : undefined}
          className={`flex flex-1 flex-col items-center gap-0.5 py-1 text-[11px] font-semibold ${
            mobileTab === 'controls' ? 'text-emerald-400' : 'text-slate-400'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          <span>Meds & Paths</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('telemetry')}
          aria-current={mobileTab === 'telemetry' ? 'page' : undefined}
          className={`flex flex-1 flex-col items-center gap-0.5 py-1 text-[11px] font-semibold ${
            mobileTab === 'telemetry' ? 'text-emerald-400' : 'text-slate-400'
          }`}
        >
          <BarChart3 className="h-4 w-4" aria-hidden="true" />
          <span>T_core & Family</span>
        </button>
      </nav>
    </div>
  );
}
