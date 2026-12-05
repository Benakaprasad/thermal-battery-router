import { buildRouteIndex, isValidLatLon, matchLocationToRoute } from './geo.js';
import { VOICE_PRIORITY } from './voiceManager.js';

export const NAV_STATUS = Object.freeze({
  IDLE: 'IDLE',
  NAVIGATING: 'NAVIGATING',
  PAUSED: 'PAUSED',
  REROUTING: 'REROUTING',
  AT_PITSTOP: 'AT_PITSTOP',
  ARRIVED: 'ARRIVED',
  GPS_LOST: 'GPS_LOST',
  ERROR: 'ERROR',
});

function roundMetersForSpeech(meters) {
  const m = Math.max(0, Math.round(meters));
  if (m >= 1000) {
    const km = (m / 1000).toFixed(1);
    return `${km} kilometres`;
  }
  if (m >= 100) return `${Math.round(m / 10) * 10} metres`;
  if (m >= 25) return `${Math.round(m / 5) * 5} metres`;
  return `${m} metres`;
}

function maneuverVerbPhrase(step) {
  if (!step) return 'Continue straight';
  const type = step.maneuver_type || 'STRAIGHT';
  const road = step.road_name ? ` onto ${step.road_name}` : '';
  switch (type) {
    case 'TURN_LEFT':
      return `Turn left${road}`;
    case 'TURN_RIGHT':
      return `Turn right${road}`;
    case 'SLIGHT_LEFT':
      return `Bear slight left${road}`;
    case 'SLIGHT_RIGHT':
      return `Bear slight right${road}`;
    case 'SHARP_LEFT':
      return `Make a sharp left turn${road}`;
    case 'SHARP_RIGHT':
      return `Make a sharp right turn${road}`;
    case 'UTURN':
      return `Make a U-turn when safe${road}`;
    case 'FORK_LEFT':
      return `Take the left fork${road}`;
    case 'FORK_RIGHT':
      return `Take the right fork${road}`;
    case 'KEEP_LEFT':
      return `Keep left${road}`;
    case 'KEEP_RIGHT':
      return `Keep right${road}`;
    case 'ROUNDABOUT': {
      const exitOrdinal = step.roundabout_exit ? `exit ${step.roundabout_exit}` : 'the exit';
      return `At the roundabout, take ${exitOrdinal}${road}`;
    }
    case 'MERGE':
      return `Merge${road || ' ahead'}`;
    case 'PITSTOP':
      return `Stop at cooling point, ${step.road_name || step.street_name || 'Cooling Shelter'}`;
    case 'ARRIVE':
      return step.instruction || 'You will arrive at your destination';
    default:
      return step.road_name ? `Continue straight onto ${step.road_name}` : 'Continue straight';
  }
}

function maneuverInDistancePhrase(step, distPhrase) {
  if (!step) return `Continue straight for ${distPhrase}`;
  const type = step.maneuver_type || 'STRAIGHT';
  const road = step.road_name ? ` onto ${step.road_name}` : '';
  switch (type) {
    case 'TURN_LEFT':
      return `Turn left in ${distPhrase}${road}`;
    case 'TURN_RIGHT':
      return `Turn right in ${distPhrase}${road}`;
    case 'SLIGHT_LEFT':
      return `Bear slight left in ${distPhrase}${road}`;
    case 'SLIGHT_RIGHT':
      return `Bear slight right in ${distPhrase}${road}`;
    case 'SHARP_LEFT':
      return `Make a sharp left turn in ${distPhrase}${road}`;
    case 'SHARP_RIGHT':
      return `Make a sharp right turn in ${distPhrase}${road}`;
    case 'UTURN':
      return `Make a U-turn when safe in ${distPhrase}${road}`;
    case 'FORK_LEFT':
      return `Take the left fork in ${distPhrase}${road}`;
    case 'FORK_RIGHT':
      return `Take the right fork in ${distPhrase}${road}`;
    case 'KEEP_LEFT':
      return `Keep left in ${distPhrase}${road}`;
    case 'KEEP_RIGHT':
      return `Keep right in ${distPhrase}${road}`;
    case 'ROUNDABOUT': {
      const exitOrdinal = step.roundabout_exit ? `exit ${step.roundabout_exit}` : 'the exit';
      return `In ${distPhrase}, at the roundabout, take ${exitOrdinal}${road}`;
    }
    default:
      return `${maneuverVerbPhrase(step)} in ${distPhrase}`;
  }
}

