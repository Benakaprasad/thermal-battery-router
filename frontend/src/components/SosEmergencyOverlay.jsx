import React, { useEffect, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Hospital,
  MapPin,
  Maximize2,
  MessageSquare,
  Mic,
  Minimize2,
  Navigation,
  Phone,
  ShieldAlert,
  Snowflake,
  X,
} from 'lucide-react';
import { SOS_STATES, sanitizeSosPhone } from '../emergency/sosEngine';

function formatMeters(m) {
  const meters = Math.max(0, Math.round(Number(m || 0)));
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${meters} m`;
}

function buildPlatformSmsHref(rawHref, contactPhone, alertMessage) {
  if (!rawHref && !alertMessage) return '';
  const cleanPhone = sanitizeSosPhone(contactPhone);
  const body = String(alertMessage || '');
  if (typeof navigator === 'undefined') {
    return rawHref || (cleanPhone ? `sms:${cleanPhone}?body=${encodeURIComponent(body)}` : '');
  }
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isMacDesktop = !isIos && /Macintosh|Mac OS X/i.test(ua);

  if (isMacDesktop && cleanPhone) {
    // macOS Messages drops the recipient on sms:+PHONE?body=..., so use open?addresses=
    return `sms://open?addresses=${encodeURIComponent(cleanPhone)}&body=${encodeURIComponent(body)}`;
  }
  if (isIos && cleanPhone) {
    return `sms:${cleanPhone}&body=${encodeURIComponent(body)}`;
  }
  return rawHref || (cleanPhone ? `sms:${cleanPhone}?body=${encodeURIComponent(body)}` : `sms:?body=${encodeURIComponent(body)}`);
}

