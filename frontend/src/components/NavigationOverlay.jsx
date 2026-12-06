import React from 'react';
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  CornerUpLeft,
  CornerUpRight,
  Crosshair,
  Flag,
  GitFork,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Snowflake,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { NAV_STATUS } from '../navigation/navEngine';

export function ManeuverIcon({ maneuverType, className = 'h-6 w-6' }) {
  switch (maneuverType) {
    case 'TURN_LEFT':
    case 'SHARP_LEFT':
      return <CornerUpLeft className={className} aria-hidden="true" />;
    case 'TURN_RIGHT':
    case 'SHARP_RIGHT':
      return <CornerUpRight className={className} aria-hidden="true" />;
    case 'SLIGHT_LEFT':
    case 'KEEP_LEFT':
      return <ArrowUpLeft className={className} aria-hidden="true" />;
    case 'SLIGHT_RIGHT':
    case 'KEEP_RIGHT':
      return <ArrowUpRight className={className} aria-hidden="true" />;
    case 'FORK_LEFT':
    case 'FORK_RIGHT':
      return <GitFork className={className} aria-hidden="true" />;
    case 'UTURN':
    case 'ROUNDABOUT':
      return <RotateCcw className={className} aria-hidden="true" />;
    case 'PITSTOP':
      return <Snowflake className={className} aria-hidden="true" />;
    case 'ARRIVE':
      return <Flag className={className} aria-hidden="true" />;
    default:
      return <ArrowUp className={className} aria-hidden="true" />;
  }
}

function formatDistanceCompact(meters) {
  const m = Math.max(0, Math.round(meters || 0));
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
  return `${m} m`;
}

function formatEtaClock(etaTimestamp) {
  if (!etaTimestamp) return '--:--';
  try {
    return new Date(etaTimestamp).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '--:--';
  }
}

function formatDurationMin(seconds) {
  const mins = Math.max(1, Math.round((seconds || 0) / 60));
  return `${mins} min`;
}

