const EARTH_RADIUS_M = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function isValidLatLon(lat, lon) {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function normalizePoint(pt) {
  if (!pt) return null;
  if (Array.isArray(pt) && pt.length >= 2) {
    // GeoJSON coordinates are [lon, lat]
    const lon = Number(pt[0]);
    const lat = Number(pt[1]);
    return isValidLatLon(lat, lon) ? { lat, lon } : null;
  }
  if (typeof pt === 'object') {
    const lat = Number(pt.lat ?? pt.latitude);
    const lon = Number(pt.lon ?? pt.lng ?? pt.longitude);
    return isValidLatLon(lat, lon) ? { lat, lon } : null;
  }
  return null;
}

export function haversineDistanceM(a, b) {
  const p1 = normalizePoint(a);
  const p2 = normalizePoint(b);
  if (!p1 || !p2) return 0;

  const dLat = (p2.lat - p1.lat) * DEG_TO_RAD;
  const dLon = (p2.lon - p1.lon) * DEG_TO_RAD;
  const lat1 = p1.lat * DEG_TO_RAD;
  const lat2 = p2.lat * DEG_TO_RAD;

  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(Math.max(0, h))));
}

export function bearingDeg(a, b) {
  const p1 = normalizePoint(a);
  const p2 = normalizePoint(b);
  if (!p1 || !p2) return 0;

  const lat1 = p1.lat * DEG_TO_RAD;
  const lat2 = p2.lat * DEG_TO_RAD;
  const dLon = (p2.lon - p1.lon) * DEG_TO_RAD;

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360;
}

/**
 * Signed smallest angular difference in [-180, 180] from `fromDeg` to `toDeg`.
 */
export function angleDiffDeg(fromDeg, toDeg) {
  if (!Number.isFinite(fromDeg) || !Number.isFinite(toDeg)) return 0;
  return (((toDeg - fromDeg + 540) % 360) - 180);
}

export function absAngleDiffDeg(aDeg, bDeg) {
  return Math.abs(angleDiffDeg(aDeg, bDeg));
}

export function projectPointOntoSegment(point, segStart, segEnd) {
  const p = normalizePoint(point);
  const a = normalizePoint(segStart);
  const b = normalizePoint(segEnd);
  if (!p || !a || !b) return null;

  const refLatRad = ((a.lat + b.lat) * 0.5) * DEG_TO_RAD;
  const cosLat = Math.max(0.15, Math.cos(refLatRad));
  const mPerDegLat = EARTH_RADIUS_M * DEG_TO_RAD;
  const mPerDegLon = EARTH_RADIUS_M * DEG_TO_RAD * cosLat;

  const ax = 0;
  const ay = 0;
  const bx = (b.lon - a.lon) * mPerDegLon;
  const by = (b.lat - a.lat) * mPerDegLat;
  const px = (p.lon - a.lon) * mPerDegLon;
  const py = (p.lat - a.lat) * mPerDegLat;

  const segLenSq = bx * bx + by * by;
  let t = 0;
  if (segLenSq > 1e-6) {
    t = Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / segLenSq));
  }

  const projX = ax + t * bx;
  const projY = ay + t * by;
  const projLat = a.lat + projY / mPerDegLat;
  const projLon = a.lon + projX / mPerDegLon;
  const distanceM = Math.hypot(px - projX, py - projY);
  const segLengthM = Math.sqrt(segLenSq);

  return {
    lat: projLat,
    lon: projLon,
    t,
    distanceM,
    segLengthM,
    bearingDeg: segLengthM > 0.25 ? bearingDeg(a, b) : 0,
  };
}

function sliceCoordsByDistance(segments, startM, endM) {
  if (!segments.length) return [];
  const sM = Math.max(0, startM);
  const eM = Math.max(sM, endM);
  const out = [];

  for (const seg of segments) {
    if (seg.cumEnd < sM) continue;
    if (seg.cumStart > eM && out.length > 0) break;

    if (out.length === 0) {
      if (seg.lengthM > 0 && sM > seg.cumStart) {
        const frac = Math.min(1, Math.max(0, (sM - seg.cumStart) / seg.lengthM));
        out.push([
          seg.start.lon + frac * (seg.end.lon - seg.start.lon),
          seg.start.lat + frac * (seg.end.lat - seg.start.lat),
        ]);
      } else {
        out.push([seg.start.lon, seg.start.lat]);
      }
    }

    if (seg.cumEnd <= eM) {
      out.push([seg.end.lon, seg.end.lat]);
    } else {
      const frac = seg.lengthM > 0 ? Math.min(1, Math.max(0, (eM - seg.cumStart) / seg.lengthM)) : 0;
      out.push([
        seg.start.lon + frac * (seg.end.lon - seg.start.lon),
        seg.start.lat + frac * (seg.end.lat - seg.start.lat),
      ]);
      break;
    }
  }

  return out;
}

