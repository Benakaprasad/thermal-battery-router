/**
 * Helpers to interpolate walker coordinates and simulated Core Temp (T_core)
 * along a route by simulated elapsed minutes (simTimeMin).
 */

function haversineMeters(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function buildCumulativeCoords(coords = []) {
  if (!coords.length) return [];
  const out = [{ lon: coords[0][0], lat: coords[0][1], cumDist: 0 }];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1], coords[i]);
    out.push({ lon: coords[i][0], lat: coords[i][1], cumDist: total });
  }
  return out;
}

export function coordAtDistance(cumCoords, targetDistM) {
  if (!cumCoords.length) return null;
  if (targetDistM <= 0) return [cumCoords[0].lon, cumCoords[0].lat];
  const last = cumCoords[cumCoords.length - 1];
  if (targetDistM >= last.cumDist) return [last.lon, last.lat];

  // Binary search segment
  let lo = 0;
  let hi = cumCoords.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumCoords[mid].cumDist <= targetDistM) lo = mid;
    else hi = mid;
  }
  const p0 = cumCoords[lo];
  const p1 = cumCoords[hi];
  const span = Math.max(1e-6, p1.cumDist - p0.cumDist);
  const t = Math.max(0, Math.min(1, (targetDistM - p0.cumDist) / span));
  return [p0.lon + t * (p1.lon - p0.lon), p0.lat + t * (p1.lat - p0.lat)];
}

export function stateAtTime(route, cumCoords, simTimeMin, safeLimitC) {
  if (!route || !route.series?.length || !cumCoords.length) return null;
  const series = route.series;
  const maxTime = series[series.length - 1].elapsed_min;
  const clampedTime = Math.max(0, Math.min(maxTime, simTimeMin));

  // Find segment in series by elapsed_min
  let idx = 0;
  while (idx < series.length - 2 && series[idx + 1].elapsed_min < clampedTime) {
    idx++;
  }
  const s0 = series[idx];
  const s1 = series[Math.min(series.length - 1, idx + 1)];
  const dt = Math.max(1e-6, s1.elapsed_min - s0.elapsed_min);
  const frac = Math.max(0, Math.min(1, (clampedTime - s0.elapsed_min) / dt));

  const distanceM = s0.distance_m + frac * (s1.distance_m - s0.distance_m);
  const tcoreC = s0.tcore_c + frac * (s1.tcore_c - s0.tcore_c);
  const isCoolingStop = Boolean(s1.is_pitstop && Math.abs(s1.distance_m - s0.distance_m) < 1.0 && clampedTime < s1.elapsed_min);
  const coolingTotalMin = isCoolingStop ? Math.max(1, s1.elapsed_min - s0.elapsed_min) : 0;
  const coolingRemainingMin = isCoolingStop ? Math.max(0, s1.elapsed_min - clampedTime) : 0;

  const totalGeomDist = cumCoords[cumCoords.length - 1].cumDist;
  const totalRouteDist = Math.max(1, route.distance_m || totalGeomDist);
  const scaledGeomDist = (distanceM / totalRouteDist) * totalGeomDist;
  const lngLat = coordAtDistance(cumCoords, scaledGeomDist);

  return {
    lngLat,
    distanceM,
    tcoreC,
    elapsedMin: clampedTime,
    finished: simTimeMin >= maxTime,
    breached: tcoreC > safeLimitC,
    isCoolingStop,
    coolingTotalMin,
    coolingRemainingMin,
    pitstopName: isCoolingStop ? s1.pitstop_name : null,
  };
}