export default function NavigationOverlay({
  navSnapshot,
  cameraFollow,
  simState,
  simTimeMin,
  simMaxMin,
  simSpeed,
  onRecenter,
  onToggleMute,
  onPauseResume,
  onStop,
  onResumePitstop,
  onRepeatInstruction,
  onScrubSim,
  onChangeSimSpeed,
}) {
  if (!navSnapshot || navSnapshot.status === NAV_STATUS.IDLE) {
    return null;
  }

  const next = navSnapshot.nextManeuver || navSnapshot.activeStep;
  const distText =
    navSnapshot.status === NAV_STATUS.ARRIVED
      ? 'Arrived'
      : formatDistanceCompact(navSnapshot.distToNextManeuverM);
  const primaryInstruction =
    navSnapshot.status === NAV_STATUS.ARRIVED
      ? 'You have arrived at your destination'
      : next?.short_instruction || next?.instruction || 'Continue along your route';
  const roadSubtitle =
    next?.road_name && navSnapshot.status !== NAV_STATUS.ARRIVED
      ? next.road_name
      : navSnapshot.activeStep?.road_name || '';

  const isPaused = navSnapshot.status === NAV_STATUS.PAUSED;
  const isAtPitstop = navSnapshot.status === NAV_STATUS.AT_PITSTOP;
  const isGpsLost = navSnapshot.status === NAV_STATUS.GPS_LOST || navSnapshot.gpsLost;
  const isRerouting = navSnapshot.status === NAV_STATUS.REROUTING;
  const isArrived = navSnapshot.status === NAV_STATUS.ARRIVED;

  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex flex-col justify-between p-2.5 sm:p-3">
      {/* Screen Reader / TalkBack live status */}
      <div className="sr-only" role="status" aria-live="assertive" aria-atomic="true">
        {navSnapshot.lastInstruction || primaryInstruction}
      </div>

      {/* TOP: Clean Google Maps-style turn banner */}
      <div className="pointer-events-auto mx-auto w-full max-w-[640px] space-y-1.5">
        <div
          className={`flex items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-2.5 shadow-2xl backdrop-blur-md transition-colors ${
            isAtPitstop
              ? 'border-cyan-400/70 bg-cyan-950/92 text-cyan-50'
              : 'border-emerald-500/60 bg-emerald-950/92 text-emerald-50'
          }`}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
                isAtPitstop
                  ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-200'
                  : 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
              }`}
            >
              <ManeuverIcon maneuverType={next?.maneuver_type} className="h-6 w-6" />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-mono text-xl font-bold tracking-tight text-white">
                  {distText}
                </span>
                {roadSubtitle && (
                  <span className="truncate text-xs font-medium text-emerald-200/90">
                    onto {roadSubtitle}
                  </span>
                )}
              </div>
              <p className="truncate text-sm font-semibold text-white">
                {primaryInstruction}
              </p>
              {next?.crossing_caution && (
                <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] font-medium text-amber-300">
                  <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{next.crossing_caution}</span>
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onRepeatInstruction}
            aria-label="Repeat spoken instruction"
            title="Repeat voice instruction"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-black/30 text-white hover:bg-black/50"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {(isRerouting || isGpsLost || isAtPitstop) && (
          <div className="flex flex-wrap items-center gap-2">
            {isRerouting && (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/60 bg-amber-950/92 px-3 py-1.5 text-xs font-semibold text-amber-100 shadow-lg">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-300" aria-hidden="true" />
                Off route — recalculating...
              </div>
            )}
            {isGpsLost && (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/60 bg-rose-950/92 px-3 py-1.5 text-xs font-semibold text-rose-100 shadow-lg">
                <AlertTriangle className="h-3.5 w-3.5 text-rose-300" aria-hidden="true" />
                Waiting for GPS signal...
              </div>
            )}
            {isAtPitstop && (
              <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-cyan-400/70 bg-cyan-950/95 px-3 py-2 text-xs text-cyan-50 shadow-xl">
                <div className="flex items-center gap-2">
                  <Snowflake className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
                  <span>
                    Cooling Stop: <strong>{navSnapshot.currentPitstop?.name || 'Cooling Shelter'}</strong> — Rest & hydrate
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onResumePitstop}
                  className="shrink-0 rounded-lg bg-cyan-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                >
                  Resume
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* BOTTOM: Clean Google Maps ETA + Voice/Recenter/Pause/End Bar */}
      <div className="pointer-events-auto mx-auto w-full max-w-[640px]">
        <div className="flex flex-col gap-2 rounded-2xl border border-slate-700/90 bg-slate-950/94 px-3.5 py-2.5 shadow-2xl backdrop-blur-md">
          {navSnapshot.mode === 'simulator' && simMaxMin > 0 && (
            <div className="flex items-center gap-2 border-b border-slate-800 pb-1.5 text-[11px] text-slate-300">
              <span className="font-mono text-emerald-300">Walk</span>
              <input
                type="range"
                min={0}
                max={simMaxMin}
                step={0.05}
                value={simTimeMin || 0}
                onChange={(e) => onScrubSim?.(Number(e.target.value))}
                aria-label="Simulated walk timeline"
                className="h-1.5 flex-1 cursor-pointer accent-emerald-400"
              />
              <button
                type="button"
                onClick={onChangeSimSpeed}
                aria-label={`Simulation speed ${simSpeed}x`}
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 hover:bg-slate-800"
              >
                {simSpeed}x
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-baseline gap-3">
              <div>
                <div className="font-mono text-base font-bold text-emerald-400">
                  {isArrived ? 'Arrived' : formatDurationMin(navSnapshot.remainingDurationS)}
                </div>
                <div className="text-[11px] text-slate-400">
                  {formatDistanceCompact(navSnapshot.remainingDistanceM)} · ETA {formatEtaClock(navSnapshot.etaTimestamp)}
                </div>
              </div>
              {simState && (
                <div className="hidden border-l border-slate-800 pl-3 font-mono text-[11px] text-slate-300 sm:block">
                  <div>Est. T_core: {(simState.tcoreC ?? simState.tCoreC)?.toFixed(2)}°C</div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleMute}
                aria-label={navSnapshot.muted ? 'Unmute voice guidance' : 'Mute voice guidance'}
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium ${navSnapshot.muted
                  ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
                  }`}
              >
                {navSnapshot.muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
                <span className="hidden sm:inline">{navSnapshot.muted ? 'Muted' : 'Voice'}</span>
              </button>

              <button
                type="button"
                onClick={onRecenter}
                aria-label="Recenter map"
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium ${!cameraFollow
                  ? 'border-sky-400 bg-sky-500/25 text-sky-100 shadow-sm shadow-sky-500/30'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
              >
                <Crosshair className="h-4 w-4" aria-hidden="true" />
                <span className={!cameraFollow ? 'inline' : 'hidden sm:inline'}>Recenter</span>
              </button>

              {!isArrived && (
                <button
                  type="button"
                  onClick={onPauseResume}
                  aria-label={isPaused ? 'Resume navigation' : 'Pause navigation'}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  {isPaused ? <Play className="h-4 w-4 text-emerald-400" aria-hidden="true" /> : <Pause className="h-4 w-4 text-amber-300" aria-hidden="true" />}
                  <span>{isPaused ? 'Resume' : 'Pause'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onStop}
                aria-label="Exit navigation"
                className="inline-flex items-center gap-1 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                <span>Exit</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