export function buildRouteIndex(coords = [], navigationSteps = []) {
  let cleanCoords = [];
  if (Array.isArray(coords)) {
    for (const c of coords) {
      const p = normalizePoint(c);
      if (!p) continue;
      const last = cleanCoords[cleanCoords.length - 1];
      if (!last || Math.abs(last[0] - p.lon) > 1e-8 || Math.abs(last[1] - p.lat) > 1e-8) {
        cleanCoords.push([p.lon, p.lat]);
      }
    }
  }

  if (cleanCoords.length < 2 && Array.isArray(navigationSteps)) {
    for (const step of navigationSteps) {
      if (Array.isArray(step?.geometry)) {
        for (const c of step.geometry) {
          const p = normalizePoint(c);
          if (!p) continue;
          const last = cleanCoords[cleanCoords.length - 1];
          if (!last || Math.abs(last[0] - p.lon) > 1e-8 || Math.abs(last[1] - p.lat) > 1e-8) {
            cleanCoords.push([p.lon, p.lat]);
          }
        }
      } else {
        const s = normalizePoint(step?.start_location);
        const e = normalizePoint(step?.end_location);
        if (s) cleanCoords.push([s.lon, s.lat]);
        if (e) cleanCoords.push([e.lon, e.lat]);
      }
    }
  }

  const segments = [];
  let cumDist = 0;
  for (let i = 0; i < cleanCoords.length - 1; i += 1) {
    const start = { lon: cleanCoords[i][0], lat: cleanCoords[i][1] };
    const end = { lon: cleanCoords[i + 1][0], lat: cleanCoords[i + 1][1] };
    const lengthM = haversineDistanceM(start, end);
    segments.push({
      index: i,
      start,
      end,
      lengthM,
      cumStart: cumDist,
      cumEnd: cumDist + lengthM,
      bearingDeg: lengthM > 0.25 ? bearingDeg(start, end) : (segments[segments.length - 1]?.bearingDeg ?? 0),
    });
    cumDist += lengthM;
  }

  const totalDistanceM = cumDist;
  const normalizedSteps = [];
  let rollingM = 0;
  let totalDurationS = 0;

  for (let i = 0; i < (navigationSteps || []).length; i += 1) {
    const raw = navigationSteps[i] || {};
    const distM = Math.max(0, Number(raw.distance_m ?? 0));
    const cumStart = raw.cumulative_start_m != null ? Number(raw.cumulative_start_m) : rollingM;
    const cumEnd = raw.cumulative_end_m != null ? Number(raw.cumulative_end_m) : cumStart + distM;
    rollingM = Math.max(rollingM, cumEnd);

    const startLoc =
      normalizePoint(raw.start_location) ||
      (cleanCoords.length ? { lon: cleanCoords[0][0], lat: cleanCoords[0][1] } : null);
    const endLoc =
      normalizePoint(raw.end_location) ||
      startLoc;

    const durationS = Number(raw.duration_s ?? (distM > 0 ? distM / 1.35 : 0));
    totalDurationS += Math.max(0, durationS);

    const stepGeom =
      Array.isArray(raw.geometry) && raw.geometry.length >= 2
        ? raw.geometry
        : sliceCoordsByDistance(segments, cumStart, cumEnd);

    normalizedSteps.push({
      ...raw,
      index: raw.index ?? i,
      step_id: raw.step_id || `step-${i}`,
      maneuver_type: raw.maneuver_type || (raw.type === 'arrive' ? 'ARRIVE' : raw.type === 'pitstop' ? 'PITSTOP' : 'STRAIGHT'),
      distance_m: distM,
      duration_s: durationS,
      cumulative_start_m: cumStart,
      cumulative_end_m: cumEnd,
      start_location: startLoc,
      end_location: endLoc,
      geometry: stepGeom,
    });
  }

  if (totalDurationS <= 0 && totalDistanceM > 0) {
    totalDurationS = totalDistanceM / 1.35;
  }

  return {
    coords: cleanCoords,
    segments,
    steps: normalizedSteps,
    totalDistanceM,
    totalDurationS,
  };
}

