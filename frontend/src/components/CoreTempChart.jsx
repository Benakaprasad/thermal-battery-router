import React, { useMemo } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, CheckCircle2, Thermometer } from 'lucide-react';

function mergeSeriesForChart(fastestSeries = [], safeSeries = []) {
  const buckets = new Map();

  for (const pt of fastestSeries) {
    const key = Math.round(pt.distance_m / 40) * 40;
    const existing = buckets.get(key) || { distance_m: key };
    existing.fastest_tcore = pt.tcore_c;
    buckets.set(key, existing);
  }

  for (const pt of safeSeries) {
    const key = pt.is_pitstop ? Math.round(pt.distance_m) + 1 : Math.round(pt.distance_m / 40) * 40;
    const existing = buckets.get(key) || { distance_m: Math.round(pt.distance_m) };
    existing.safe_tcore = pt.tcore_c;
    if (pt.is_pitstop) existing.pitstop_name = pt.pitstop_name;
    buckets.set(key, existing);
  }

  return Array.from(buckets.values()).sort((a, b) => a.distance_m - b.distance_m);
}

export default function CoreTempChart({ routeData, simState }) {
  const safeLimit = routeData?.clinical_profile?.safe_tcore_c ?? 38.2;
  const fastest = routeData?.routes?.fastest_direct;
  const safe = routeData?.routes?.safe_route;
  const pitstops = routeData?.selected_pitstops || [];

  const chartData = useMemo(
    () => mergeSeriesForChart(fastest?.series, safe?.series),
    [fastest, safe]
  );

  if (!routeData) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-slate-800 bg-slate-900/70 p-4 text-xs text-slate-400">
        Loading simulated core body temperature curve…
      </div>
    );
  }

  return (
    <section
      aria-labelledby="tcore-chart-heading"
      className="flex h-full flex-col rounded-xl border border-slate-800/90 bg-slate-900/90 p-3.5"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="tcore-chart-heading" className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-200 uppercase">
            <Thermometer className="h-4 w-4 text-rose-400" aria-hidden="true" />
            Simulated Core Body Temp (T_core) Along Walk
          </h2>
          <p className="text-[11px] text-slate-400">
            Physiological proxy model · Safe ceiling:{' '}
            <span className="font-mono font-semibold text-rose-300">{safeLimit.toFixed(1)}°C</span>
          </p>
        </div>

        <div className="flex items-center gap-2 text-[11px]" aria-live="polite">
          {fastest?.breached ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 font-medium text-rose-200">
              <AlertTriangle className="h-3 w-3 text-rose-400" aria-hidden="true" />
              Direct breaches at {Math.round(fastest.breach_point?.distance_m ?? 0)}m ({fastest.peak_tcore_c.toFixed(1)}°C)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 font-medium text-emerald-200">
              <CheckCircle2 className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              Direct route safe ({fastest?.peak_tcore_c.toFixed(1)}°C)
            </span>
          )}

          {pitstops.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-0.5 font-medium text-cyan-200">
              {routeData?.stop_duration_min || 5}m Stop: {pitstops[0].name} → {safe?.peak_tcore_c.toFixed(1)}°C
            </span>
          )}
        </div>
      </div>

      <div className="h-[220px] min-h-[200px] w-full flex-1 lg:h-auto">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={chartData} margin={{ top: 8, right: 16, left: -10, bottom: 2 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
            <XAxis
              dataKey="distance_m"
              type="number"
              domain={[0, 'dataMax']}
              stroke="#64748b"
              tick={{ fill: '#94a3b8', fontSize: 10 }}
              tickFormatter={(v) => `${v}m`}
            />
            <YAxis
              domain={[36.8, 39.2]}
              stroke="#64748b"
              tick={{ fill: '#94a3b8', fontSize: 10 }}
              tickFormatter={(v) => `${v.toFixed(1)}°`}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: '#0f172a',
                borderColor: '#334155',
                borderRadius: '0.5rem',
                fontSize: '11px',
                color: '#f1f5f9',
              }}
              labelFormatter={(label) => `Distance: ${label} m`}
              formatter={(value, name) => [`${Number(value).toFixed(2)} °C`, name]}
            />
            <Legend wrapperStyle={{ fontSize: '11px' }} />
            <ReferenceLine
              y={safeLimit}
              stroke="#f43f5e"
              strokeDasharray="5 4"
              strokeWidth={1.5}
              label={{
                value: `Clinical Danger (${safeLimit.toFixed(1)}°C)`,
                position: 'insideTopRight',
                fill: '#fda4af',
                fontSize: 10,
              }}
            />
            <Line
              type="monotone"
              dataKey="fastest_tcore"
              name="Standard Fastest Route"
              stroke="#ef4444"
              strokeWidth={2}
              strokeDasharray="5 3"
              dot={false}
              connectNulls
            />
            <Line
              type="monotone"
              dataKey="safe_tcore"
              name={pitstops.length > 0 ? 'Pitstop Rescue Route' : 'Coolest Safe Route'}
              stroke="#10b981"
              strokeWidth={2.75}
              dot={false}
              connectNulls
            />

            {simState?.fast && (
              <ReferenceDot
                x={simState.fast.distanceM}
                y={simState.fast.tcoreC}
                r={5}
                fill="#ef4444"
                stroke="#ffffff"
                strokeWidth={2}
                isFront
              />
            )}
            {simState?.safe && (
              <ReferenceDot
                x={simState.safe.distanceM}
                y={simState.safe.tcoreC}
                r={5.5}
                fill={simState.safe.isCoolingStop ? '#06b6d4' : '#10b981'}
                stroke="#ffffff"
                strokeWidth={2}
                isFront
              />
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