export class NavigationEngine {
  constructor({
    voiceManager = null,
    hapticFn = null,
    onStateChange = null,
    onRerouteNeeded = null,
    rerouteThresholdM = 35,
    rerouteConsecutiveFixes = 3,
    rerouteCooldownMs = 10000,
    gpsTimeoutMs = 15000,
    reassuranceIntervalM = 180,
  } = {}) {
    this.voiceManager = voiceManager;
    this.hapticFn = hapticFn;
    this.onStateChange = onStateChange;
    this.onRerouteNeeded = onRerouteNeeded;
    this.rerouteThresholdM = rerouteThresholdM;
    this.rerouteConsecutiveFixes = rerouteConsecutiveFixes;
    this.rerouteCooldownMs = rerouteCooldownMs;
    this.gpsTimeoutMs = gpsTimeoutMs;
    this.reassuranceIntervalM = reassuranceIntervalM;

    this.listeners = new Set();
    if (typeof onStateChange === 'function') {
      this.listeners.add(onStateChange);
    }

    this._resetInternalState();
  }

  _resetInternalState() {
    this.status = NAV_STATUS.IDLE;
    this.routeData = null;
    this.routeIndex = null;
    this.accessibilityMode = false;
    this.mode = 'live'; // 'live' | 'simulator'

    this.gpsLocation = null;
    this.snappedLocation = null;
    this.snappedLngLat = null;
    this.headingDeg = 0;
    this.speedMps = 0;
    this.accuracyM = 0;
    this.segmentIndex = 0;

    this.progressM = 0;
    this.crossTrackErrorM = 0;
    this.remainingDistanceM = 0;
    this.remainingDurationS = 0;
    this.etaTimestamp = null;

    this.activeStepIndex = 0;
    this.nextManeuverIndex = 0;
    this.activeStep = null;
    this.nextManeuver = null;
    this.activeStepGeometry = [];
    this.nextTurnLocation = null;
    this.distToNextManeuverM = 0;

    this.approachingPitstop = null;
    this.currentPitstop = null;
    this.lastInstruction = '';
    this.lastAnnouncementAt = -Infinity;
    this.lastReassuranceProgressM = 0;
    this.lastFixAt = -Infinity;
    this.lastRerouteAt = -Infinity;
    this.offRouteCount = 0;
    this.gpsLost = false;
    this.gpsLostAt = null;
    this.announcedMilestones = new Set();
    this.completedManeuvers = new Set();
    this.completedArrival = false;
    this.statusNotice = '';
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => { };
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot() {
    return {
      status: this.status,
      isActive:
        this.status !== NAV_STATUS.IDLE &&
        this.status !== NAV_STATUS.ARRIVED,
      mode: this.mode,
      accessibilityMode: this.accessibilityMode,
      muted: this.voiceManager ? this.voiceManager.isMuted() : false,
      gpsLocation: this.gpsLocation,
      snappedLocation: this.snappedLocation,
      snappedLngLat: this.snappedLngLat,
      headingDeg: this.headingDeg,
      speedMps: this.speedMps,
      accuracyM: this.accuracyM,
      progressM: this.progressM,
      totalDistanceM: this.routeIndex?.totalDistanceM ?? 0,
      crossTrackErrorM: this.crossTrackErrorM,
      remainingDistanceM: this.remainingDistanceM,
      remainingDurationS: this.remainingDurationS,
      etaTimestamp: this.etaTimestamp,
      activeStepIndex: this.activeStepIndex,
      nextManeuverIndex: this.nextManeuverIndex,
      activeStep: this.activeStep,
      nextManeuver: this.nextManeuver,
      activeStepGeometry: this.activeStepGeometry,
      nextTurnLocation: this.nextTurnLocation,
      distToNextManeuverM: this.distToNextManeuverM,
      approachingPitstop: this.approachingPitstop,
      currentPitstop: this.currentPitstop,
      lastInstruction: this.lastInstruction,
      gpsLost: this.gpsLost,
      offRouteCount: this.offRouteCount,
      statusNotice: this.statusNotice,
      steps: this.routeIndex?.steps ?? [],
    };
  }

  _emit() {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // ignore subscriber errors
      }
    }
    return snap;
  }

  _announce(text, options = {}) {
    this.lastInstruction = text;
    this.lastAnnouncementAt = options.now ?? Date.now();
    this.voiceManager?.announce(text, options);
  }

  _extractRouteCoords(routeData) {
    return (
      routeData?.geometry?.coordinates ||
      routeData?.routes?.safe_route?.geojson?.geometry?.coordinates ||
      routeData?.routes?.safe_route?.coords ||
      []
    );
  }

  _extractNavSteps(routeData) {
    const steps =
      (routeData?.navigation_steps?.length ? routeData.navigation_steps : null) ||
      (routeData?.routes?.safe_route?.navigation_steps?.length
        ? routeData.routes.safe_route.navigation_steps
        : null);
    return steps || this._synthesizeFallbackSteps(routeData);
  }

  startNavigation(
    routeData,
    {
      accessibilityMode = false,
      mode = 'live',
      initialFix = null,
      now = Date.now(),
    } = {},
  ) {
    if (!routeData) {
      this.status = NAV_STATUS.ERROR;
      this.statusNotice = 'Calculate a route before starting navigation.';
      return this._emit();
    }

    const coords = this._extractRouteCoords(routeData);
    const navSteps = this._extractNavSteps(routeData);

    const routeIndex = buildRouteIndex(coords, navSteps);
    if (!routeIndex.segments.length || !routeIndex.steps.length) {
      this.status = NAV_STATUS.ERROR;
      this.statusNotice = 'Route geometry is incomplete.';
      return this._emit();
    }

    this._resetInternalState();
    this.routeData = routeData;
    this.routeIndex = routeIndex;
    this.accessibilityMode = Boolean(accessibilityMode);
    this.mode = mode;
    this.status = NAV_STATUS.NAVIGATING;
    this.lastFixAt = now;
    this.remainingDistanceM = routeIndex.totalDistanceM;
    this.remainingDurationS = routeIndex.totalDurationS;
    this.etaTimestamp = now + this.remainingDurationS * 1000;

    const firstStep = routeIndex.steps[0];
    const startPt =
      firstStep?.start_location ||
      (routeIndex.coords.length
        ? { lat: routeIndex.coords[0][1], lon: routeIndex.coords[0][0] }
        : null);

    this.snappedLocation = startPt;
    this.snappedLngLat = startPt ? [startPt.lon, startPt.lat] : null;
    this.headingDeg = routeIndex.segments[0]?.bearingDeg ?? 0;

    const match = startPt
      ? matchLocationToRoute(routeIndex, startPt, { minSegmentIndex: 0, activeStepIndex: 0 })
      : null;
    if (match) {
      this._applyMatch(match, now);
    } else {
      this.activeStep = firstStep;
      this.nextManeuver = routeIndex.steps[Math.min(1, routeIndex.steps.length - 1)] || firstStep;
      this.distToNextManeuverM = this.nextManeuver?.cumulative_start_m ?? routeIndex.totalDistanceM;
    }

    const intro = this._buildStartAnnouncement();
    this._announce(intro, {
      key: `start:${firstStep?.step_id || '0'}`,
      priority: VOICE_PRIORITY.HIGH,
      cooldownMs: 0,
      now,
    });
    this.announcedMilestones.add(`${firstStep?.step_id || '0'}:start`);

    // Pre-warm audio clips for upcoming route instructions cleanly in background
    this.voiceManager?.prefetch?.(
      routeIndex.steps.slice(0, 8).map((s) => s.instruction).filter(Boolean),
    );

    if (initialFix && isValidLatLon(initialFix.lat, initialFix.lon)) {
      return this.updateGpsFix(initialFix, now);
    }
    return this._emit();
  }

  _synthesizeFallbackSteps(routeData) {
    const coords = this._extractRouteCoords(routeData);
    const fallbackSteps = [];
    const turns = routeData.turn_steps || [];
    let cum = 0;
    for (let i = 0; i < turns.length; i += 1) {
      const t = turns[i];
      const d = Number(t.distance_m ?? 0);
      fallbackSteps.push({
        step_id: `fallback-${i}`,
        index: i,
        type: t.type === 'pitstop' ? 'pitstop' : 'walk',
        maneuver_type: t.type === 'pitstop' ? 'PITSTOP' : i === 0 ? 'DEPART' : 'STRAIGHT',
        instruction:
          t.type === 'pitstop'
            ? `Cool down at ${t.street_name}`
            : `Continue along ${t.street_name || 'your route'} for ${Math.round(d)} metres.`,
        road_name: t.street_name || '',
        street_name: t.street_name || '',
        distance_m: d,
        duration_s: d / 1.35,
        cumulative_start_m: cum,
        cumulative_end_m: cum + d,
        start_location: coords[0] ? { lon: coords[0][0], lat: coords[0][1] } : null,
        end_location: coords[coords.length - 1]
          ? { lon: coords[coords.length - 1][0], lat: coords[coords.length - 1][1] }
          : null,
      });
      cum += d;
    }
    if (coords.length >= 2) {
      const last = coords[coords.length - 1];
      fallbackSteps.push({
        step_id: `fallback-arrive`,
        index: fallbackSteps.length,
        type: 'arrive',
        maneuver_type: 'ARRIVE',
        instruction: 'You have arrived at your destination.',
        distance_m: 0,
        duration_s: 0,
        cumulative_start_m: cum,
        cumulative_end_m: cum,
        start_location: { lon: last[0], lat: last[1] },
        end_location: { lon: last[0], lat: last[1] },
      });
    }
    return fallbackSteps;
  }

  _buildStartAnnouncement() {
    const first = this.routeIndex?.steps?.[0];
    const next = this.nextManeuver;
    const totalPhrase = roundMetersForSpeech(this.routeIndex?.totalDistanceM || 0);
    const base = first?.instruction || 'Your journey has started.';
    if (this.accessibilityMode) {
      const nextPart =
        next && next.step_id !== first?.step_id && next.maneuver_type !== 'ARRIVE'
          ? ` Next, in ${roundMetersForSpeech(this.distToNextManeuverM)}, ${maneuverVerbPhrase(next).toLowerCase()}.`
          : '';
      return `Audio accessibility guidance active. Route length ${totalPhrase}. ${base}${nextPart}`;
    }
    return base;
  }

  _applyMatch(match, now) {
    this.snappedLocation = match.snappedLocation;
    this.snappedLngLat = match.snappedLngLat;
    this.headingDeg = Number.isFinite(this.gpsLocation?.heading) && this.speedMps > 0.6
      ? this.gpsLocation.heading
      : match.bearingDeg;
    this.segmentIndex = match.segmentIndex;
    this.progressM = match.progressM;
    this.crossTrackErrorM = match.crossTrackErrorM;
    this.remainingDistanceM = match.remainingDistanceM;
    this.remainingDurationS = match.remainingDurationS;
    this.etaTimestamp = now + match.remainingDurationS * 1000;
    this.activeStepIndex = match.activeStepIndex;
    this.nextManeuverIndex = match.nextManeuverIndex;
    this.activeStep = match.activeStep;
    this.nextManeuver = match.nextManeuver;
    this.activeStepGeometry = match.activeStepGeometry || [];
    this.nextTurnLocation = match.nextTurnLocation;
    this.distToNextManeuverM = match.distToNextManeuverM;
  }

  pauseNavigation(now = Date.now()) {
    if (this.status === NAV_STATUS.IDLE || this.status === NAV_STATUS.ARRIVED) return this.getSnapshot();
    this.status = NAV_STATUS.PAUSED;
    this.statusNotice = 'Navigation paused.';
    this._announce('Navigation paused.', {
      key: `pause:${now}`,
      priority: VOICE_PRIORITY.HIGH,
      cooldownMs: 0,
      now,
    });
    return this._emit();
  }

  resumeNavigation(now = Date.now()) {
    if (this.status !== NAV_STATUS.PAUSED) return this.getSnapshot();
    this.status = NAV_STATUS.NAVIGATING;
    this.statusNotice = '';
    this.lastFixAt = now;
    const dist = roundMetersForSpeech(this.distToNextManeuverM);
    const nextPhrase = this.nextManeuver ? maneuverVerbPhrase(this.nextManeuver) : 'Continue straight';
    this._announce(`Navigation resumed. In ${dist}, ${nextPhrase.toLowerCase()}.`, {
      key: `resume:${now}`,
      priority: VOICE_PRIORITY.HIGH,
      cooldownMs: 0,
      now,
    });
    return this._emit();
  }

  stopNavigation(now = Date.now()) {
    const wasActive = this.status !== NAV_STATUS.IDLE;
    this.voiceManager?.stop({ includeEmergency: false });
    this._resetInternalState();
    if (wasActive) {
      this._announce('Navigation ended.', {
        key: `stop:${now}`,
        priority: VOICE_PRIORITY.NORMAL,
        cooldownMs: 0,
        now,
      });
    }
    return this._emit();
  }

  setAccessibilityMode(enabled, now = Date.now()) {
    this.accessibilityMode = Boolean(enabled);
    if (this.status === NAV_STATUS.NAVIGATING) {
      this._announce(
        this.accessibilityMode
          ? 'Audio accessibility mode enabled. Enhanced junction and path guidance is on.'
          : 'Standard voice guidance enabled.',
        {
          key: `a11y:${this.accessibilityMode}`,
          priority: VOICE_PRIORITY.HIGH,
          cooldownMs: 500,
          now,
        },
      );
    }
    return this._emit();
  }

  setMuted(muted) {
    this.voiceManager?.setMuted(Boolean(muted));
    return this._emit();
  }

  setReroutedRoute(newRouteData, { fix = null, now = Date.now() } = {}) {
    if (!newRouteData) return this._emit();
    const coords = this._extractRouteCoords(newRouteData);
    const navSteps = this._extractNavSteps(newRouteData);
    const routeIndex = buildRouteIndex(coords, navSteps);
    if (!routeIndex.segments.length) {
      this.status = NAV_STATUS.ERROR;
      this.statusNotice = 'Unable to recalculate route.';
      return this._emit();
    }

    this.routeData = newRouteData;
    this.routeIndex = routeIndex;
    this.status = NAV_STATUS.NAVIGATING;
    this.offRouteCount = 0;
    this.segmentIndex = 0;
    this.activeStepIndex = 0;
    this.announcedMilestones.clear();
    this.completedManeuvers.clear();
    this.completedArrival = false;
    this.approachingPitstop = null;
    this.currentPitstop = null;
    this.statusNotice = 'Route recalculated.';

    const refPt =
      fix && isValidLatLon(fix.lat, fix.lon)
        ? fix
        : this.gpsLocation || routeIndex.steps[0]?.start_location;
    if (refPt) {
      const match = matchLocationToRoute(routeIndex, refPt, { minSegmentIndex: 0, activeStepIndex: 0 });
      if (match) this._applyMatch(match, now);
    }

    const nextStep = this.nextManeuver || routeIndex.steps[0];
    this._announce(
      `Route recalculated. ${nextStep?.instruction || 'Continue straight toward your destination.'}`,
      {
        key: `rerouted:${now}`,
        priority: VOICE_PRIORITY.HIGH,
        cooldownMs: 0,
        now,
      },
    );
    return this._emit();
  }

  resumeFromPitstop(now = Date.now()) {
    if (!this.routeIndex || this.status !== NAV_STATUS.AT_PITSTOP) return this.getSnapshot();
    const steps = this.routeIndex.steps;
    const pitIdx =
      this.nextManeuver?.maneuver_type === 'PITSTOP'
        ? this.nextManeuverIndex
        : this.activeStepIndex;
    const pitStep = steps[pitIdx];
    if (pitStep) {
      this.completedManeuvers.add(pitStep.step_id);
      this.progressM = Math.max(this.progressM, pitStep.cumulative_end_m + 1);
      // Advance segmentIndex so subsequent matchLocationToRoute does not snap backward onto pitstop arrival leg
      const postSegIdx = this.routeIndex.segments.findIndex((s) => s.cumEnd >= this.progressM);
      if (postSegIdx >= 0) this.segmentIndex = postSegIdx;
    }
    const nextIdx = Math.min(steps.length - 1, pitIdx + 1);
    this.activeStepIndex = nextIdx;
    this.activeStep = steps[nextIdx] || null;
    this.activeStepGeometry = this.activeStep?.geometry || [];
    this.nextManeuverIndex = Math.min(steps.length - 1, nextIdx + 1);
    this.nextManeuver = steps[this.nextManeuverIndex] || this.activeStep;
    this.nextTurnLocation = this.nextManeuver?.start_location || this.nextTurnLocation;
    this.distToNextManeuverM = Math.max(
      0,
      (this.nextManeuver?.cumulative_start_m ?? this.progressM) - this.progressM,
    );
    this.currentPitstop = null;
    this.approachingPitstop = null;
    this.status = NAV_STATUS.NAVIGATING;
    this.statusNotice = '';

    const nextText = this.activeStep?.instruction || maneuverVerbPhrase(this.nextManeuver);
    this._announce(`Resuming journey from cooling stop. ${nextText}`, {
      key: `pitstop-resume:${now}`,
      priority: VOICE_PRIORITY.HIGH,
      cooldownMs: 0,
      now,
    });
    return this._emit();
  }

  updateGpsFix(fix, now = Date.now()) {
    if (
      this.status === NAV_STATUS.IDLE ||
      this.status === NAV_STATUS.PAUSED ||
      this.status === NAV_STATUS.ARRIVED
    ) {
      return this.getSnapshot();
    }
    if (!this.routeIndex || !fix || !isValidLatLon(fix.lat, fix.lon)) {
      return this.getSnapshot();
    }

    const accuracy = Number.isFinite(fix.accuracy) ? Math.max(0, Number(fix.accuracy)) : 8;
    const speedMps = Number.isFinite(fix.speed) ? Math.max(0, Number(fix.speed)) : 1.35;

    this.gpsLocation = { lat: Number(fix.lat), lon: Number(fix.lon) };
    this.accuracyM = accuracy;
    this.speedMps = speedMps;
    this.lastFixAt = now;

    if (this.gpsLost) {
      this.gpsLost = false;
      this.gpsLostAt = null;
      this.status = NAV_STATUS.NAVIGATING;
      this.statusNotice = '';
      this._announce('GPS signal restored. Continuing navigation.', {
        key: `gps-restored:${now}`,
        priority: VOICE_PRIORITY.HIGH,
        cooldownMs: 3000,
        now,
      });
    }

    // Extremely coarse fixes (>120m accuracy) should update marker cautiously without false rerouting
    const lowAccuracy = accuracy > 120;

    const prevNextIdx = this.nextManeuverIndex;
    const prevNextStep = this.nextManeuver;

    const match = matchLocationToRoute(this.routeIndex, this.gpsLocation, {
      minSegmentIndex: Math.max(0, this.segmentIndex - 2),
      activeStepIndex: this.activeStepIndex,
      headingDeg: Number.isFinite(fix.heading) ? fix.heading : this.headingDeg,
    });

    if (!match) return this.getSnapshot();

    this._applyMatch(match, now);

    // Off-route detection with hysteresis (ignore while waiting on reroute or very coarse GPS)
    const effectiveThreshold = this.rerouteThresholdM + Math.min(20, accuracy * 0.35);
    if (!lowAccuracy && this.status === NAV_STATUS.NAVIGATING) {
      if (match.crossTrackErrorM > effectiveThreshold) {
        this.offRouteCount += 1;
        if (
          this.offRouteCount >= this.rerouteConsecutiveFixes &&
          now - this.lastRerouteAt >= this.rerouteCooldownMs
        ) {
          this.lastRerouteAt = now;
          this.status = NAV_STATUS.REROUTING;
          this.statusNotice = 'Off route. Recalculating...';
          this._announce('You are off route. Recalculating route.', {
            key: `offroute:${now}`,
            priority: VOICE_PRIORITY.HIGH,
            cooldownMs: 2000,
            now,
          });
          this.hapticFn?.(true);
          if (typeof this.onRerouteNeeded === 'function') {
            Promise.resolve(
              this.onRerouteNeeded({
                fix: this.gpsLocation,
                routeData: this.routeData,
                snapshot: this.getSnapshot(),
              }),
            ).catch(() => { });
          }
          return this._emit();
        }
      } else if (match.crossTrackErrorM <= this.rerouteThresholdM * 0.75) {
        this.offRouteCount = 0;
      }
    }

    // Arrival check
    const nearEnd =
      this.remainingDistanceM <= 18 ||
      (this.nextManeuver?.maneuver_type === 'ARRIVE' && this.distToNextManeuverM <= 18);
    if (nearEnd && !this.completedArrival) {
      this.completedArrival = true;
      this.status = NAV_STATUS.ARRIVED;
      this.remainingDistanceM = 0;
      this.remainingDurationS = 0;
      this.statusNotice = 'Destination reached.';
      const arriveText =
        this.nextManeuver?.maneuver_type === 'ARRIVE' && this.nextManeuver.instruction
          ? this.nextManeuver.instruction
          : 'You have arrived at your destination.';
      this._announce(arriveText, {
        key: 'arrive:final',
        priority: VOICE_PRIORITY.HIGH,
        cooldownMs: 0,
        now,
      });
      this.hapticFn?.(true);
      return this._emit();
    }

    // Detect turn completion when advancing past previous maneuver cleanly on route
    if (
      prevNextStep &&
      prevNextIdx !== this.nextManeuverIndex &&
      this.nextManeuverIndex > prevNextIdx &&
      !this.completedManeuvers.has(prevNextStep.step_id) &&
      prevNextStep.maneuver_type !== 'DEPART'
    ) {
      this.completedManeuvers.add(prevNextStep.step_id);
      if (this.activeStep && this.activeStep.maneuver_type !== 'ARRIVE') {
        const followDist = roundMetersForSpeech(this.distToNextManeuverM);
        const ontoName = this.activeStep.road_name ? ` onto ${this.activeStep.road_name}` : '';
        const confirmMsg =
          this.nextManeuver && this.nextManeuver.maneuver_type !== 'ARRIVE'
            ? `Continue straight${ontoName} for ${followDist}.`
            : `Continue straight${ontoName} toward your destination, ${followDist} remaining.`;
        this._announce(confirmMsg, {
          key: `complete:${prevNextStep.step_id}`,
          priority: VOICE_PRIORITY.NORMAL,
          cooldownMs: 2500,
          now,
        });
        this.lastReassuranceProgressM = this.progressM;
      }
    }

    this._evaluateUpcomingAnnouncements(accuracy, speedMps, now);
    return this._emit();
  }

  _evaluateUpcomingAnnouncements(accuracy, speedMps, now) {
    const next = this.nextManeuver;
    if (!next) return;

    const d = this.distToNextManeuverM;
    const accuracyPad = Math.min(18, accuracy * 0.25);
    const nowThreshold = Math.max(12, Math.min(24, speedMps * 6 + accuracy * 0.2));
    const nearThreshold = 50 + accuracyPad * 0.5;
    const farThreshold = 150 + accuracyPad;

    // Pitstop proximity guidance
    if (next.maneuver_type === 'PITSTOP') {
      const stopName = next.pitstop?.name || next.road_name || next.street_name || 'Cooling Shelter';
      const arriveKey = `${next.step_id}:pitstop-arrive`;
      const approachKey = `${next.step_id}:pitstop-200`;

      if (d <= 25 && !this.announcedMilestones.has(arriveKey)) {
        this.announcedMilestones.add(arriveKey);
        this.status = NAV_STATUS.AT_PITSTOP;
        this.currentPitstop = next.pitstop || { name: stopName };
        this.approachingPitstop = null;
        this.statusNotice = `At cooling stop: ${stopName}`;
        this._announce(
          `You have arrived at your cooling stop, ${stopName}. Rest and hydrate, then tap Resume when ready.`,
          {
            key: arriveKey,
            priority: VOICE_PRIORITY.HIGH,
            cooldownMs: 0,
            now,
          },
        );
        this.hapticFn?.(true);
        return;
      }

      if (d <= 200 && d > 25 && !this.announcedMilestones.has(approachKey)) {
        this.announcedMilestones.add(approachKey);
        this.approachingPitstop = next.pitstop || { name: stopName };
        const pitstopPrompt =
          d <= 90
            ? `You are approaching a recommended cooling stop at ${stopName}. It is just ahead.`
            : `You are approaching a recommended cooling stop at ${stopName}, in ${roundMetersForSpeech(d)}.`;
        this._announce(
          pitstopPrompt,
          {
            key: approachKey,
            priority: VOICE_PRIORITY.NORMAL,
            cooldownMs: 3000,
            now,
          },
        );
        return;
      }
      return;
    }

    if (next.maneuver_type === 'ARRIVE') {
      const arriveApproachKey = `${next.step_id}:arrive-60`;
      if (d <= 60 && d > 18 && !this.announcedMilestones.has(arriveApproachKey)) {
        this.announcedMilestones.add(arriveApproachKey);
        this._announce(`You are almost there. Your destination is ${roundMetersForSpeech(d)} ahead.`, {
          key: arriveApproachKey,
          priority: VOICE_PRIORITY.HIGH,
          cooldownMs: 3000,
          now,
        });
      }
      return;
    }

    if (next.maneuver_type === 'DEPART' || next.maneuver_type === 'STRAIGHT') {
      if (
        this.accessibilityMode &&
        this.progressM - this.lastReassuranceProgressM >= this.reassuranceIntervalM &&
        now - this.lastAnnouncementAt > 12000
      ) {
        this.lastReassuranceProgressM = this.progressM;
        this._announce(
          `On route. ${roundMetersForSpeech(this.remainingDistanceM)} remaining to destination.`,
          {
            key: `reassure:${Math.floor(this.progressM / this.reassuranceIntervalM)}`,
            priority: VOICE_PRIORITY.LOW,
            cooldownMs: 8000,
            now,
          },
        );
      }
      return;
    }

    // Standard directional maneuver tiers: far (150m), near (50m), now (12-24m)
    const phrase = maneuverVerbPhrase(next);
    const cautionNote =
      next.crossing_caution && (this.accessibilityMode || next.crosses_major_road || next.is_complex_junction)
        ? ` ${next.crossing_caution}`
        : '';

    const nowKey = `${next.step_id}:now`;
    const nearKey = `${next.step_id}:near`;
    const farKey = `${next.step_id}:far`;

    if (d <= nowThreshold && !this.announcedMilestones.has(nowKey)) {
      this.announcedMilestones.add(nowKey);
      this.announcedMilestones.add(nearKey);
      this.announcedMilestones.add(farKey);
      this._announce(`${phrase} now.${cautionNote}`, {
        key: nowKey,
        priority: VOICE_PRIORITY.HIGH,
        cooldownMs: 1500,
        now,
      });
      this.hapticFn?.(false);
      this.lastReassuranceProgressM = this.progressM;
      return;
    }

    if (d <= nearThreshold && !this.announcedMilestones.has(nearKey)) {
      this.announcedMilestones.add(nearKey);
      this.announcedMilestones.add(farKey);
      this._announce(`${maneuverInDistancePhrase(next, roundMetersForSpeech(d))}.${cautionNote}`, {
        key: nearKey,
        priority: VOICE_PRIORITY.HIGH,
        cooldownMs: 2000,
        now,
      });
      this.lastReassuranceProgressM = this.progressM;
      return;
    }

    if (d <= farThreshold && d > nearThreshold && !this.announcedMilestones.has(farKey)) {
      this.announcedMilestones.add(farKey);
      this._announce(`${maneuverInDistancePhrase(next, roundMetersForSpeech(d))}.`, {
        key: farKey,
        priority: VOICE_PRIORITY.NORMAL,
        cooldownMs: 2500,
        now,
      });
      this.lastReassuranceProgressM = this.progressM;
    }
  }

  checkGpsTimeout(now = Date.now()) {
    if (this.status !== NAV_STATUS.NAVIGATING) return this.getSnapshot();
    if (now - this.lastFixAt > this.gpsTimeoutMs && !this.gpsLost) {
      this.gpsLost = true;
      this.gpsLostAt = now;
      this.status = NAV_STATUS.GPS_LOST;
      this.statusNotice = 'GPS signal lost. Reconnecting...';
      this._announce('GPS signal lost. Trying to reconnect. Please stay cautious.', {
        key: `gps-lost:${Math.floor(now / 10000)}`,
        priority: VOICE_PRIORITY.HIGH,
        cooldownMs: 5000,
        now,
      });
      return this._emit();
    }
    return this.getSnapshot();
  }

  triggerThermalEmergencyAlert(message, now = Date.now()) {
    const alertMsg =
      message ||
      'Critical heat risk detected. Seek shade or cooling shelter immediately.';
    this.statusNotice = alertMsg;
    this._announce(alertMsg, {
      key: `critical-thermal:${Math.floor(now / 15000)}`,
      priority: VOICE_PRIORITY.CRITICAL,
      essentialEmergency: true,
      cooldownMs: 8000,
      now,
    });
    this.hapticFn?.(true);
    return this._emit();
  }

  repeatLastInstruction(now = Date.now()) {
    if (this.voiceManager?.repeatLast(now)) return true;
    return this.speakCurrentStatus(now);
  }

  speakCurrentStatus(now = Date.now()) {
    if (!this.routeIndex) {
      this._announce('No active route loaded.', {
        key: `status-none:${now}`,
        priority: VOICE_PRIORITY.HIGH,
        cooldownMs: 0,
        now,
      });
      return true;
    }

    const remPhrase = roundMetersForSpeech(this.remainingDistanceM);
    const nextDist = roundMetersForSpeech(this.distToNextManeuverM);
    const nextAction = this.nextManeuver ? maneuverVerbPhrase(this.nextManeuver).toLowerCase() : 'continue straight';
    const road = this.activeStep?.road_name ? ` on ${this.activeStep.road_name}` : '';
    const msg = `You are${road}. In ${nextDist}, ${nextAction}. ${remPhrase} remaining to destination.`;
    this._announce(msg, {
      key: `status:${now}`,
      priority: VOICE_PRIORITY.HIGH,
      cooldownMs: 0,
      now,
    });
    return true;
  }
}