export function findNextManeuverIndex(steps, progressM, currentActiveIndex = 0) {
  if (!steps || steps.length === 0) {
    return { activeStepIndex: -1, nextManeuverIndex: -1 };
  }

  // Locate active step whose [cumulative_start_m, cumulative_end_m] spans progressM
  let activeIdx = Math.max(0, Math.min(currentActiveIndex, steps.length - 1));
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.maneuver_type === 'ARRIVE') {
      if (progressM >= step.cumulative_start_m - 1) {
        activeIdx = i;
        break;
      }
      continue;
    }
    if (step.maneuver_type === 'DEPART' && step.distance_m <= 1 && progressM > 5) {
      continue;
    }
    if (progressM <= step.cumulative_end_m + 0.5 || i === steps.length - 1) {
      activeIdx = i;
      break;
    }
  }

  const activeStep = steps[activeIdx];
  let nextIdx = activeIdx;

  // If the user is actively walking along a segment step past its initial entry,
  // the next maneuver is the following non-trivial maneuver (turn, pitstop, or arrive).
  if (activeStep && activeIdx < steps.length - 1) {
    const intoStepM = progressM - activeStep.cumulative_start_m;
    if (
      activeStep.maneuver_type === 'DEPART' ||
      activeStep.maneuver_type === 'STRAIGHT' ||
      intoStepM > 10 ||
      activeStep.distance_m > 12
    ) {
      nextIdx = activeIdx + 1;
    }
  }

  // Skip zero-distance DEPART if somehow selected as next maneuver after moving
  if (steps[nextIdx]?.maneuver_type === 'DEPART' && progressM > 3 && nextIdx < steps.length - 1) {
    nextIdx += 1;
  }

  return {
    activeStepIndex: activeIdx,
    nextManeuverIndex: Math.min(steps.length - 1, nextIdx),
  };
}

export function matchLocationToRoute(
  routeIndex,
  gpsFix,
  { minSegmentIndex = 0, activeStepIndex = 0, headingDeg = null } = {},
) {
  if (!routeIndex || !routeIndex.segments.length) return null;
  const p = normalizePoint(gpsFix);
  if (!p) return null;

  const segs = routeIndex.segments;
  const searchStart = Math.max(0, Math.min(minSegmentIndex, segs.length - 1));
  let best = null;
  let bestScore = Infinity;

  const evaluateRange = (fromIdx, toIdx) => {
    for (let i = fromIdx; i <= toIdx; i += 1) {
      const seg = segs[i];
      const proj = projectPointOntoSegment(p, seg.start, seg.end);
      if (!proj) continue;

      let penalty = 0;
      if (Number.isFinite(headingDeg) && seg.lengthM > 1) {
        const diff = absAngleDiffDeg(headingDeg, seg.bearingDeg);
        // Penalize opposite-direction overlap only mildly unless very close
        penalty += (diff / 180) * 12;
      }
      const score = proj.distanceM + penalty;
      if (score < bestScore) {
        bestScore = score;
        best = { seg, proj };
      }
    }
  };

  // Search forward window first to prevent jumping backward on self-intersecting routes
  const windowEnd = Math.min(segs.length - 1, searchStart + 35);
  evaluateRange(searchStart, windowEnd);

  // Fallback to full route if nothing close was found in window
  if (!best || best.proj.distanceM > 45) {
    evaluateRange(0, segs.length - 1);
  }

  if (!best) return null;

  const progressM = best.seg.cumStart + best.proj.t * best.seg.lengthM;
  const remainingDistanceM = Math.max(0, routeIndex.totalDistanceM - progressM);
  const fracRemaining =
    routeIndex.totalDistanceM > 0 ? remainingDistanceM / routeIndex.totalDistanceM : 0;
  const remainingDurationS = Math.max(0, routeIndex.totalDurationS * fracRemaining);

  const { activeStepIndex: resolvedActiveIdx, nextManeuverIndex } = findNextManeuverIndex(
    routeIndex.steps,
    progressM,
    activeStepIndex,
  );

  const activeStep = routeIndex.steps[resolvedActiveIdx] || null;
  const nextManeuver = routeIndex.steps[nextManeuverIndex] || null;

  const nextManeuverAnchorM = nextManeuver ? nextManeuver.cumulative_start_m : routeIndex.totalDistanceM;
  const distToNextManeuverM = Math.max(0, nextManeuverAnchorM - progressM);

  const activeStepGeometry =
    activeStep && Array.isArray(activeStep.geometry) && activeStep.geometry.length >= 2
      ? activeStep.geometry
      : sliceCoordsByDistance(
          segs,
          activeStep?.cumulative_start_m ?? progressM,
          activeStep?.cumulative_end_m ?? routeIndex.totalDistanceM,
        );

  const nextTurnLocation =
    nextManeuver?.start_location ||
    (routeIndex.coords.length
      ? {
          lon: routeIndex.coords[routeIndex.coords.length - 1][0],
          lat: routeIndex.coords[routeIndex.coords.length - 1][1],
        }
      : null);

  return {
    rawLocation: p,
    snappedLocation: { lat: best.proj.lat, lon: best.proj.lon },
    snappedLngLat: [best.proj.lon, best.proj.lat],
    segmentIndex: best.seg.index,
    bearingDeg: best.seg.bearingDeg,
    progressM,
    crossTrackErrorM: best.proj.distanceM,
    remainingDistanceM,
    remainingDurationS,
    activeStepIndex: resolvedActiveIdx,
    nextManeuverIndex,
    activeStep,
    nextManeuver,
    activeStepGeometry,
    nextTurnLocation,
    distToNextManeuverM,
  };
}

