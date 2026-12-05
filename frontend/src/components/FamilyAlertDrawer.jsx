import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Footprints,
  MapPin,
  PhoneCall,
  RotateCcw,
  Share2,
  ShieldAlert,
  Snowflake,
  Users,
} from 'lucide-react';
import { dispatchFamilyWebhook, updateFamilyAlertConfig } from '../api/client';
import { ManeuverIcon } from './NavigationOverlay';

export default function FamilyAlertDrawer({
  routeData,
  familyAlerts,
  cityId,
  familyName,
  familyPhone,
  onRefreshFamilyAlerts,
  onReportPitstop,
  reportedClosedIds,
  onRestorePitstop,
  activeNavStepId,
}) {
  const [activeTab, setActiveTab] = useState('family');
  const [copied, setCopied] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [autoDispatchEnabled, setAutoDispatchEnabled] = useState(true);
  const [webhookStatus, setWebhookStatus] = useState('');

  useEffect(() => {
    const cfg = familyAlerts?.auto_config;
    if (cfg) {
      if (cfg.webhook_url && !webhookUrl) setWebhookUrl(cfg.webhook_url);
      if (typeof cfg.auto_dispatch_enabled === 'boolean') {
        setAutoDispatchEnabled(cfg.auto_dispatch_enabled);
      }
    }
  }, [familyAlerts?.auto_config]);

  const familyAlert = routeData?.family_alert;
  const thermalDesert = routeData?.thermal_desert;
  const isTriage = routeData?.triage_override;
  const navSteps = routeData?.navigation_steps?.length ? routeData.navigation_steps : (routeData?.turn_steps || []);
  const selectedPitstops = routeData?.selected_pitstops || [];
  const alertsList = familyAlerts?.alerts || [];
  const lastAutoStatus = familyAlerts?.auto_config?.last_dispatch_status;

  const activeName = familyName?.trim() || familyAlert?.family_member_name || 'Closest Family Member';
  const activePhone = familyPhone?.trim() || familyAlert?.family_phone || '';

  const handleSaveAutoConfig = async (nextUrl, nextEnabled) => {
    setWebhookStatus('Saving family auto-trigger…');
    try {
      await updateFamilyAlertConfig({
        family_name: activeName,
        family_phone: activePhone,
        webhook_url: nextUrl.trim(),
        auto_dispatch_enabled: nextEnabled,
      });
      setWebhookStatus(
        nextUrl.trim() && nextEnabled
          ? 'Auto-push armed (instant alert sent to family webhook on danger)'
          : 'Family trigger settings saved'
      );
      onRefreshFamilyAlerts?.();
    } catch (err) {
      setWebhookStatus(err.message);
    }
  };

  const handleSendWebhook = async (e) => {
    e.preventDefault();
    const trimmed = webhookUrl.trim();
    const payload = familyAlert || alertsList[0];
    if (!trimmed) return;
    setWebhookStatus('Saving auto-trigger & notifying family…');
    try {
      await updateFamilyAlertConfig({
        family_name: activeName,
        family_phone: activePhone,
        webhook_url: trimmed,
        auto_dispatch_enabled: autoDispatchEnabled,
      });
      if (payload) {
        const res = await dispatchFamilyWebhook({
          webhook_url: trimmed,
          city_id: cityId,
          alert_payload: {
            ...payload,
            family_member_name: activeName,
            family_phone: activePhone || payload.family_phone,
          },
        });
        setWebhookStatus(
          res.dispatched ? `Family notified & armed (HTTP ${res.status_code})` : `HTTP ${res.status_code}`
        );
      } else {
        setWebhookStatus('Family webhook armed (fires automatically if threshold breaches)');
      }
      onRefreshFamilyAlerts?.();
    } catch (err) {
      setWebhookStatus(err.message);
    }
  };

  const handleShareOrCopy = async () => {
    const text =
      familyAlert?.share_message ||
      `ThermalRoute update: route is within safe thermal limits (${routeData?.routes?.safe_route?.peak_tcore_c || '37.5'}°C).`;
    try {
      if (navigator.share) {
        await navigator.share({
          title: `ThermalRoute Alert for ${activeName}`,
          text,
          url: familyAlert?.patient_location?.maps_url,
        });
        return;
      }
    } catch {
      // Fallback to clipboard copy
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      // ignore
    }
  };

  return (
    <section
      aria-label="Closest Family Safety Alerts and Cooling Pitstop Steps"
      className="flex h-full flex-col rounded-xl border border-slate-800/90 bg-slate-900/90 p-3.5"
    >
      {/* Focused 2-Tab Switcher */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div role="tablist" aria-label="Safety and Route Views" className="flex flex-wrap gap-1.5">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'family'}
            onClick={() => setActiveTab('family')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-amber-400 ${activeTab === 'family'
              ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            Family Safety Alert
            {(familyAlert || thermalDesert || isTriage) && (
              <span
                className={`ml-1 inline-block h-2 w-2 rounded-full ${thermalDesert || isTriage ? 'bg-rose-500 animate-pulse' : 'bg-amber-400'
                  }`}
                aria-label="Family Alert Active"
              />
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'steps'}
            onClick={() => setActiveTab('steps')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-cyan-400 ${activeTab === 'steps'
              ? 'bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-500/40'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
          >
            <Footprints className="h-3.5 w-3.5" aria-hidden="true" />
            Steps & Pitstops ({navSteps.length})
          </button>
        </div>

        <span className="font-mono text-[10px] text-slate-400">
          ICE: <strong className="text-slate-200">{activeName}</strong>
        </span>
      </div>

      {activeTab === 'steps' ? (
        <div className="flex flex-1 flex-col gap-2 overflow-y-auto pr-1 text-xs">
          {selectedPitstops.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/35 px-2.5 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-cyan-100">
                  Stop: <strong>{selectedPitstops[0].name}</strong> ({selectedPitstops[0].category_label})
                  {selectedPitstops[0].seating_label ? ` · ${selectedPitstops[0].seating_label}` : ''}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => onReportPitstop(selectedPitstops[0], 'unavailable', 'Reported closed / water empty')}
                    className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/25"
                  >
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    Closed / Dry
                  </button>
                  <button
                    type="button"
                    onClick={() => onReportPitstop(selectedPitstops[0], 'no_seats', 'Full / No seats available')}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    No Seats (Reroute)
                  </button>
                </div>
              </div>
              {selectedPitstops[0].pitstop_rationale && (
                <p className="text-[10px] text-cyan-200/90">{selectedPitstops[0].pitstop_rationale}</p>
              )}
            </div>
          )}

          {reportedClosedIds?.length > 0 && (
            <div className="flex items-center justify-between rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
              <span>{reportedClosedIds.length} stop(s) excluded from routing</span>
              <button
                type="button"
                onClick={onRestorePitstop}
                className="inline-flex items-center gap-1 rounded border border-amber-400/50 px-2 py-0.5 text-[10px] font-semibold hover:bg-amber-500/20"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Reset Stops
              </button>
            </div>
          )}

          <ol className="space-y-1.5">
            {navSteps.map((step, i) => {
              const isCurrent = activeNavStepId && step.step_id === activeNavStepId;
              const isPitstop = step.type === 'pitstop' || step.maneuver_type === 'PITSTOP';
              return (
                <li
                  key={`${step.step_id || step.street_name}-${i}`}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${
                    isCurrent
                      ? 'border-sky-400/80 bg-sky-500/20 text-white ring-1 ring-sky-400/40'
                      : isPitstop
                        ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-100'
                        : 'border-slate-800/80 bg-slate-950/60 text-slate-300'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {step.maneuver_type ? (
                      <ManeuverIcon
                        maneuverType={step.maneuver_type}
                        className={`h-3.5 w-3.5 shrink-0 ${isPitstop ? 'text-cyan-400' : isCurrent ? 'text-sky-300' : 'text-emerald-400'}`}
                      />
                    ) : isPitstop ? (
                      <Snowflake className="h-3.5 w-3.5 shrink-0 text-cyan-400" aria-hidden="true" />
                    ) : (
                      <span className="w-5 shrink-0 font-mono text-[10px] font-bold text-emerald-400">
                        {step.direction}
                      </span>
                    )}
                    <div className="min-w-0">
                      <span className="block truncate font-medium">
                        {step.short_instruction ||
                          step.instruction ||
                          (isPitstop ? `${step.duration_min || 5}m Cooling Stop: ${step.street_name}` : step.street_name)}
                      </span>
                      {step.crossing_caution && (
                        <span className="block truncate text-[10px] text-amber-300">
                          {step.crossing_caution}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-slate-400">
                    {isPitstop
                      ? `-${Number(step.cooling_drop_c ?? step.pitstop?.cooling_drop_c ?? 0).toFixed(2)}°C`
                      : step.maneuver_type === 'ARRIVE'
                        ? 'End'
                        : `${Math.round(step.distance_m || 0)}m · ${step.shade_pct ?? 0}% shade`}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto pr-1 text-xs">
          <div
            className={`rounded-lg border p-2.5 ${thermalDesert || isTriage
              ? 'border-rose-500/70 bg-rose-500/15 text-rose-100'
              : familyAlert
                ? 'border-amber-500/50 bg-amber-500/10 text-amber-100'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
              }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-1 font-semibold">
              <span className="flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {isTriage
                  ? `EMERGENCY TRIAGE: Alert ${activeName}`
                  : thermalDesert
                    ? `CRITICAL HEAT: Notify ${activeName} for Pickup`
                    : familyAlert
                      ? `Heat Exposure Watch — ${activeName}`
                      : 'Safe Within Thermal Budget'}
              </span>
              <span className="font-mono text-[10px]">
                {familyAlert
                  ? familyAlert.dispatch_mode === 'auto_family_webhook_queued'
                    ? 'AUTO-PUSH SENT'
                    : familyAlert.deduplicated
                      ? 'COOLDOWN DEDUPED'
                      : 'AUTO-TRIGGERED'
                  : 'NO TRIGGER'}
              </span>
            </div>

            {familyAlert ? (
              <div className="mt-1.5 space-y-1 text-[11px]">
                <p className="opacity-95">{familyAlert.recommended_action}</p>
                <p className="text-[10px] opacity-85">
                  <strong>Reason:</strong> {familyAlert.trigger_reason}
                </p>
                {familyAlert.patient_location && (
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] opacity-90">
                    <span className="flex items-center gap-1">
                      <MapPin className="h-3 w-3 text-amber-300" aria-hidden="true" />
                      {familyAlert.patient_location.label} ({familyAlert.patient_location.lat},{' '}
                      {familyAlert.patient_location.lon})
                    </span>
                    <a
                      href={familyAlert.patient_location.maps_url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline text-cyan-300 hover:text-cyan-200"
                    >
                      Open Maps Pin
                    </a>
                  </div>
                )}
                {familyAlert.nearest_safe_stop && (
                  <p className="text-[10px] text-cyan-200">
                    Pickup / Cooling Point: <strong>{familyAlert.nearest_safe_stop.name}</strong> (
                    {familyAlert.nearest_safe_stop.category_label})
                  </p>
                )}

                <div className="mt-2 flex flex-wrap gap-1.5 pt-1">
                  <a
                    href={activePhone ? `tel:${activePhone}` : familyAlert.tel_href}
                    className="inline-flex items-center gap-1 rounded-md bg-rose-500 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-400"
                  >
                    <PhoneCall className="h-3 w-3" aria-hidden="true" />
                    {activePhone ? `Call ${activeName}` : 'Call 108'}
                  </a>
                  <button
                    type="button"
                    onClick={handleShareOrCopy}
                    className="inline-flex items-center gap-1 rounded-md border border-amber-400/60 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3 w-3" aria-hidden="true" />
                        Alert Copied!
                      </>
                    ) : (
                      <>
                        <Share2 className="h-3 w-3" aria-hidden="true" />
                        Share GPS Alert to Family
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard?.writeText(familyAlert.share_message || '');
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-800"
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    Copy Details
                  </button>
                </div>
              </div>
            ) : (
              <p className="mt-1 text-[11px] opacity-85">
                Core temperature stays safely under {routeData?.clinical_profile?.safe_tcore_c || '38.2'}°C. If watch
                HR spikes or heat stress rises mid-trip, {activeName} will be alerted automatically.
              </p>
            )}
          </div>

          {/* Automatic Family Push Webhook */}
          <form onSubmit={handleSendWebhook} className="flex flex-col gap-1.5 rounded-lg border border-slate-800 bg-slate-950/60 p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-300">
                <input
                  type="checkbox"
                  checked={autoDispatchEnabled}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoDispatchEnabled(next);
                    handleSaveAutoConfig(webhookUrl, next);
                  }}
                  className="h-3.5 w-3.5 accent-amber-400"
                />
                Auto-send push alert to {activeName} webhook on danger
              </label>
              {lastAutoStatus && <span className="font-mono text-[10px] text-emerald-300">{lastAutoStatus}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <label htmlFor="family-webhook-url" className="sr-only">
                Family Push Webhook URL
              </label>
              <input
                id="family-webhook-url"
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="Family Push URL (ntfy.sh/topic, Discord, Slack)"
                className="min-w-[160px] flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-base text-slate-200 placeholder:text-slate-500 sm:text-[11px]"
              />
              <button
                type="submit"
                disabled={!webhookUrl.trim()}
                className="rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
              >
                Arm & Test
              </button>
            </div>
            {webhookStatus && <span className="text-[10px] text-amber-300">{webhookStatus}</span>}
          </form>

          {alertsList.length > 0 && (
            <div>
              <h3 className="mb-1 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                Recent Family Safety Triggers ({alertsList.length})
              </h3>
              <div className="space-y-1">
                {alertsList.slice(0, 3).map((a, i) => (
                  <div
                    key={`${a.timestamp_ist}-${i}`}
                    className="flex items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-950/60 px-2 py-1 text-[10px]"
                  >
                    <span className="truncate text-slate-300">
                      <strong className="text-amber-300">{a.severity}</strong> · {a.family_member_name} (
                      {a.bottleneck_street})
                    </span>
                    <span className="shrink-0 font-mono text-slate-400">{a.unmitigated_peak_c}°C</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
