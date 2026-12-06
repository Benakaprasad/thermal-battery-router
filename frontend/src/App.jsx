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
  Volume2,
} from 'lucide-react';
import {
  calculateThermalRoute,
  deleteBackendCorridor,
  fetchEmergencyFacilities,
  fetchFamilyAlerts,
  fetchMetadata,
  fetchPitstops,
  getApiBase,
  locateAndPredict,
  reportPitstopStatus,
  saveBackendCorridor,
  setApiBase,
  triggerEmergencySos,
} from './api/client';
import ControlPanel from './components/ControlPanel';
import CoreTempChart from './components/CoreTempChart';
import FamilyAlertDrawer from './components/FamilyAlertDrawer';
import ThermalMap from './components/ThermalMap';
import { SOS_STATES, ThermalSosEngine } from './emergency/sosEngine';
import { NavigationEngine, NAV_STATUS } from './navigation/navEngine';
import {
  VOICE_PRIORITY,
  VoiceAnnouncementManager,
  listenForEmergencyResponse,
  listenForVoiceCommand,
} from './navigation/voiceManager';
import {
  getCurrentGpsPosition,
  triggerHapticAlert,
  watchGpsPosition,
} from './utils/deviceFeatures';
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
  const [hrReading, setHrReading] = useState(null);
  const [hrHistory, setHrHistory] = useState([]);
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
  const [showVoiceBar, setShowVoiceBar] = useState(false);
  const [serverUrlDraft, setServerUrlDraft] = useState(() => getApiBase());
  const [reloadNonce, setReloadNonce] = useState(0);

  const [routeData, setRouteData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Live walk simulation + voice/haptic alerts + turn-by-turn navigation
  const [simPlaying, setSimPlaying] = useState(false);
  const [simTimeMin, setSimTimeMin] = useState(0);
  const [simSpeed, setSimSpeed] = useState(0.25);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [accessibilityMode, setAccessibilityMode] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState(null);
  const [voiceCommandListening, setVoiceCommandListening] = useState(false);
  const [sosVoiceListening, setSosVoiceListening] = useState(false);
  const [navSnapshot, setNavSnapshot] = useState(null);
  const [sosSnapshot, setSosSnapshot] = useState(null);

  const lastFrameRef = useRef(null);
  const alertedEventsRef = useRef({ breach: false, cooling: false });
  const gpsWatchCleanupRef = useRef(null);
  const voiceRecCleanupRef = useRef(null);
  const sosVoiceRecCleanupRef = useRef(null);
  const reroutingRef = useRef(false);
  const voiceManagerRef = useRef(null);
  if (!voiceManagerRef.current) {
    voiceManagerRef.current = new VoiceAnnouncementManager({
      persistPrefs: true,
      muted: false,
      onStateUpdate: (st) => setVoiceStatus(st),
    });
  }
  const navEngineRef = useRef(null);
  if (!navEngineRef.current) {
    navEngineRef.current = new NavigationEngine({
      voiceManager: voiceManagerRef.current,
      hapticFn: (heavy) => triggerHapticAlert(heavy),
      onStateChange: (snap) => setNavSnapshot(snap),
    });
  }
  const sosEngineRef = useRef(null);
  if (!sosEngineRef.current) {
    sosEngineRef.current = new ThermalSosEngine({
      voiceManager: voiceManagerRef.current,
      dispatchSosFn: (payload) => triggerEmergencySos(payload),
      refreshLocationFn: () =>
        getCurrentGpsPosition().then((pos) => ({
          lat: pos.lat,
          lon: pos.lon,
          accuracy: pos.accuracy,
          label: 'Live GPS',
          timestamp: Date.now(),
        })),
      hapticFn: (heavy) => triggerHapticAlert(heavy),
      onStateChange: (snap) => setSosSnapshot(snap),
    });
    if (familyName || familyPhone) {
      sosEngineRef.current.updateSettings(
        {
          contactName: familyName || sosEngineRef.current.settings.contactName,
          contactPhone: familyPhone || sosEngineRef.current.settings.contactPhone,
        },
        { persist: false },
      );
    }
  }
  const latestRouteParamsRef = useRef({});
  latestRouteParamsRef.current = {
    cityId,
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
  };

  useEffect(() => {
    voiceManagerRef.current?.refreshDeviceVoices();
    setVoiceStatus(voiceManagerRef.current?.getStatus());
    setSosSnapshot(sosEngineRef.current?.getSnapshot());
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        sosEngineRef.current?.syncClock();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  useEffect(() => {
    voiceManagerRef.current?.setMuted(!voiceEnabled);
  }, [voiceEnabled]);

  useEffect(() => {
    const engine = navEngineRef.current;
    engine.onRerouteNeeded = async ({ fix }) => {
      const p = latestRouteParamsRef.current;
      if (reroutingRef.current || !p.destination || !fix) return;
      reroutingRef.current = true;
      try {
        const res = await calculateThermalRoute({
          city_id: p.cityId,
          origin: { lat: fix.lat, lon: fix.lon, label: 'Current GPS' },
          destination: p.destination,
          profile_id: p.profileId,
          medications: p.selectedMeds,
          pre_dehydrated: p.preDehydrated,
          heart_rate_bpm: p.heartRateBpm,
          symptoms: p.symptoms,
          hour_of_day: p.hourOfDay,
          heatwave_mode: p.heatwaveMode,
          pitstop_minutes: p.pitstopMinutes,
          allow_live_fetch: true,
          family_name: p.familyName,
          family_phone: p.familyPhone,
          patient_phone: p.patientPhone,
        });
        setRouteData(res);
        engine.setReroutedRoute(res, { fix });
      } catch (err) {
        setErrorMsg(`Reroute failed: ${err.message}`);
      } finally {
        reroutingRef.current = false;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      gpsWatchCleanupRef.current?.();
      voiceRecCleanupRef.current?.();
      sosVoiceRecCleanupRef.current?.();
      sosEngineRef.current?.destroy();
      voiceManagerRef.current?.stop({ includeEmergency: true });
    };
  }, []);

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
        const navSnap = navEngineRef.current?.getSnapshot();
        if (navSnap?.isActive) {
          const fix = navSnap.gpsLocation || {
            lat: res.origin_snapped?.lat ?? origin.lat,
            lon: res.origin_snapped?.lon ?? origin.lon,
          };
          navEngineRef.current.setReroutedRoute(res, { fix });
          if (res.triage_override) {
            navEngineRef.current.triggerThermalEmergencyAlert(
              res.emergency_warning || 'Emergency reroute active. Proceeding to nearest AC medical shelter.',
            );
          }
        }
        if (res.family_alert) {
          fetchFamilyAlerts(res.city_id || cityId).then((w) => active && setFamilyAlerts(w)).catch(() => { });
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

  // Trigger safest-path voice & haptic feedback on key simulation events (never speak direct-route voice)
  useEffect(() => {
    if (!simPlaying || !simState) return;
    if (simState.safe?.isCoolingStop && !alertedEventsRef.current.cooling) {
      alertedEventsRef.current.cooling = true;
      triggerHapticAlert(false);
      if (voiceEnabled && !navSnapshot?.isActive) {
        const stayMins = routeData?.stop_duration_min || 5;
        voiceManagerRef.current?.announce(
          `Cooling pitstop reached: ${simState.safe.pitstopName || 'AC shelter'}. Stop ${stayMins} minutes for hydration and cooling.`,
          {
            key: `sim-pitstop:${simState.safe.pitstopName || 'stop'}`,
            priority: VOICE_PRIORITY.HIGH,
            cooldownMs: 4000,
          },
        );
      }
    }
    if (simState.fast?.breached && !alertedEventsRef.current.breach) {
      alertedEventsRef.current.breach = true;
      triggerHapticAlert(true);
    }
  }, [simPlaying, simState, voiceEnabled, navSnapshot?.isActive, routeData?.stop_duration_min]);

  // Drive NavigationEngine fixes when in simulated navigation mode + check GPS timeout in live mode
  useEffect(() => {
    if (!navSnapshot?.isActive) return undefined;
    if (navSnapshot.mode === 'simulator' && simPlaying && simState?.safe?.lngLat) {
      const [lon, lat] = simState.safe.lngLat;
      navEngineRef.current?.updateGpsFix({
        lat,
        lon,
        accuracy: 5,
        speed: 1.4,
      });
    }
    return undefined;
  }, [navSnapshot?.isActive, navSnapshot?.mode, simPlaying, simState?.safe?.lngLat]);

  useEffect(() => {
    if (navSnapshot?.status === NAV_STATUS.AT_PITSTOP && navSnapshot?.mode === 'simulator') {
      setSimPlaying(false);
    }
  }, [navSnapshot?.status, navSnapshot?.mode]);

  useEffect(() => {
    if (!navSnapshot?.isActive || navSnapshot.mode !== 'live') return undefined;
    const id = setInterval(() => {
      navEngineRef.current?.checkGpsTimeout();
    }, 5000);
    return () => clearInterval(id);
  }, [navSnapshot?.isActive, navSnapshot?.mode]);

  const handleHeartRateChange = useCallback((bpm, meta = {}) => {
    if (bpm == null) {
      setHeartRateBpm(null);
      setHrReading(null);
      setHrHistory([]);
      return;
    }
    const reading = {
      bpm: Number(bpm),
      timestamp: Number(meta.timestamp ?? Date.now()),
      source: meta.source || 'manual_simulation',
      reliable: meta.reliable !== false && Number(bpm) >= 35 && Number(bpm) <= 230,
      sensorName: meta.sensorName || '',
    };
    setHeartRateBpm(reading.bpm);
    setHrReading(reading);
    setHrHistory((prev) => [...prev.slice(-11), reading]);
  }, []);

  // Continuously evaluate thermal risk + heart-rate trends + symptoms for 30s Thermal SOS
  useEffect(() => {
    const sos = sosEngineRef.current;
    if (!sos) return;
    const safeLimit = routeData?.clinical_profile?.safe_tcore_c ?? 38.2;
    const isActivelyWalking = Boolean(
      simPlaying || simTimeMin > 0.05 || navSnapshot?.isActive,
    );
    const hasSymptomTrigger = Array.isArray(symptoms) && symptoms.length > 0;
    const hrStressLimit =
      routeData?.clinical_profile?.hr_stress_bpm ??
      (profileId === 'athlete_runner' ? 158 : 115);
    const hasElevatedHr =
      hrReading?.bpm != null && Number(hrReading.bpm) >= hrStressLimit;

    // Only evaluate heat-stress emergency triggers once actively walking/navigating,
    // or when acute symptoms / elevated Watch HR are reported. Previewing pre-cached
    // hot corridors on the map stays unobscured so routes & cool pitstops remain visible.
    const shouldEvaluateThermalDistress =
      isActivelyWalking || hasSymptomTrigger || hasElevatedHr;

    const safeWalkerTcore = simState?.safe?.tcoreC ?? null;
    const safeRouteBreached = Boolean(
      safeWalkerTcore != null && safeWalkerTcore >= safeLimit,
    );
    const proxyTemp = shouldEvaluateThermalDistress ? safeWalkerTcore : null;

    const livePos =
      navSnapshot?.gpsLocation ||
      (simState?.safe?.lngLat
        ? { lat: simState.safe.lngLat[1], lon: simState.safe.lngLat[0], label: 'Simulated Walker GPS' }
        : origin
          ? { lat: origin.lat, lon: origin.lon, label: origin.label || 'Origin GPS' }
          : null);
    const coolStop = routeData?.selected_pitstops?.[0]
      ? { ...routeData.selected_pitstops[0], city_id: routeData?.city_id || cityId }
      : { city_id: routeData?.city_id || cityId };

    sos.evaluateConditions({
      estimatedProxyTempC: proxyTemp,
      safeCeilingC: safeLimit,
      ambientC: shouldEvaluateThermalDistress
        ? (routeData?.environment?.temperature_c ?? 32.0)
        : 30.0,
      routeBreached: shouldEvaluateThermalDistress ? safeRouteBreached : false,
      thermalDesert: Boolean(
        shouldEvaluateThermalDistress &&
          routeData?.thermal_desert &&
          (simTimeMin > 0.25 || navSnapshot?.isActive || hasSymptomTrigger || hasElevatedHr),
      ),
      profile: routeData?.clinical_profile || {
        profile_id: profileId,
        safe_tcore_c: safeLimit,
        hr_stress_bpm: profileId === 'athlete_runner' ? 158 : 115,
        hr_severe_bpm: profileId === 'athlete_runner' ? 175 : 130,
      },
      heartRateReading: hrReading,
      hrHistory,
      symptoms,
      currentGps: livePos,
      recommendedCoolStop: coolStop,
    });
  }, [
    routeData,
    simPlaying,
    simTimeMin,
    simState?.safe?.tcoreC,
    simState?.safe?.lngLat,
    navSnapshot?.isActive,
    navSnapshot?.gpsLocation,
    hrReading,
    hrHistory,
    symptoms,
    profileId,
    cityId,
    origin,
  ]);

  // Fetch verified emergency clinics & AC shelters when SOS warning or emergency is active
  useEffect(() => {
    const st = sosSnapshot?.state;
    if (
      st !== SOS_STATES.THERMAL_WARNING &&
      st !== SOS_STATES.AWAITING_CONFIRMATION &&
      st !== SOS_STATES.SOS_TRIGGERED &&
      st !== SOS_STATES.ALERT_SENDING &&
      st !== SOS_STATES.ALERT_SENT &&
      st !== SOS_STATES.ALERT_FAILED
    ) {
      return undefined;
    }
    const loc = sosSnapshot?.sharedLocation || sosSnapshot?.lastKnownLocation || origin;
    let active = true;
    fetchEmergencyFacilities({
      cityId: routeData?.city_id || cityId,
      lat: loc?.lat,
      lon: loc?.lon,
      limit: 5,
    })
      .then((res) => {
        if (active && Array.isArray(res?.facilities)) {
          sosEngineRef.current?.setNearbyFacilities(res.facilities);
        }
      })
      .catch(() => { });
    return () => {
      active = false;
    };
  }, [
    sosSnapshot?.state,
    routeData?.city_id,
    cityId,
    origin,
    sosSnapshot?.sharedLocation,
    sosSnapshot?.lastKnownLocation,
  ]);

  // Refresh Family Alert log immediately after any SOS escalation resolves
  useEffect(() => {
    const st = sosSnapshot?.state;
    if (st === SOS_STATES.ALERT_SENT || st === SOS_STATES.ALERT_FAILED) {
      fetchFamilyAlerts(routeData?.city_id || cityId).then(setFamilyAlerts).catch(() => { });
    }
  }, [sosSnapshot?.state, routeData?.city_id, cityId]);

  // Listen for voice confirmation ("I'm okay" / "Send SOS") while awaiting 30s response if Web Speech Recognition is supported
  useEffect(() => {
    if (sosSnapshot?.state !== SOS_STATES.AWAITING_CONFIRMATION) {
      sosVoiceRecCleanupRef.current?.();
      sosVoiceRecCleanupRef.current = null;
      setSosVoiceListening(false);
      return undefined;
    }
    const rec = listenForEmergencyResponse({
      lang: voiceStatus?.lang || 'en-IN',
      onResponse: (action) => {
        if (action === 'confirm_safe') sosEngineRef.current?.confirmSafe();
        else if (action === 'send_sos') sosEngineRef.current?.triggerManualSos('Voice-confirmed SOS emergency');
      },
    });
    if (rec.supported) {
      sosVoiceRecCleanupRef.current = rec.stop;
      setSosVoiceListening(true);
    } else {
      setSosVoiceListening(false);
    }
    return () => {
      rec.stop();
      sosVoiceRecCleanupRef.current = null;
      setSosVoiceListening(false);
    };
  }, [sosSnapshot?.state, voiceStatus?.lang]);

  // Mid-walk / mid-run emergency emergency auto-reroute from current live/simulated GPS along safest route
  useEffect(() => {
    const activeInRoute = simTimeMin > 0.25 || Boolean(navSnapshot?.isActive);
    if (!activeInRoute || routeData?.triage_override) return;

    const liveGps = navSnapshot?.gpsLocation;
    const simLngLat = simState?.safe?.lngLat;
    const curLat = liveGps?.lat ?? (simLngLat ? simLngLat[1] : null);
    const curLon = liveGps?.lon ?? (simLngLat ? simLngLat[0] : null);
    if (!Number.isFinite(curLat) || !Number.isFinite(curLon)) return;

    const breachedStress = Boolean(routeData?.routes?.fastest_direct?.breached);
    const safeCeiling = routeData?.clinical_profile?.safe_tcore_c ?? 38.2;
    const hrSevere = routeData?.clinical_profile?.hr_severe_bpm ?? (profileId === 'athlete_runner' ? 175 : 130);
    const hrStress = routeData?.clinical_profile?.hr_stress_bpm ?? (profileId === 'athlete_runner' ? 158 : 115);

    const hasAcuteSymptoms = symptoms.includes('dizziness') || symptoms.includes('stopped_sweating');
    const hrTriggered = Boolean(heartRateBpm && (heartRateBpm >= hrSevere || (heartRateBpm >= hrStress && breachedStress)));
    const safeTcoreBreached = Boolean(simState?.safe?.tcoreC != null && simState.safe.tcoreC >= safeCeiling);

    if (hrTriggered || hasAcuteSymptoms || safeTcoreBreached) {
      setSimPlaying(false);
      setOrigin({
        lat: Number(curLat.toFixed(6)),
        lon: Number(curLon.toFixed(6)),
        label: profileId === 'athlete_runner' ? 'Live Runner GPS' : 'Live Walker GPS',
      });
      setSelectedPresetId('custom');
      triggerHapticAlert(true);
      const contactName = familyName.trim() || 'your family member';
      const emergencySpeech = hrTriggered
        ? `Emergency heart rate ${heartRateBpm} beats per minute detected. Rerouting to nearest cooling shelter and notifying ${contactName}.`
        : hasAcuteSymptoms
          ? `Acute heat symptoms reported. Rerouting to nearest air-conditioned shelter and notifying ${contactName}.`
          : `Core temperature reached safe ceiling. Rerouting immediately to nearest cooling shelter.`;
      if (navSnapshot?.isActive) {
        navEngineRef.current?.triggerThermalEmergencyAlert(emergencySpeech);
      } else if (voiceEnabled) {
        voiceManagerRef.current?.announce(emergencySpeech, {
          key: 'triage:emergency-reroute',
          priority: VOICE_PRIORITY.CRITICAL,
          essentialEmergency: true,
          cooldownMs: 5000,
        });
      }
    }
  }, [
    heartRateBpm,
    symptoms,
    simTimeMin,
    simState?.safe?.lngLat,
    simState?.safe?.tcoreC,
    navSnapshot?.isActive,
    navSnapshot?.gpsLocation,
    profileId,
    familyName,
    routeData?.clinical_profile?.safe_tcore_c,
    routeData?.clinical_profile?.hr_severe_bpm,
    routeData?.clinical_profile?.hr_stress_bpm,
    routeData?.triage_override,
    routeData?.routes?.fastest_direct?.breached,
    voiceEnabled,
  ]);

  const handleTogglePlay = useCallback(() => {
    voiceManagerRef.current?.unlockAudio();
    if (!simPlaying && routeData) {
      const restarting = simTimeMin >= simMaxMin - 0.05 || simTimeMin <= 0.05;
      if (restarting) {
        setSimTimeMin(0);
        alertedEventsRef.current = { breach: false, cooling: false };
      }
      gpsWatchCleanupRef.current?.();
      gpsWatchCleanupRef.current = null;
      const engine = navEngineRef.current;
      const snap = engine?.getSnapshot();
      if (!snap?.isActive || restarting) {
        engine?.startNavigation(routeData, { accessibilityMode: true, mode: 'simulator' });
      } else if (snap.status === NAV_STATUS.AT_PITSTOP) {
        engine?.resumeFromPitstop();
      } else if (snap.status === NAV_STATUS.PAUSED) {
        engine?.resumeNavigation();
      }
      setSimPlaying(true);
      return;
    }

    if (simPlaying) {
      setSimPlaying(false);
      if (navEngineRef.current?.getSnapshot()?.mode === 'simulator') {
        navEngineRef.current?.pauseNavigation();
      }
    }
  }, [simPlaying, simTimeMin, simMaxMin, routeData]);

  const handleStopNav = useCallback(() => {
    gpsWatchCleanupRef.current?.();
    gpsWatchCleanupRef.current = null;
    setSimPlaying(false);
    navEngineRef.current?.stopNavigation();
  }, []);

  const handleStartLiveNav = useCallback(async () => {
    if (!routeData) return;
    voiceManagerRef.current?.unlockAudio();
    gpsWatchCleanupRef.current?.();
    gpsWatchCleanupRef.current = null;
    setSimPlaying(false);
    setMobileTab('map');

    const engine = navEngineRef.current;
    engine.startNavigation(routeData, { accessibilityMode: true, mode: 'live' });

    getCurrentGpsPosition()
      .then((pos) => engine.updateGpsFix(pos))
      .catch(() => { });

    const cleanup = await watchGpsPosition(
      (fix) => engine.updateGpsFix(fix),
      (errMsg) => setGpsStatus(errMsg),
    );
    gpsWatchCleanupRef.current = cleanup;
  }, [routeData]);

  const handleStartSimNav = useCallback(() => {
    if (!routeData) return;
    gpsWatchCleanupRef.current?.();
    gpsWatchCleanupRef.current = null;
    setSimTimeMin(0);
    alertedEventsRef.current = { breach: false, cooling: false };
    setMobileTab('map');
    navEngineRef.current?.startNavigation(routeData, { accessibilityMode, mode: 'simulator' });
    setSimPlaying(true);
  }, [routeData, accessibilityMode]);

  const handlePauseResumeNav = useCallback(() => {
    const engine = navEngineRef.current;
    const snap = engine?.getSnapshot();
    if (!snap) return;
    if (snap.status === NAV_STATUS.PAUSED) {
      engine.resumeNavigation();
      if (snap.mode === 'simulator') setSimPlaying(true);
    } else {
      engine.pauseNavigation();
      if (snap.mode === 'simulator') setSimPlaying(false);
    }
  }, []);

  const handleResumePitstopNav = useCallback(() => {
    const snap = navEngineRef.current?.resumeFromPitstop();
    if (snap?.mode === 'simulator') setSimPlaying(true);
  }, []);

  const handleToggleAccessibilityMode = useCallback(() => {
    setAccessibilityMode((prev) => {
      const next = !prev;
      navEngineRef.current?.setAccessibilityMode(next);
      return next;
    });
  }, []);

  const handleTriggerVoiceCommand = useCallback(() => {
    if (voiceRecCleanupRef.current) {
      voiceRecCleanupRef.current();
      voiceRecCleanupRef.current = null;
      setVoiceCommandListening(false);
      return;
    }
    setVoiceCommandListening(true);
    const session = listenForVoiceCommand({
      lang: voiceStatus?.lang || 'en-IN',
      onCommand: (cmd) => {
        if (cmd === 'repeat') navEngineRef.current?.repeatLastInstruction();
        else if (cmd === 'status') navEngineRef.current?.speakCurrentStatus();
        else if (cmd === 'pause') handlePauseResumeNav();
        else if (cmd === 'resume') handlePauseResumeNav();
        else if (cmd === 'mute') setVoiceEnabled(false);
        else if (cmd === 'unmute') setVoiceEnabled(true);
        else if (cmd === 'stop') handleStopNav();
      },
      onError: (err) => setGpsStatus(String(err)),
      onEnd: () => {
        voiceRecCleanupRef.current = null;
        setVoiceCommandListening(false);
      },
    });
    if (session.supported) {
      voiceRecCleanupRef.current = session.stop;
    } else {
      setVoiceCommandListening(false);
    }
  }, [voiceStatus?.lang, handlePauseResumeNav, handleStopNav]);

  const handleResetSim = useCallback(() => {
    setSimPlaying(false);
    setSimTimeMin(0);
    alertedEventsRef.current = { breach: false, cooling: false };
    if (navEngineRef.current?.getSnapshot()?.mode === 'simulator') {
      navEngineRef.current?.stopNavigation();
    }
  }, []);

  const handleScrubSim = useCallback((val) => {
    setSimPlaying(false);
    setSimTimeMin(val);
    const engine = navEngineRef.current;
    const snap = engine?.getSnapshot();
    if (snap?.isActive && snap.mode === 'simulator' && snap.status === NAV_STATUS.AT_PITSTOP) {
      engine.resumeFromPitstop();
    }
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
    deleteBackendCorridor(id).catch(() => { });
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
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-950/95 px-3 py-2 sm:px-4 sm:py-2.5">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-cyan-500 text-slate-950 shadow-lg shadow-emerald-500/20 sm:h-9 sm:w-9">
            <Activity className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-bold tracking-tight text-white sm:text-base">
              <span className="sm:hidden">ThermalRoute</span>
              <span className="hidden sm:inline">Thermal-Battery & Pitstop Router</span>
            </h1>
            <p className="hidden text-[11px] text-slate-400 sm:block">
              Elderly Meds & Smartwatch Athlete Routing · Verified Pitstops · Closest Family Escalation
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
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
          <button
            type="button"
            aria-label="Configure navigation voice settings and preview"
            aria-expanded={showVoiceBar}
            onClick={() => {
              voiceManagerRef.current?.refreshDeviceVoices();
              setShowVoiceBar((prev) => !prev);
            }}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
              showVoiceBar
                ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-white'
            }`}
          >
            <Volume2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span className="hidden sm:inline">Voice</span>
          </button>
          {installPromptEvent && (
            <button
              type="button"
              onClick={handleInstallApp}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/60 bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-200 shadow transition hover:bg-cyan-500/25"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Install App</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setMobileTab('map');
              handleTogglePlay();
            }}
            disabled={!routeData}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold shadow transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300 ${simPlaying
              ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
              : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
              }`}
          >
            {simPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Walk</span>
              </>
            )}
          </button>

          <span className={`hidden items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold sm:inline-flex ${badge.classes}`}>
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

      {showVoiceBar && (
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 bg-slate-900/95 px-3 py-2.5 text-xs sm:px-4">
          <label className="flex items-center gap-1.5 text-slate-300">
            <span className="font-semibold">Engine</span>
            <select
              value={voiceStatus?.provider || 'auto'}
              onChange={(e) => voiceManagerRef.current?.setConfig({ provider: e.target.value })}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100"
            >
              <option value="auto">Auto (Neural + Offline Fallback)</option>
              <option value="neural">Neural Voice Only</option>
              <option value="device">Offline Device Voice</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-slate-300">
            <span className="font-semibold">Language</span>
            <select
              value={voiceStatus?.lang || 'en-IN'}
              onChange={(e) => voiceManagerRef.current?.setConfig({ lang: e.target.value })}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100"
            >
              <option value="en-IN">English (India)</option>
              <option value="en-US">English (US)</option>
              <option value="en-GB">English (UK)</option>
            </select>
          </label>

          {voiceStatus?.provider !== 'device' && (
            <label className="flex items-center gap-1.5 text-slate-300">
              <span className="font-semibold">Neural Voice</span>
              <select
                value={voiceStatus?.neuralVoiceId || 'en-IN-NeerjaExpressiveNeural'}
                onChange={(e) => {
                  const nextId = e.target.value;
                  const found = (voiceStatus?.neuralVoices || []).find((v) => v.id === nextId);
                  voiceManagerRef.current?.setConfig({
                    neuralVoiceId: nextId,
                    lang: found?.locale || voiceStatus?.lang || 'en-IN',
                  });
                }}
                className="max-w-[230px] rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100"
              >
                {(voiceStatus?.neuralVoices || []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {(voiceStatus?.deviceVoices?.length > 0) && (
            <label className="flex items-center gap-1.5 text-slate-300">
              <span className="font-semibold">Offline / Device Voice</span>
              <select
                value={voiceStatus?.deviceVoiceURI || ''}
                onChange={(e) => voiceManagerRef.current?.setConfig({ deviceVoiceURI: e.target.value })}
                className="max-w-[220px] rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100"
              >
                <option value="">Auto Best Natural ({voiceStatus.deviceVoices[0]?.name})</option>
                {voiceStatus.deviceVoices.map((v) => (
                  <option key={v.uri} value={v.uri}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="flex items-center gap-2 text-slate-300">
            <span className="font-semibold">Speed ({Number(voiceStatus?.rate ?? 0.98).toFixed(2)}x)</span>
            <input
              type="range"
              min={0.8}
              max={1.2}
              step={0.02}
              value={voiceStatus?.rate ?? 0.98}
              onChange={(e) => voiceManagerRef.current?.setConfig({ rate: Number(e.target.value) })}
              className="w-20 accent-emerald-400"
            />
          </label>

          <button
            type="button"
            onClick={() => voiceManagerRef.current?.previewVoice()}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-3 py-1 font-bold text-slate-950 hover:bg-emerald-400"
          >
            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            Test Voice
          </button>

          <span className="ml-auto font-mono text-[11px] text-slate-400">
            {voiceStatus?.usingFallback ? 'Offline fallback active · ' : ''}
            {voiceStatus?.activeVoiceLabel || 'Neerja Neural'} · Saved
          </span>
        </div>
      )}

      {/* Mobile Quick Profile Strip + Compact Mode Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/90 px-3 py-2 lg:hidden">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const p = metadata?.profiles?.find((x) => x.id === 'elderly_cardiac');
              if (p) handleSelectProfile(p);
            }}
            className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${profileId === 'elderly_cardiac'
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
            className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${profileId === 'athlete_runner'
              ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/50'
              : 'bg-slate-800 text-slate-300'
              }`}
          >
            Athlete (Watch)
          </button>
        </div>
        <div className="flex items-center gap-2">
          {safeRoute && (
            <span className="font-mono text-xs font-bold text-emerald-300">
              {safeRoute.peak_tcore_c.toFixed(1)}°C · {(safeRoute.distance_m / 1000).toFixed(1)}km
            </span>
          )}
          <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold sm:hidden ${badge.classes}`}>
            <BadgeIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
          </span>
        </div>
      </div>

      {/* Main Workspace */}
      <div className="flex min-h-0 flex-1 flex-col pb-16 lg:grid lg:grid-cols-[345px_1fr] lg:pb-0">
        <div className={`${mobileTab === 'controls' ? 'flex-1 overflow-y-auto' : 'hidden'} lg:block lg:min-h-0`}>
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
            onChangeHeartRate={handleHeartRateChange}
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
            sosSettings={sosSnapshot?.settings}
            sosContactValid={sosSnapshot?.contactValid}
            onUpdateSosSettings={(patch) => sosEngineRef.current?.updateSettings(patch)}
            pickMode={pickMode}
            onChangePickMode={(m) => {
              setPickMode(m);
              if (m) setMobileTab('map');
            }}
            routeData={routeData}
            loading={loading}
          />
        </div>

        <main className={`${mobileTab === 'controls' ? 'hidden lg:flex' : 'flex'} min-h-0 flex-1 flex-col gap-2.5 bg-slate-950 p-2 sm:gap-3 sm:p-3 lg:overflow-y-auto`}>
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

          {/* Map Viewport: full remaining screen height on mobile phones! */}
          <div className={`${mobileTab === 'map' ? 'min-h-[420px] flex-1' : 'hidden'} lg:block lg:h-auto lg:min-h-[340px] lg:flex-1`}>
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
              navSnapshot={navSnapshot}
              accessibilityMode={accessibilityMode}
              onStartLiveNav={handleStartLiveNav}
              onStartSimNav={handleStartSimNav}
              onPauseResumeNav={handlePauseResumeNav}
              onStopNav={handleStopNav}
              onResumePitstopNav={handleResumePitstopNav}
              onRepeatInstruction={() => navEngineRef.current?.repeatLastInstruction()}
              sosSnapshot={sosSnapshot}
              sosVoiceListening={sosVoiceListening}
              onConfirmSafeSos={() => sosEngineRef.current?.confirmSafe()}
              onTriggerManualSos={() => {
                voiceManagerRef.current?.unlockAudio();
                sosEngineRef.current?.triggerManualSos();
              }}
              onStartSosCheck={() => {
                voiceManagerRef.current?.unlockAudio();
                sosEngineRef.current?.startConfirmation('User initiated safety check');
              }}
              onDismissSosWarning={() => sosEngineRef.current?.dismissWarning()}
              onResolveSosIncident={() => sosEngineRef.current?.resolveIncident()}
              onFocusSosFacility={(fac) => sosEngineRef.current?.selectFacility(fac)}
              onRouteToSosFacility={(fac) => {
                sosEngineRef.current?.selectFacility(fac);
                setSelectedPresetId('custom');
                setDestination({ lat: fac.lat, lon: fac.lon, label: fac.name });
                setMobileTab('map');
              }}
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
                fetchFamilyAlerts(routeData?.city_id || cityId).then(setFamilyAlerts).catch(() => { })
              }
              onReportPitstop={handleReportPitstop}
              reportedClosedIds={reportedClosedIds}
              onRestorePitstop={handleRestorePitstops}
              activeNavStepId={navSnapshot?.activeStep?.step_id || navSnapshot?.nextManeuver?.step_id}
            />
          </div>
        </main>
      </div>

      {/* Mobile Sticky Bottom Navigation */}
      <nav
        aria-label="Mobile sections"
        className="safe-bottom-bar fixed right-0 bottom-0 left-0 z-30 flex items-center justify-around border-t border-slate-800 bg-slate-950/96 pt-1.5 backdrop-blur-md lg:hidden"
      >
        <button
          type="button"
          onClick={() => setMobileTab('map')}
          aria-current={mobileTab === 'map' ? 'page' : undefined}
          className={`flex flex-1 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-semibold transition ${mobileTab === 'map' ? 'bg-emerald-500/12 text-emerald-400' : 'text-slate-400'
            }`}
        >
          <MapIcon className="h-4 w-4" aria-hidden="true" />
          <span>Live Map</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('controls')}
          aria-current={mobileTab === 'controls' ? 'page' : undefined}
          className={`flex flex-1 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-semibold transition ${mobileTab === 'controls' ? 'bg-emerald-500/12 text-emerald-400' : 'text-slate-400'
            }`}
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          <span>Meds & Profile</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('telemetry')}
          aria-current={mobileTab === 'telemetry' ? 'page' : undefined}
          className={`flex flex-1 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-semibold transition ${mobileTab === 'telemetry' ? 'bg-emerald-500/12 text-emerald-400' : 'text-slate-400'
            }`}
        >
          <BarChart3 className="h-4 w-4" aria-hidden="true" />
          <span>Temp & Family</span>
        </button>
      </nav>
    </div>
  );
}
