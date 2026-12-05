import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  Bluetooth,
  BookmarkPlus,
  Clock,
  Crosshair,
  Flame,
  Globe2,
  HeartPulse,
  MapPin,
  Navigation,
  Pill,
  ShieldAlert,
  ThermometerSun,
  Trash2,
} from 'lucide-react';
import { connectBleHeartRate } from '../utils/deviceFeatures';

function formatHour(hourFloat) {
  const hrs = Math.floor(hourFloat);
  const mins = Math.round((hourFloat - hrs) * 60);
  const suffix = hrs >= 12 ? 'PM' : 'AM';
  const displayHr = hrs > 12 ? hrs - 12 : hrs === 0 ? 12 : hrs;
  return `${displayHr}:${mins === 0 ? '00' : String(mins).padStart(2, '0')} ${suffix}`;
}

const SYMPTOMS = [
  { id: 'dizziness', label: 'Dizziness / Lightheaded' },
  { id: 'stopped_sweating', label: 'Stopped Sweating (Dry Skin)' },
];

export default function ControlPanel({
  metadata,
  cityId,
  onChangeCity,
  customPresets,
  onSaveCustomPreset,
  onDeleteCustomPreset,
  selectedPresetId,
  onSelectPreset,
  onSwapPins,
  onUseGps,
  gpsStatus,
  profileId,
  onSelectProfile,
  selectedMeds,
  onToggleMed,
  preDehydrated,
  onTogglePreDehydrated,
  heartRateBpm,
  onChangeHeartRate,
  symptoms,
  onToggleSymptom,
  hourOfDay,
  onChangeHour,
  heatwaveMode,
  onToggleHeatwave,
  pitstopMinutes,
  onChangePitstopMinutes,
  familyName,
  onChangeFamilyName,
  familyPhone,
  onChangeFamilyPhone,
  patientPhone,
  onChangePatientPhone,
  sosSettings,
  onUpdateSosSettings,
  sosContactValid,
  pickMode,
  onChangePickMode,
  routeData,
  loading,
}) {
  const [newPathName, setNewPathName] = useState('');
  const [showSaveBox, setShowSaveBox] = useState(false);
  const [bleStatus, setBleStatus] = useState('');
  const [bleConnected, setBleConnected] = useState(false);
  const bleDisconnectRef = useRef(null);

  useEffect(() => {
    return () => {
      bleDisconnectRef.current?.();
    };
  }, []);

  const cities = metadata?.cities || [];
  const profiles = metadata?.profiles || [];
  const medications = metadata?.medications || [];
  const builtInPresets = metadata?.presets || [];
  const allPresets = [...builtInPresets, ...(customPresets || [])];
  const env = routeData?.environment || metadata?.environment;
  const clinical = routeData?.clinical_profile;

  const handleSaveSubmit = (e) => {
    e.preventDefault();
    const trimmed = newPathName.trim();
    if (!trimmed) return;
    onSaveCustomPreset(trimmed);
    setNewPathName('');
    setShowSaveBox(false);
  };

  const handleBleConnect = async (allowAllDevices = false) => {
    if (bleConnected && bleDisconnectRef.current) {
      await bleDisconnectRef.current();
      bleDisconnectRef.current = null;
      setBleConnected(false);
      return;
    }
    try {
      const disconnect = await connectBleHeartRate({
        allowAllDevices,
        onBpm: (bpm, meta) =>
          onChangeHeartRate(
            bpm,
            meta || { source: 'ble_sensor', timestamp: Date.now(), reliable: true },
          ),
        onStatus: (msg) => setBleStatus(msg),
        onDisconnect: () => {
          bleDisconnectRef.current = null;
          setBleConnected(false);
        },
      });
      bleDisconnectRef.current = disconnect;
      setBleConnected(true);
    } catch (err) {
      setBleConnected(false);
      setBleStatus(err.message);
    }
  };

  return (
    <aside
      aria-label="Clinical and Environmental Controls"
      className="flex h-full flex-col gap-3.5 overflow-x-hidden overflow-y-auto border-r border-slate-800/80 bg-slate-900/90 p-3.5 sm:gap-4 sm:p-4"
    >
      {/* Collapsible City & Preset Routes so Clinical Profile & SOS stay fast to reach on mobile */}
      <details open className="group rounded-xl border border-slate-800/80 bg-slate-950/40 p-3">
        <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold tracking-wider text-slate-300 uppercase">
          <span className="flex items-center gap-1.5">
            <Globe2 className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            City & Route Corridors
          </span>
          <span className="font-mono text-[10px] font-normal text-slate-400 group-open:hidden">Expand</span>
        </summary>
        <div className="mt-2.5 space-y-3">
          {cities.length > 0 && (
            <section aria-labelledby="city-heading">
              <h2 id="city-heading" className="sr-only">
                Heatwave City Zone
              </h2>
              <div className="grid grid-cols-2 gap-1.5">
                {cities.map((c) => {
                  const active = cityId === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => onChangeCity(c.id)}
                      className={`rounded-lg border px-2.5 py-1.5 text-left text-xs font-semibold transition ${
                        active
                          ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100'
                          : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {c.id === 'bengaluru' ? 'Bengaluru' : 'Ahmedabad (43°C)'}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section aria-labelledby="presets-heading">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 id="presets-heading" className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                <Navigation className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                Corridors
              </h2>
              <button
                type="button"
                onClick={() => setShowSaveBox((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950/70 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:border-emerald-500/50 hover:bg-emerald-500/10 focus-visible:outline-2 focus-visible:outline-emerald-400"
              >
                <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Save Pin Path
              </button>
            </div>

        {showSaveBox && (
          <form onSubmit={handleSaveSubmit} className="mb-2.5 flex gap-1.5 rounded-lg border border-emerald-500/40 bg-slate-950/80 p-2">
            <label htmlFor="custom-path-name" className="sr-only">
              Custom corridor name
            </label>
            <input
              id="custom-path-name"
              type="text"
              value={newPathName}
              onChange={(e) => setNewPathName(e.target.value)}
              placeholder="e.g. Home -> Jayanagar Clinic"
              maxLength={40}
              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-base text-slate-100 placeholder:text-slate-500 sm:text-xs focus-visible:outline-2 focus-visible:outline-emerald-400"
              required
            />
            <button
              type="submit"
              className="rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
            >
              Add
            </button>
          </form>
        )}

        <div className="grid gap-1.5">
          {allPresets.map((preset) => {
            const active = selectedPresetId === preset.id;
            return (
              <div key={preset.id} className="flex items-stretch gap-1">
                <button
                  type="button"
                  onClick={() => onSelectPreset(preset)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                    active
                      ? 'border-emerald-500/70 bg-emerald-500/12 text-slate-50 shadow-sm'
                      : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span>{preset.name}</span>
                    {preset.isCustom && (
                      <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[9px] font-bold text-cyan-300 uppercase">
                        Custom
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug text-slate-400">{preset.subtitle}</div>
                </button>
                {preset.isCustom && (
                  <button
                    type="button"
                    aria-label={`Delete custom path ${preset.name}`}
                    onClick={() => onDeleteCustomPreset(preset.id)}
                    className="flex items-center justify-center rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Interactive Map Pin Placement + Live GPS */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onUseGps}
            className="flex items-center justify-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/20"
          >
            <Crosshair className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            My GPS
          </button>
          <button
            type="button"
            aria-pressed={pickMode === 'origin'}
            onClick={() => onChangePickMode(pickMode === 'origin' ? null : 'origin')}
            className={`flex min-w-[92px] flex-1 items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 ${
              pickMode === 'origin'
                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                : 'border-slate-700/80 bg-slate-950/60 text-slate-300 hover:border-slate-600'
            }`}
          >
            <MapPin className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            {pickMode === 'origin' ? 'Tap Map…' : 'Start Pin'}
          </button>
          <button
            type="button"
            aria-pressed={pickMode === 'destination'}
            onClick={() => onChangePickMode(pickMode === 'destination' ? null : 'destination')}
            className={`flex min-w-[92px] flex-1 items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 ${
              pickMode === 'destination'
                ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                : 'border-slate-700/80 bg-slate-950/60 text-slate-300 hover:border-slate-600'
            }`}
          >
            <MapPin className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
            {pickMode === 'destination' ? 'Tap Map…' : 'End Pin'}
          </button>
          <button
            type="button"
            aria-label="Swap start and destination"
            onClick={onSwapPins}
            className="flex items-center justify-center rounded-md border border-slate-700/80 bg-slate-950/60 px-2 py-1.5 text-xs text-slate-300 hover:border-slate-500 hover:text-white"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        {gpsStatus && (
          <p className="mt-1.5 text-[11px] text-amber-300">{gpsStatus}</p>
        )}
          </section>
        </div>
      </details>

      {/* Clinical Profile & Medications */}
      <form onSubmit={(e) => e.preventDefault()} className="flex flex-col gap-4">
        <fieldset className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
          <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wider text-slate-300 uppercase">
            <Activity className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
            Candidate Profile
          </legend>
          <div className="mt-1.5 grid gap-1.5">
            {profiles.map((prof) => {
              const id = `profile-${prof.id}`;
              const checked = profileId === prof.id;
              return (
                <label
                  key={prof.id}
                  htmlFor={id}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 transition ${
                    checked
                      ? 'border-amber-500/70 bg-amber-500/10 text-slate-100'
                      : 'border-slate-800/80 bg-slate-900/50 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <input
                    id={id}
                    type="radio"
                    name="clinical_profile"
                    value={prof.id}
                    checked={checked}
                    onChange={() => onSelectProfile(prof)}
                    className="mt-0.5 h-4 w-4 accent-amber-400"
                  />
                  <span className="flex-1">
                    <span className="block text-xs font-semibold">{prof.label}</span>
                    <span className="block text-[11px] text-slate-400">{prof.description}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {profileId === 'elderly_cardiac' ? (
          <fieldset className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
            <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wider text-slate-300 uppercase">
              <Pill className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              Heat-Intolerant Medications
            </legend>
            <div className="mt-1.5 grid gap-2">
              {medications.map((med) => {
                const id = `med-${med.id}`;
                const checked = selectedMeds.includes(med.id);
                return (
                  <label
                    key={med.id}
                    htmlFor={id}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 transition ${
                      checked
                        ? 'border-rose-500/70 bg-rose-500/12 text-slate-100'
                        : 'border-slate-800/80 bg-slate-900/40 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <input
                      id={id}
                      type="checkbox"
                      name="medications"
                      value={med.id}
                      checked={checked}
                      onChange={() => onToggleMed(med.id)}
                      className="mt-0.5 h-4 w-4 accent-rose-500"
                    />
                    <span className="flex-1">
                      <span className="flex items-center justify-between gap-2 text-xs font-semibold">
                        <span>{med.name}</span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-rose-300">
                          {Math.round(med.cooling_factor * 100)}% cool
                        </span>
                      </span>
                      <span className="mt-0.5 block text-[11px] text-slate-400">{med.examples}</span>
                      {checked && (
                        <span className="mt-1 block text-[10px] leading-tight text-rose-300/90">
                          {med.cdc_mechanism}
                        </span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>

            {clinical && (
              <div className="mt-2.5 flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1.5 text-[11px]">
                <span className="flex items-center gap-1 text-slate-400">
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                  Effective Cooling / Ceiling:
                </span>
                <span className="font-mono font-semibold text-amber-300">
                  {Math.round(clinical.cooling_efficiency * 100)}% · {clinical.safe_tcore_c.toFixed(1)}°C
                </span>
              </div>
            )}

            <label
              htmlFor="pre-dehydrated-toggle"
              className="mt-2.5 flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-2"
            >
              <span className="text-xs font-medium text-slate-200">
                Already Dehydrated / Fasting
                <span className="block text-[10px] font-normal text-slate-400">
                  +0.25°C starting T_core · -10% sweat reserve
                </span>
              </span>
              <input
                id="pre-dehydrated-toggle"
                type="checkbox"
                checked={preDehydrated}
                onChange={(e) => onTogglePreDehydrated(e.target.checked)}
                className="h-4 w-4 accent-amber-500"
              />
            </label>
          </fieldset>
        ) : (
          <fieldset className="rounded-xl border border-cyan-500/35 bg-cyan-950/15 p-3">
            <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wider text-cyan-200 uppercase">
              <Activity className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              Runner / Morning Walk Mode
            </legend>
            <p className="text-[11px] leading-snug text-slate-300">
              Models higher running metabolic heat (~8.5 km/h pace), shaded/water stop hydration priority, and athletic
              watch HR zones (normal run &lt;158 bpm · danger ≥175 bpm).
            </p>
            {clinical && (
              <div className="mt-2 flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1.5 text-[11px]">
                <span className="text-slate-400">Exertion Ceiling:</span>
                <span className="font-mono font-semibold text-cyan-300">
                  {clinical.metabolic_load?.toFixed(2) || '1.38'}x heat · {clinical.safe_tcore_c.toFixed(1)}°C max
                </span>
              </div>
            )}
            <label
              htmlFor="pre-dehydrated-toggle"
              className="mt-2.5 flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-2"
            >
              <span className="text-xs font-medium text-slate-200">
                Pre-Run Dehydrated / Fasted
                <span className="block text-[10px] font-normal text-slate-400">
                  +0.25°C starting T_core · faster electrolyte debt
                </span>
              </span>
              <input
                id="pre-dehydrated-toggle"
                type="checkbox"
                checked={preDehydrated}
                onChange={(e) => onTogglePreDehydrated(e.target.checked)}
                className="h-4 w-4 accent-amber-500"
              />
            </label>
          </fieldset>
        )}

        {/* Smartwatch BLE HR & Acute Symptoms */}
        <fieldset className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
          <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wider text-slate-300 uppercase">
            <HeartPulse className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
            Smartwatch Heart Rate & Symptoms
          </legend>

          <div className="mt-1.5">
            <div className="mb-1 flex items-center justify-between text-xs">
              <label htmlFor="hr-slider" className="text-slate-300">
                Watch / Pulse HR
              </label>
              <span
                className={`font-mono font-semibold ${
                  heartRateBpm && heartRateBpm >= (clinical?.hr_stress_bpm || 115)
                    ? 'text-rose-300'
                    : 'text-emerald-300'
                }`}
              >
                {heartRateBpm ? `${heartRateBpm} bpm` : 'Baseline'}
              </span>
            </div>
            <input
              id="hr-slider"
              type="range"
              min="60"
              max="195"
              step="1"
              value={heartRateBpm || (profileId === 'athlete_runner' ? 128 : 78)}
              onChange={(e) =>
                onChangeHeartRate(parseInt(e.target.value, 10), {
                  source: 'manual_simulation',
                  timestamp: Date.now(),
                  reliable: true,
                })
              }
              className="w-full cursor-pointer accent-rose-400"
            />
            <div className="mt-0.5 flex justify-between font-mono text-[9px] text-slate-500">
              <span>60</span>
              <span>
                Strain ≥{clinical?.hr_stress_bpm || (profileId === 'athlete_runner' ? 158 : 108)}
              </span>
              <span>
                Triage ≥{clinical?.hr_severe_bpm || (profileId === 'athlete_runner' ? 175 : 120)} bpm
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleBleConnect(false)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                    bleConnected
                      ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200 hover:bg-rose-500/20 hover:text-rose-200'
                      : 'border-sky-500/40 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20'
                  }`}
                >
                  <Bluetooth className="h-3 w-3" aria-hidden="true" />
                  {bleConnected ? 'Disconnect Watch' : 'Pair Watch HR'}
                </button>
                {!bleConnected && (
                  <button
                    type="button"
                    onClick={() => handleBleConnect(true)}
                    title="Show all nearby BLE watches/bands"
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-medium text-slate-300 hover:border-sky-500/50 hover:text-sky-200"
                  >
                    All Watches
                  </button>
                )}
              </div>
              {heartRateBpm && (
                <button
                  type="button"
                  onClick={() => onChangeHeartRate(null)}
                  className="text-[11px] text-slate-400 underline hover:text-slate-200"
                >
                  Reset HR
                </button>
              )}
            </div>
            {bleStatus && <p className="mt-1 text-[10px] text-sky-300">{bleStatus}</p>}
            <p className="mt-2 text-[10px] leading-snug text-slate-500">
              Physiological proxy calibrated to CDC/NDMA heat guidance; not a certified medical device.
            </p>
          </div>

          <div className="mt-2.5 grid gap-1.5">
            {SYMPTOMS.map((sym) => {
              const id = `sym-${sym.id}`;
              const checked = symptoms.includes(sym.id);
              return (
                <label
                  key={sym.id}
                  htmlFor={id}
                  className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800/80 bg-slate-900/50 px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <input
                    id={id}
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggleSymptom(sym.id)}
                    className="h-4 w-4 accent-rose-500"
                  />
                  <span>{sym.label}</span>
                </label>
              );
            })}
          </div>

          {/* Closest Family Member & 30-Second Intelligent SOS Settings */}
          <div className="mt-2.5 space-y-2 rounded-lg border border-amber-500/30 bg-amber-950/15 p-2.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-amber-200">
              <span>Emergency Contact & 30s Thermal SOS</span>
              <span className={`rounded px-1.5 py-0.5 font-mono text-[9px] ${sosContactValid ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-200'}`}>
                {sosContactValid ? 'Ready' : 'Contact Required'}
              </span>
            </div>

            <input
              type="text"
              value={sosSettings?.userName || ''}
              onChange={(e) => onUpdateSosSettings?.({ userName: e.target.value })}
              placeholder="Your Name (shown in SOS alerts)"
              aria-label="Registered user full name for SOS alerts"
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-base text-slate-100 placeholder:text-slate-500 sm:text-[11px]"
            />

            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <input
                type="text"
                value={familyName || ''}
                onChange={(e) => {
                  onChangeFamilyName?.(e.target.value);
                  onUpdateSosSettings?.({ contactName: e.target.value });
                }}
                placeholder="Contact Name *"
                aria-label="Emergency contact name"
                className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-base text-slate-100 placeholder:text-slate-500 sm:text-[11px]"
              />
              <input
                type="text"
                value={sosSettings?.contactRelationship || 'Family'}
                onChange={(e) => onUpdateSosSettings?.({ contactRelationship: e.target.value })}
                placeholder="Relationship (Spouse/Child)"
                aria-label="Emergency contact relationship"
                className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-base text-slate-100 placeholder:text-slate-500 sm:text-[11px]"
              />
            </div>

            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <input
                type="tel"
                value={familyPhone || ''}
                onChange={(e) => {
                  onChangeFamilyPhone?.(e.target.value);
                  onUpdateSosSettings?.({ contactPhone: e.target.value });
                }}
                placeholder="Contact Phone (+9198...) *"
                aria-label="Emergency contact phone number"
                className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-base text-slate-100 placeholder:text-slate-500 sm:text-[11px]"
              />
              <input
                type="tel"
                value={patientPhone || ''}
                onChange={(e) => onChangePatientPhone?.(e.target.value)}
                placeholder="Your Phone (optional)"
                aria-label="Walker or runner callback phone number"
                className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-base text-slate-100 placeholder:text-slate-500 sm:text-[11px]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-200">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={sosSettings?.shareLocationAllowed !== false}
                  onChange={(e) => onUpdateSosSettings?.({ shareLocationAllowed: e.target.checked })}
                  className="h-3.5 w-3.5 accent-emerald-400"
                />
                <span>Share GPS on SOS</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={sosSettings?.autoSosEnabled !== false}
                  onChange={(e) => onUpdateSosSettings?.({ autoSosEnabled: e.target.checked })}
                  className="h-3.5 w-3.5 accent-rose-400"
                />
                <span>Auto 30s SOS Check</span>
              </label>
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
              <span>SOS Countdown (Prototype)</span>
              <div className="flex items-center gap-1 font-mono text-[10px]">
                {[15, 30, 45].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => onUpdateSosSettings?.({ countdownSeconds: sec })}
                    className={`rounded px-1.5 py-0.5 font-semibold ${
                      (sosSettings?.countdownSeconds || 30) === sec
                        ? 'bg-rose-500/30 text-rose-200 ring-1 ring-rose-400/60'
                        : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>

            {!sosContactValid && (
              <p className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200">
                Add a valid contact name and 7+ digit phone number before automated SOS notifications can be delivered.
              </p>
            )}

            <p className="text-[10px] leading-snug text-slate-400">
              Prototype 30s check only (not a medically validated interval; cannot detect unconsciousness or replace 108/emergency services).
            </p>
          </div>
        </fieldset>

        <fieldset className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
          <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wider text-slate-300 uppercase">
            <ThermometerSun className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            Solar & Ambient Conditions
          </legend>

          <div className="mt-2">
            <div className="mb-1 flex items-center justify-between text-xs">
              <label htmlFor="hour-slider" className="flex items-center gap-1 font-medium text-slate-300">
                <Clock className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                Time of Walk
              </label>
              <span className="font-mono font-semibold text-amber-300">{formatHour(hourOfDay)}</span>
            </div>
            <input
              id="hour-slider"
              name="hour_of_day"
              type="range"
              min="8"
              max="18"
              step="0.5"
              value={hourOfDay}
              onChange={(e) => onChangeHour(parseFloat(e.target.value))}
              className="w-full cursor-pointer accent-amber-400"
            />
            <div className="mt-0.5 flex justify-between font-mono text-[10px] text-slate-500">
              <span>08:00</span>
              <span>13:00</span>
              <span>14:30</span>
              <span>18:00</span>
            </div>
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-xs">
            <span className="text-slate-300">Pitstop Rest Stay</span>
            <div className="flex items-center gap-1 font-mono text-[11px]">
              {[3, 5, 8].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => onChangePitstopMinutes?.(mins)}
                  className={`rounded px-2 py-0.5 font-semibold transition ${
                    (pitstopMinutes || 5) === mins
                      ? 'bg-cyan-500/25 text-cyan-200 ring-1 ring-cyan-500/50'
                      : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {mins}m
                </button>
              ))}
            </div>
          </div>

          <label
            htmlFor="heatwave-toggle"
            className="mt-3 flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-2"
          >
            <span className="flex items-center gap-2 text-xs font-medium text-slate-200">
              <Flame className="h-4 w-4 text-orange-400" aria-hidden="true" />
              <span>
                Peak Heatwave Mode
                <span className="block text-[10px] font-normal text-slate-400">
                  Off = Live Open-Meteo telemetry
                </span>
              </span>
            </span>
            <input
              id="heatwave-toggle"
              type="checkbox"
              checked={heatwaveMode}
              onChange={(e) => onToggleHeatwave(e.target.checked)}
              className="h-4 w-4 accent-orange-500"
            />
          </label>

          {env && (
            <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center font-mono text-[10px]">
              <div className="rounded-md border border-slate-800 bg-slate-900/80 py-1.5">
                <div className="text-slate-400">TEMP</div>
                <div className="text-xs font-bold text-orange-300">{env.temperature_c}°C</div>
              </div>
              <div className="rounded-md border border-slate-800 bg-slate-900/80 py-1.5">
                <div className="text-slate-400">HUMIDITY</div>
                <div className="text-xs font-bold text-sky-300">{env.relative_humidity_pct}%</div>
              </div>
              <div className="rounded-md border border-slate-800 bg-slate-900/80 py-1.5">
                <div className="text-slate-400">SOLAR</div>
                <div className="text-xs font-bold text-amber-300">{Math.round(env.shortwave_radiation_wm2)}W</div>
              </div>
            </div>
          )}
        </fieldset>
      </form>

      {loading && (
        <div role="status" aria-live="polite" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-center text-xs text-emerald-300">
          Recalculating Thermal-Battery state space…
        </div>
      )}
    </aside>
  );
}