export default function SosEmergencyOverlay({
  sosSnapshot,
  voiceListening,
  onConfirmSafe,
  onTriggerManualSos,
  onStartCheck,
  onDismissWarning,
  onResolveIncident,
  onFocusFacilityOnMap,
  onRouteToFacility,
}) {
  const [minimized, setMinimized] = useState(false);
  const [copiedSms, setCopiedSms] = useState(false);

  const sosState = sosSnapshot?.state;
  const incidentId = sosSnapshot?.incidentId;

  useEffect(() => {
    setMinimized(false);
    setCopiedSms(false);
  }, [incidentId, sosState]);

  if (!sosSnapshot || sosSnapshot.state === SOS_STATES.NORMAL || sosSnapshot.state === SOS_STATES.INCIDENT_RESOLVED) {
    return null;
  }

  const {
    state,
    triggerType,
    riskAssessment,
    recommendedCoolStop,
    nearbyFacilities = [],
    selectedFacility,
    countdownRemainingS,
    sharedLocation,
    alertDelivery,
    contactMissingError,
    settings,
  } = sosSnapshot;

  // Step 1: Compact non-blocking Thermal Risk Warning pill (tucked to edge so routes & pitstops remain clear)
  if (state === SOS_STATES.THERMAL_WARNING) {
    const riskLevel = riskAssessment?.riskLevel || 'HIGH';
    return (
      <div className="pointer-events-none absolute inset-x-2 top-[58px] z-30 flex justify-end sm:inset-x-3 sm:top-[64px]">
        <div
          role="alert"
          aria-live="assertive"
          className="pointer-events-auto w-full max-w-[360px] rounded-xl border border-amber-400/80 bg-slate-950/92 px-3 py-2 text-amber-50 shadow-xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-amber-400 px-1.5 py-0.5 font-mono text-[9px] font-extrabold text-slate-950 uppercase">
                    Heat Risk: {riskLevel}
                  </span>
                  {riskAssessment?.estimatedProxyTempC != null && (
                    <span className="font-mono text-[10px] text-amber-200">
                      {riskAssessment.estimatedProxyTempC.toFixed(1)}°C
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] font-semibold leading-snug text-white">
                  Heat stress rising — rest at a nearby cool stop.
                </p>
                {recommendedCoolStop?.name && (
                  <p className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-cyan-200">
                    <Snowflake className="h-3 w-3 shrink-0 text-cyan-300" aria-hidden="true" />
                    <span className="truncate">
                      Cool stop: <strong>{recommendedCoolStop.name}</strong>
                    </span>
                  </p>
                )}
                {contactMissingError && (
                  <p className="mt-0.5 text-[10px] text-rose-200">
                    {contactMissingError}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissWarning}
              aria-label="Dismiss thermal warning"
              className="rounded p-0.5 text-amber-200 hover:bg-amber-900/60"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onStartCheck}
              className="rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-extrabold text-slate-950 hover:bg-amber-300"
            >
              30s Safety Check
            </button>
            <button
              type="button"
              onClick={onTriggerManualSos}
              className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-extrabold text-white hover:bg-rose-500"
            >
              SOS NOW
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Confirmed Safe brief compact pill
  if (state === SOS_STATES.USER_CONFIRMED_SAFE) {
    return (
      <div className="pointer-events-none absolute inset-x-2 top-[58px] z-30 flex justify-end sm:inset-x-3 sm:top-[64px]">
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-auto flex w-full max-w-[380px] items-center justify-between gap-2 rounded-xl border border-emerald-400/70 bg-emerald-950/95 px-3 py-2 text-emerald-50 shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
            <span className="text-[11px] font-semibold">
              Confirmed safe — SOS cancelled. Rest in shade.
            </span>
          </div>
          <button
            type="button"
            onClick={onResolveIncident}
            aria-label="Close confirmation notice"
            className="rounded-lg border border-emerald-500/40 px-2 py-0.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900"
          >
            Done
          </button>
        </div>
      </div>
    );
  }

  // Step 2 & 3: Elderly-Friendly 30-Second Emergency Confirmation Card (keeps map backdrop visible)
  if (state === SOS_STATES.AWAITING_CONFIRMATION) {
    return (
      <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-slate-950/45 p-3 backdrop-blur-[1px]">
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="sos-confirm-heading"
          aria-describedby="sos-confirm-desc"
          className="pointer-events-auto max-h-[92dvh] w-full max-w-[460px] overflow-y-auto rounded-3xl border-2 border-rose-500 bg-slate-950/98 p-4 text-center shadow-2xl sm:p-5"
        >
          <div className="mx-auto mb-3 flex h-20 w-20 flex-col items-center justify-center rounded-full border-4 border-rose-500 bg-rose-500/15">
            <span
              aria-live="polite"
              aria-label={`${countdownRemainingS} seconds remaining before SOS alert is sent`}
              className="font-mono text-3xl font-black text-rose-300"
            >
              {countdownRemainingS}
            </span>
            <span className="text-[10px] font-bold uppercase tracking-wider text-rose-200">
              sec
            </span>
          </div>

          <h2 id="sos-confirm-heading" className="text-2xl font-black tracking-tight text-white">
            ARE YOU FEELING OKAY?
          </h2>
          <p id="sos-confirm-desc" className="mt-2 text-sm font-medium text-slate-200">
            We detected signs of possible heat stress. Please confirm that you are safe.
          </p>
          <p className="mt-1.5 text-xs font-semibold text-amber-300">
            Emergency alert will be sent if you do not respond.
          </p>

          {voiceListening && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-sky-400/50 bg-sky-500/15 px-3 py-1 text-[11px] font-medium text-sky-200">
              <Mic className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
              Listening for &ldquo;I&apos;m okay&rdquo; or &ldquo;Send SOS&rdquo;
            </p>
          )}

          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={onConfirmSafe}
              aria-label="I'm okay — cancel emergency SOS countdown"
              className="min-h-[68px] rounded-2xl border-2 border-emerald-400 bg-emerald-500 px-4 py-3 text-lg font-black text-slate-950 shadow-lg hover:bg-emerald-400 active:scale-[0.99]"
            >
              I&apos;M OKAY
            </button>
            <button
              type="button"
              onClick={onTriggerManualSos}
              aria-label="Send SOS — immediately alert your registered emergency contact"
              className="min-h-[68px] rounded-2xl border-2 border-rose-300 bg-rose-600 px-4 py-3 text-lg font-black text-white shadow-lg hover:bg-rose-500 active:scale-[0.99]"
            >
              SEND SOS
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Step 4 & 5: Active Emergency Panel (ALERT_SENDING / ALERT_SENT / ALERT_FAILED) — docked at bottom so map stays interactive!
  const isSending = state === SOS_STATES.SOS_TRIGGERED || state === SOS_STATES.ALERT_SENDING;
  const isSent = state === SOS_STATES.ALERT_SENT;
  const isManual = triggerType === 'manual_sos';
  const hrEval = riskAssessment?.hrEval;
  const effectiveSmsHref = buildPlatformSmsHref(
    alertDelivery?.smsHref,
    settings?.contactPhone,
    alertDelivery?.alertMessage,
  );
  const displayPhone = sanitizeSosPhone(settings?.contactPhone) || settings?.contactPhone || '';

  if (minimized) {
    return (
      <div className="pointer-events-none absolute right-2 bottom-2 z-30 flex items-center gap-2 sm:right-3 sm:bottom-3">
        <div
          role="status"
          aria-live="polite"
          className={`pointer-events-auto flex items-center gap-2 rounded-full border-2 px-3 py-1.5 text-xs font-bold shadow-2xl backdrop-blur-md ${
            isSent
              ? 'border-emerald-400 bg-slate-950/95 text-emerald-200'
              : 'border-rose-400 bg-rose-950/95 text-rose-100'
          }`}
        >
          <AlertOctagon className={`h-4 w-4 shrink-0 ${isSent ? 'text-emerald-400' : 'animate-pulse text-rose-300'}`} aria-hidden="true" />
          <span>{isSent ? 'SOS Sent' : 'SOS Active'}</span>
          <button
            type="button"
            onClick={() => setMinimized(false)}
            className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11px] text-white hover:bg-white/25"
          >
            <Maximize2 className="h-3 w-3" aria-hidden="true" />
            Open
          </button>
          <button
            type="button"
            onClick={onResolveIncident}
            aria-label="Clear and resolve SOS alert"
            className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-[11px] text-white hover:bg-rose-500"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            Clear SOS
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-x-2 bottom-2 z-30 flex justify-center sm:inset-x-3 sm:bottom-3">
      <div
        role="alert"
        aria-live="assertive"
        className={`pointer-events-auto max-h-[54vh] w-full max-w-[660px] overflow-y-auto rounded-2xl border-2 p-3.5 shadow-2xl backdrop-blur-md ${
          isSent
            ? 'border-emerald-400/80 bg-slate-950/96'
            : 'border-rose-500 bg-rose-950/95'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <AlertOctagon
              className={`mt-0.5 h-6 w-6 shrink-0 ${isSent ? 'text-emerald-400' : 'animate-pulse text-rose-300'}`}
              aria-hidden="true"
            />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-rose-500 px-1.5 py-0.5 font-mono text-[10px] font-black text-white uppercase">
                  {isManual ? 'Manual SOS' : 'Auto SOS (No Response)'}
                </span>
                <span className={`font-mono text-xs font-bold ${isSent ? 'text-emerald-300' : 'text-amber-200'}`}>
                  {isSending
                    ? 'Sending Emergency Alert...'
                    : isSent
                      ? `Emergency Contact Notified (${settings?.contactName || 'Contact'})`
                      : 'Automated Delivery Failed / Manual Action Required'}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-200">
                {alertDelivery?.detail || 'Preparing emergency notification with GPS & thermal status...'}{' '}
                <span className="text-[11px] text-slate-400">(Stays active until you tap Clear SOS)</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMinimized(true)}
              aria-label="Minimize SOS panel to view map"
              className="inline-flex items-center gap-1 rounded-xl border border-white/20 bg-black/30 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-black/50"
            >
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              Hide
            </button>
            <button
              type="button"
              onClick={onResolveIncident}
              aria-label="Clear and resolve emergency SOS alert"
              className="inline-flex items-center gap-1 rounded-xl border border-white/30 bg-white/15 px-3 py-1 text-xs font-bold text-white hover:bg-white/25"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Clear / Resolve SOS
            </button>
          </div>
        </div>

        {/* Shared GPS & Biometric Summary */}
        <div className="mt-2.5 grid grid-cols-1 gap-1.5 rounded-xl border border-slate-800 bg-slate-950/75 p-2.5 text-[11px] text-slate-200 sm:grid-cols-2">
          <div className="flex items-start gap-1.5">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
            <div>
              <span className="font-semibold text-slate-400">Location Shared: </span>
              {!settings?.shareLocationAllowed ? (
                <span>Disabled by setting</span>
              ) : sharedLocation ? (
                <span>
                  {sharedLocation.isLastKnown ? 'Last Known: ' : 'Live: '}
                  {sharedLocation.lat.toFixed(5)}, {sharedLocation.lon.toFixed(5)}
                </span>
              ) : (
                <span>GPS Unavailable</span>
              )}
            </div>
          </div>
          <div>
            <span className="font-semibold text-slate-400">Heart Rate: </span>
            {hrEval?.reliable && hrEval.bpm != null ? (
              <span>
                {hrEval.bpm} bpm ({hrEval.source === 'ble_sensor' ? 'BLE Watch' : 'Manual Demo'})
              </span>
            ) : (
              <span>Unavailable</span>
            )}
          </div>
        </div>

        {/* Immediate Fallback Action Buttons */}
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {effectiveSmsHref && (
            <a
              href={effectiveSmsHref}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300"
            >
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
              Send SMS to {settings?.contactName || 'Contact'}{displayPhone ? ` (${displayPhone})` : ''}
            </a>
          )}
          {alertDelivery?.alertMessage && (
            <button
              type="button"
              onClick={async () => {
                const payload = displayPhone
                  ? `To: ${displayPhone}\n\n${alertDelivery.alertMessage}`
                  : alertDelivery.alertMessage;
                try {
                  await navigator.clipboard?.writeText(payload);
                  setCopiedSms(true);
                  setTimeout(() => setCopiedSms(false), 2500);
                } catch {
                  // ignore clipboard failure
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/25"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              {copiedSms ? 'Copied Number & Alert!' : 'Copy Number & Alert'}
            </button>
          )}
          {alertDelivery?.telHref && (
            <a
              href={alertDelivery.telHref}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-600 bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
            >
              <Phone className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              Call {settings?.contactName || 'Contact'}
            </a>
          )}
          <a
            href="tel:108"
            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-rose-500"
          >
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            Call 108 Emergency
          </a>
        </div>

        {/* Verified Nearby Emergency Facilities (User chooses whether to route!) */}
        {nearbyFacilities.length > 0 && (
          <div className="mt-2.5 border-t border-slate-800 pt-2">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-cyan-200">
              <Hospital className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              Verified Nearby Medical & AC Shelters (tap to view or route)
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {nearbyFacilities.slice(0, 4).map((fac) => {
                const isSel = selectedFacility?.id === fac.id;
                return (
                  <div
                    key={fac.id || fac.name}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-[11px] ${
                      isSel
                        ? 'border-cyan-400 bg-cyan-500/20 text-white'
                        : 'border-slate-800 bg-slate-900/80 text-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onFocusFacilityOnMap?.(fac)}
                      className="min-w-0 text-left"
                    >
                      <div className="truncate font-semibold">{fac.name}</div>
                      <div className="truncate text-[10px] text-slate-400">
                        {fac.category_label} · {formatMeters(fac.distance_m)}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRouteToFacility?.(fac)}
                      aria-label={`Get directions to ${fac.name}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-cyan-500 px-2 py-1 text-[10px] font-bold text-slate-950 hover:bg-cyan-400"
                    >
                      <Navigation className="h-3 w-3" aria-hidden="true" />
                      Route
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
