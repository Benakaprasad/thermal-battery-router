import React, { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  Footprints,
  MessageSquareShare,
  RotateCcw,
  Send,
  Signal,
  Smartphone,
  Snowflake,
  Trees,
} from 'lucide-react';
import { dispatchPhcWebhook } from '../api/client';

export default function SmsAlertDrawer({
  routeData,
  wardAlerts,
  cityId,
  onReportPitstop,
  reportedClosedIds,
  onRestorePitstop,
}) {
  const [activeTab, setActiveTab] = useState('sms');
  const [sentPing, setSentPing] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookStatus, setWebhookStatus] = useState('');

  const sms = routeData?.sms;
  const phcAlert = routeData?.phc_alert;
  const thermalDesert = routeData?.thermal_desert;
  const turnSteps = routeData?.turn_steps || [];
  const selectedPitstops = routeData?.selected_pitstops || [];
  const alertsList = wardAlerts?.alerts || [];
  const roiBlocks = wardAlerts?.municipal_roi_blocks || [];

  const handleDispatchDemo = () => {
    setSentPing(true);
    setTimeout(() => setSentPing(false), 2500);
  };

  const handleSendWebhook = async (e) => {
    e.preventDefault();
    const payload = phcAlert || alertsList[0];
    if (!webhookUrl.trim() || !payload) return;
    setWebhookStatus('Sending…');
    try {
      const res = await dispatchPhcWebhook({
        webhook_url: webhookUrl.trim(),
        city_id: cityId,
        alert_payload: payload,
      });
      setWebhookStatus(res.dispatched ? `Sent (HTTP ${res.status_code})` : `HTTP ${res.status_code}`);
    } catch (err) {
      setWebhookStatus(err.message);
    }
  };

  const smsHref = sms ? `sms:?body=${encodeURIComponent(sms.sms_text)}` : '#';

  return (
    <section
      aria-label="2G SMS, Turn-by-Turn Steps, and Primary Health Center Telemetry"
      className="flex h-full flex-col rounded-xl border border-slate-800/90 bg-slate-900/90 p-3.5"
    >
      {/* Tab Switcher */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div role="tablist" aria-label="Route Output Views" className="flex flex-wrap gap-1">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sms'}
            onClick={() => setActiveTab('sms')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-emerald-400 ${
              activeTab === 'sms'
                ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            2G SMS
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'steps'}
            onClick={() => setActiveTab('steps')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-cyan-400 ${
              activeTab === 'steps'
                ? 'bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-500/40'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            <Footprints className="h-3.5 w-3.5" aria-hidden="true" />
            Steps ({turnSteps.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'phc'}
            onClick={() => setActiveTab('phc')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-amber-400 ${
              activeTab === 'phc'
                ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
            PHC Surge & ROI
            {thermalDesert && (
              <span className="ml-1 inline-block h-2 w-2 rounded-full bg-rose-500" aria-label="Thermal Desert Active" />
            )}
          </button>
        </div>

        {sms && activeTab === 'sms' && (
          <span className="font-mono text-[10px] font-semibold text-emerald-300">
            {sms.char_count}/{sms.max_chars} chars · 1 SMS
          </span>
        )}
      </div>

      {activeTab === 'sms' ? (
        <div className="flex flex-1 flex-col justify-between gap-2.5">
          <div className="rounded-xl border-2 border-slate-700 bg-slate-950 p-3 shadow-inner">
            <div className="mb-2 flex items-center justify-between border-b border-slate-800 pb-1.5 font-mono text-[10px] text-emerald-400">
              <span className="flex items-center gap-1">
                <Signal className="h-3 w-3" aria-hidden="true" />
                2G GSM · USSD {sms?.ussd_shortcode || '*99*4328#'}
              </span>
              <span className="text-slate-400">ZERO DATA REQUIRED</span>
            </div>
            <p className="font-mono text-xs leading-relaxed text-emerald-200">
              {sms ? sms.sms_text : 'Select a route to compile <160-character 2G turn-by-turn pitstop SMS.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <a
              href={smsHref}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
            >
              <MessageSquareShare className="h-3.5 w-3.5" aria-hidden="true" />
              Open Phone SMS App
            </a>

            <button
              type="button"
              onClick={handleDispatchDemo}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300"
            >
              {sentPing ? (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  SMS Queued
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  Test 2G Dispatch
                </>
              )}
            </button>
          </div>
        </div>
      ) : activeTab === 'steps' ? (
        <div className="flex flex-1 flex-col gap-2 overflow-hidden">
          {selectedPitstops.length > 0 && (
            <div className="flex flex-col gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-cyan-100">
                  Stop: <strong>{selectedPitstops[0].name}</strong> ({selectedPitstops[0].category_label})
                </span>
                <button
                  type="button"
                  onClick={() => onReportPitstop(selectedPitstops[0])}
                  className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/25"
                >
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  Report Closed / Dry (Reroute)
                </button>
              </div>
              {selectedPitstops[0].pitstop_rationale && (
                <p className="text-[10px] text-cyan-200/90">{selectedPitstops[0].pitstop_rationale}</p>
              )}
            </div>
          )}

          {reportedClosedIds.length > 0 && (
            <div className="flex items-center justify-between rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[10px] text-amber-200">
              <span>{reportedClosedIds.length} pitstop(s) blacklisted as closed/dry</span>
              <button
                type="button"
                onClick={onRestorePitstop}
                className="inline-flex items-center gap-1 font-semibold underline hover:text-white"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Reset
              </button>
            </div>
          )}

          <ol className="flex flex-1 flex-col gap-1.5 overflow-y-auto pr-1 text-xs">
            {turnSteps.map((step, idx) => (
              <li
                key={`${step.street_name}-${idx}`}
                className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${
                  step.type === 'pitstop'
                    ? 'border-cyan-500/50 bg-cyan-500/12 text-cyan-100'
                    : 'border-slate-800 bg-slate-950/60 text-slate-200'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {step.type === 'pitstop' ? (
                    <Snowflake className="h-3.5 w-3.5 shrink-0 text-cyan-400" aria-hidden="true" />
                  ) : (
                    <span className="w-5 shrink-0 font-mono text-[10px] font-bold text-emerald-400">
                      {step.direction}
                    </span>
                  )}
                  <span className="truncate font-medium">
                    {step.type === 'pitstop' ? `5m Cooling Stop: ${step.street_name}` : step.street_name}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-slate-400">
                  {step.type === 'pitstop'
                    ? `-${Number(step.cooling_drop_c).toFixed(2)}°C`
                    : `${Math.round(step.distance_m)}m · ${step.shade_pct}% shade`}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto pr-1 text-xs">
          <div
            className={`rounded-lg border p-2.5 ${
              thermalDesert
                ? 'border-rose-500/60 bg-rose-500/15 text-rose-100'
                : phcAlert
                  ? 'border-amber-500/50 bg-amber-500/10 text-amber-100'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            }`}
          >
            <div className="flex items-center justify-between font-semibold">
              <span>
                {thermalDesert
                  ? 'THERMAL DESERT: PHC Surge Alert Triggered'
                  : phcAlert
                    ? 'Route Risk Mitigated via Pitstop (PHC Watch)'
                    : 'Corridor Within Safe Clinical Budget'}
              </span>
              <span className="font-mono text-[10px]">
                {phcAlert ? `${phcAlert.wire_bytes}B payload` : '0 alerts'}
              </span>
            </div>
            {(phcAlert || alertsList[0]) && (
              <p className="mt-1 text-[11px] opacity-90">
                {(phcAlert || alertsList[0]).nearest_phc} · {(phcAlert || alertsList[0]).recommended_phc_prep}
              </p>
            )}
          </div>

          <form onSubmit={handleSendWebhook} className="flex flex-wrap items-center gap-1.5">
            <label htmlFor="phc-webhook-url" className="sr-only">
              PHC Webhook URL
            </label>
            <input
              id="phc-webhook-url"
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="Webhook URL (ntfy.sh / Slack / Discord)"
              className="min-w-[160px] flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-base text-slate-200 placeholder:text-slate-500 sm:text-[11px]"
            />
            <button
              type="submit"
              disabled={!webhookUrl.trim()}
              className="rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
            >
              Send Webhook
            </button>
            {webhookStatus && <span className="text-[10px] text-amber-300">{webhookStatus}</span>}
          </form>

          <div>
            <h3 className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <Trees className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              Top Unshaded 100m Blocks (City Planner ROI)
            </h3>
            <ul className="space-y-1.5">
              {roiBlocks.slice(0, 3).map((block) => (
                <li
                  key={block.street_name}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5"
                >
                  <div>
                    <div className="font-medium text-slate-200">{block.street_name}</div>
                    <div className="text-[10px] text-slate-400">{block.recommended_action}</div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-[11px] font-bold text-rose-300">{block.shade_pct}% shade</div>
                    <div className="text-[10px] text-emerald-300">-{block.est_tcore_reduction_c}°C ROI</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
