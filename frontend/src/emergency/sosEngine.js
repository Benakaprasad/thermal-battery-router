import { VOICE_PRIORITY } from '../navigation/voiceManager.js';

export const SOS_STATES = Object.freeze({
  NORMAL: 'NORMAL',
  THERMAL_WARNING: 'THERMAL_WARNING',
  AWAITING_CONFIRMATION: 'AWAITING_CONFIRMATION',
  USER_CONFIRMED_SAFE: 'USER_CONFIRMED_SAFE',
  SOS_TRIGGERED: 'SOS_TRIGGERED',
  ALERT_SENDING: 'ALERT_SENDING',
  ALERT_SENT: 'ALERT_SENT',
  ALERT_FAILED: 'ALERT_FAILED',
  INCIDENT_RESOLVED: 'INCIDENT_RESOLVED',
});

export const SOS_SETTINGS_STORAGE_KEY = 'thermal_sos_settings_v1';

export const DEFAULT_SOS_SETTINGS = Object.freeze({
  userName: '',
  contactName: '',
  contactPhone: '',
  contactRelationship: 'Family',
  shareLocationAllowed: true,
  countdownSeconds: 30,
  autoSosEnabled: true,
});

export function sanitizeSosPhone(raw) {
  const cleaned = String(raw || '').trim().replace(/[^\d+]/g, '');
  const normalized = cleaned.startsWith('+')
    ? `+${cleaned.slice(1).replace(/\+/g, '')}`
    : cleaned.replace(/\+/g, '');
  const digits = normalized.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return '';
  return normalized;
}

export function isValidEmergencyContact(settings) {
  if (!settings) return false;
  const nameOk = String(settings.contactName || '').trim().length >= 2;
  const phoneOk = sanitizeSosPhone(settings.contactPhone).length >= 7;
  return nameOk && phoneOk;
}

export function loadSosSettings() {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_SOS_SETTINGS };
    const raw = localStorage.getItem(SOS_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SOS_SETTINGS };
    const parsed = JSON.parse(raw);
    const cd = Number(parsed?.countdownSeconds);
    return {
      ...DEFAULT_SOS_SETTINGS,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
      countdownSeconds: Number.isFinite(cd) ? Math.max(10, Math.min(60, Math.round(cd))) : 30,
      shareLocationAllowed: parsed?.shareLocationAllowed !== false,
      autoSosEnabled: parsed?.autoSosEnabled !== false,
    };
  } catch {
    return { ...DEFAULT_SOS_SETTINGS };
  }
}

export function saveSosSettings(settings) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SOS_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

/**
 * Evaluate heart-rate reliability, missingness, and sustained trends.
 * Missing or noisy readings are NEVER treated as normal.
 */
export function evaluateHeartRateReadings(currentReading, history = [], profile = {}, now = Date.now()) {
  const stressThreshold = Number(profile?.hr_stress_bpm ?? 115);
  const severeThreshold = Number(profile?.hr_severe_bpm ?? 130);

  if (!currentReading || currentReading.bpm == null) {
    return {
      status: 'UNAVAILABLE',
      bpm: null,
      source: 'unavailable',
      reliable: false,
      sustainedElevated: false,
      sustainedSevere: false,
      risingTrend: false,
      deltaBpm: 0,
      summary: 'No heart-rate monitor connected',
    };
  }

  const bpm = Number(currentReading.bpm);
  const ts = Number(currentReading.timestamp ?? now);
  const ageMs = now - ts;
  const plausible = Number.isFinite(bpm) && bpm >= 35 && bpm <= 230;
  const explicitReliable = currentReading.reliable !== false;
  const fresh = ageMs <= 90_000;

  if (!plausible || !explicitReliable || !fresh) {
    return {
      status: 'UNRELIABLE',
      bpm: Number.isFinite(bpm) ? bpm : null,
      source: currentReading.source || 'unknown',
      reliable: false,
      sustainedElevated: false,
      sustainedSevere: false,
      risingTrend: false,
      deltaBpm: 0,
      summary: !plausible
        ? 'Implausible heart-rate reading ignored'
        : !fresh
          ? 'Stale heart-rate reading ignored'
          : 'Unreliable sensor reading ignored',
    };
  }

  // Gather recent reliable readings in last 3 minutes
  const recentWindow = (history || [])
    .filter((r) => {
      if (!r || r.bpm == null || r.reliable === false) return false;
      const rBpm = Number(r.bpm);
      const rTs = Number(r.timestamp ?? now);
      return Number.isFinite(rBpm) && rBpm >= 35 && rBpm <= 230 && now - rTs <= 180_000;
    })
    .sort((a, b) => Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0));

  const effectiveHistory =
    recentWindow.length > 0 ? recentWindow : [{ bpm, timestamp: ts, source: currentReading.source }];

  const elevatedCount = effectiveHistory.filter((r) => Number(r.bpm) >= stressThreshold).length;
  const severeCount = effectiveHistory.filter((r) => Number(r.bpm) >= severeThreshold).length;
  const earliestBpm = Number(effectiveHistory[0].bpm);
  const deltaBpm = bpm - earliestBpm;
  const risingTrend = effectiveHistory.length >= 2 && deltaBpm >= 15;

  const sustainedElevated = elevatedCount >= 2 || (bpm >= stressThreshold && risingTrend);
  const sustainedSevere = severeCount >= 2 || (bpm >= severeThreshold && risingTrend);

  return {
    status: sustainedSevere || bpm >= severeThreshold
      ? 'SEVERE'
      : sustainedElevated || bpm >= stressThreshold
        ? 'ELEVATED'
        : 'NORMAL',
    bpm,
    timestamp: ts,
    source: currentReading.source || 'manual_simulation',
    sensorName: currentReading.sensorName || '',
    reliable: true,
    sustainedElevated,
    sustainedSevere,
    risingTrend,
    deltaBpm,
    summary: `${bpm} bpm (${currentReading.source === 'ble_sensor' ? 'BLE Watch' : 'Simulated/Manual'})`,
  };
}

/**
 * Combine thermal-risk estimation, HR reliability/trends, and acute symptoms.
 * Never triggers SOS confirmation on a single noisy spike alone.
 */
export function evaluateThermalEmergencyRisks({
  estimatedProxyTempC = null,
  safeCeilingC = 38.2,
  ambientC = 32.0,
  routeBreached = false,
  thermalDesert = false,
  profile = {},
  heartRateReading = null,
  hrHistory = [],
  symptoms = [],
  now = Date.now(),
} = {}) {
  const hrEval = evaluateHeartRateReadings(heartRateReading, hrHistory, profile, now);
  const proxyC = Number.isFinite(Number(estimatedProxyTempC)) ? Number(estimatedProxyTempC) : null;
  const ceilingC = Number.isFinite(Number(safeCeilingC)) ? Number(safeCeilingC) : 38.2;
  const acuteSymptoms = Array.isArray(symptoms)
    ? symptoms.filter((s) => s === 'dizziness' || s === 'stopped_sweating')
    : [];

  let riskLevel = 'LOW';
  const reasons = [];

  if (proxyC !== null) {
    if (proxyC >= ceilingC + 0.25 || thermalDesert) {
      riskLevel = 'CRITICAL';
      reasons.push(`Estimated heat proxy ${proxyC.toFixed(1)}°C exceeds safe ceiling ${ceilingC.toFixed(1)}°C`);
    } else if (proxyC >= ceilingC) {
      riskLevel = 'CRITICAL';
      reasons.push(`Estimated heat proxy reached ceiling ${proxyC.toFixed(1)}°C`);
    } else if (proxyC >= ceilingC - 0.05 || routeBreached) {
      riskLevel = 'HIGH';
      reasons.push('High radiant heat accumulation on exposed path');
    } else if (ambientC >= 36.0) {
      riskLevel = 'MODERATE';
    }
  } else if (thermalDesert) {
    riskLevel = 'CRITICAL';
    reasons.push('Route has no safe cooling interval under heatwave load');
  } else if (routeBreached || ambientC >= 38.0) {
    riskLevel = 'HIGH';
    reasons.push('Elevated environmental heat exposure');
  }

  if (acuteSymptoms.length > 0) {
    riskLevel = 'CRITICAL';
    reasons.push(`Acute symptoms reported (${acuteSymptoms.map((s) => s.replace('_', ' ')).join(', ')})`);
  }

  if (hrEval.reliable) {
    if (hrEval.sustainedSevere) {
      if (riskLevel === 'LOW' || riskLevel === 'MODERATE') riskLevel = 'HIGH';
      if (proxyC !== null && proxyC >= ceilingC - 0.2) riskLevel = 'CRITICAL';
      reasons.push(`Sustained high heart rate (${hrEval.bpm} bpm)`);
    } else if (hrEval.sustainedElevated) {
      if (riskLevel === 'LOW') riskLevel = 'MODERATE';
      if (riskLevel === 'HIGH') riskLevel = 'CRITICAL';
      reasons.push(`Rising heart-rate strain (${hrEval.bpm} bpm)`);
    } else if (hrEval.status === 'ELEVATED' && riskLevel === 'LOW') {
      // Single elevated HR reading elevates caution ONLY, never SOS confirmation alone
      riskLevel = 'MODERATE';
    }
  }

  const warningRecommended = riskLevel === 'HIGH' || riskLevel === 'CRITICAL';

  // Criteria for 30-second SOS Confirmation ("ARE YOU FEELING OKAY?"):
  // Requires serious corroborated heat stress — never a single isolated noisy HR spike.
  const sosConfirmationRecommended =
    acuteSymptoms.length > 0 ||
    (riskLevel === 'CRITICAL' && hrEval.reliable && (hrEval.sustainedElevated || hrEval.sustainedSevere)) ||
    (hrEval.reliable && hrEval.sustainedSevere && (riskLevel === 'HIGH' || riskLevel === 'CRITICAL')) ||
    (proxyC !== null && proxyC >= ceilingC + 0.35);

  return {
    riskLevel,
    estimatedProxyTempC: proxyC,
    safeCeilingC: ceilingC,
    warningRecommended,
    sosConfirmationRecommended,
    hrEval,
    acuteSymptoms,
    reason: reasons.length ? reasons.join(' · ') : 'Environmental & thermal conditions within range',
  };
}

export function formatEmergencyAlertText({
  userName,
  contactName,
  contactRelationship,
  reason,
  riskLevel,
  estimatedProxyTempC,
  hrEval,
  location,
  shareLocationAllowed = true,
  timestampIso,
  triggerType = 'automatic_timeout',
}) {
  const person = (userName || '').trim() || 'Registered User';
  const contact = (contactName || '').trim() || 'Emergency Contact';
  const rel = contactRelationship ? ` (${contactRelationship})` : '';
  const isManual = triggerType === 'manual_sos';

  let locLines = 'Location: Unavailable\nGoogle Maps location: Unavailable';
  let mapsUrl = '';
  if (!shareLocationAllowed) {
    locLines = 'Location: Location sharing disabled by user\nGoogle Maps location: Disabled';
  } else if (location && Number.isFinite(location.lat) && Number.isFinite(location.lon)) {
    const tag = location.isLastKnown ? 'Last known location' : 'Current location';
    mapsUrl = `https://maps.google.com/?q=${Number(location.lat).toFixed(5)},${Number(location.lon).toFixed(5)}`;
    locLines = `${tag}: ${Number(location.lat).toFixed(5)}, ${Number(location.lon).toFixed(5)}\nGoogle Maps location: ${mapsUrl}`;
  }

  let hrLine = 'Heart rate: Unavailable (no monitor reading)';
  if (hrEval && hrEval.bpm != null && hrEval.reliable) {
    const hrTs = new Date(hrEval.timestamp || Date.now()).toISOString();
    const src = hrEval.source === 'ble_sensor' ? 'BLE Smartwatch' : 'Simulated / Manual';
    hrLine = `Heart rate: ${hrEval.bpm} bpm (${hrTs}, ${src})`;
  } else if (hrEval?.status === 'UNRELIABLE') {
    hrLine = 'Heart rate: Unavailable (last sensor reading unreliable)';
  }

  const proxyNote =
    estimatedProxyTempC != null
      ? ` (Estimated physiological proxy: ${Number(estimatedProxyTempC).toFixed(1)}°C)`
      : '';

  const text = [
    'THERMAL EMERGENCY ALERT',
    'A possible heat-related emergency has been detected.',
    `Person: ${person}`,
    `Alert reason: ${reason || 'Possible heat stress'}`,
    `Thermal risk: ${riskLevel || 'CRITICAL'}${proxyNote}`,
    hrLine,
    locLines,
    `Time: ${timestampIso}`,
    isManual
      ? 'Manually triggered SOS by the user.'
      : 'The user did not respond to the emergency confirmation.',
    `Recipient: ${contact}${rel}`,
    'Please contact the person and arrange emergency assistance.',
  ].join('\n');

  return { text, mapsUrl };
}

export class ThermalSosEngine {
  constructor({
    voiceManager = null,
    dispatchSosFn = null,
    refreshLocationFn = null,
    hapticFn = null,
    onStateChange = null,
    settings = null,
    confirmCooldownMs = 120_000,
    nowFn = () => Date.now(),
    isOnlineFn = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
  } = {}) {
    this.voiceManager = voiceManager;
    this.dispatchSosFn = dispatchSosFn;
    this.refreshLocationFn = refreshLocationFn;
    this.hapticFn = hapticFn;
    this.nowFn = nowFn;
    this.isOnlineFn = isOnlineFn;
    this.confirmCooldownMs = confirmCooldownMs;

    this.listeners = new Set();
    if (typeof onStateChange === 'function') this.listeners.add(onStateChange);

    this.settings = settings ? { ...DEFAULT_SOS_SETTINGS, ...settings } : loadSosSettings();
    this.state = SOS_STATES.NORMAL;
    this.incidentId = null;
    this.triggerType = null; // 'automatic_timeout' | 'manual_sos'
    this.riskAssessment = null;
    this.recommendedCoolStop = null;
    this.nearbyFacilities = [];
    this.selectedFacility = null;

    this.countdownRemainingS = 0;
    this.countdownTotalS = this.settings.countdownSeconds || 30;
    this.countdownDeadlineMs = null;
    this._timerId = null;
    this._spokenMarks = new Set();

    this.lastWarningAt = -Infinity;
    this.lastSafeConfirmedAt = -Infinity;
    this.lastKnownLocation = null;
    this.sharedLocation = null;
    this.alertDelivery = null;
    this.warningNotice = '';
    this.contactMissingError = '';
    this._sentIncidents = new Set();
    this._sendingLock = false;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot() {
    return {
      state: this.state,
      incidentId: this.incidentId,
      triggerType: this.triggerType,
      settings: { ...this.settings },
      contactValid: isValidEmergencyContact(this.settings),
      contactMissingError: this.contactMissingError,
      riskAssessment: this.riskAssessment,
      recommendedCoolStop: this.recommendedCoolStop,
      nearbyFacilities: this.nearbyFacilities,
      selectedFacility: this.selectedFacility,
      countdownRemainingS: this.countdownRemainingS,
      countdownTotalS: this.countdownTotalS,
      lastKnownLocation: this.lastKnownLocation,
      sharedLocation: this.sharedLocation,
      alertDelivery: this.alertDelivery,
      warningNotice: this.warningNotice,
    };
  }

  _emit() {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        // ignore subscriber errors
      }
    }
    return snap;
  }

  _speakCritical(text, key, now = this.nowFn()) {
    this.voiceManager?.announce(text, {
      key,
      priority: VOICE_PRIORITY.CRITICAL,
      essentialEmergency: true,
      cooldownMs: 1500,
      now,
    });
  }

  updateSettings(patch = {}, { persist = true } = {}) {
    const merged = { ...this.settings, ...patch };
    if (patch.countdownSeconds != null) {
      const cd = Number(patch.countdownSeconds);
      merged.countdownSeconds = Number.isFinite(cd) ? Math.max(10, Math.min(60, Math.round(cd))) : 30;
    }
    if (merged.autoSosEnabled && !isValidEmergencyContact(merged)) {
      this.contactMissingError =
        'Add a valid emergency contact name and phone number to enable automatic SOS alerts.';
    } else {
      this.contactMissingError = '';
    }
    this.settings = merged;
    if (persist) saveSosSettings(merged);
    return this._emit();
  }

  recordLocation(loc, now = this.nowFn()) {
    if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon))) {
      this.lastKnownLocation = {
        lat: Number(loc.lat),
        lon: Number(loc.lon),
        label: loc.label || 'GPS Location',
        accuracy_m: Number.isFinite(Number(loc.accuracy ?? loc.accuracy_m))
          ? Number(loc.accuracy ?? loc.accuracy_m)
          : null,
        timestamp: Number(loc.timestamp ?? now),
      };
    }
  }

  setNearbyFacilities(facilities = []) {
    this.nearbyFacilities = Array.isArray(facilities) ? facilities : [];
    return this._emit();
  }

  selectFacility(facility) {
    this.selectedFacility = facility || null;
    return this._emit();
  }

  evaluateConditions({
    estimatedProxyTempC = null,
    safeCeilingC = 38.2,
    ambientC = 32.0,
    routeBreached = false,
    thermalDesert = false,
    profile = {},
    heartRateReading = null,
    hrHistory = [],
    symptoms = [],
    currentGps = null,
    recommendedCoolStop = null,
    now = this.nowFn(),
  } = {}) {
    if (currentGps) this.recordLocation(currentGps, now);
    if (recommendedCoolStop) this.recommendedCoolStop = recommendedCoolStop;

    const prevState = this.state;
    const prevRisk = this.riskAssessment?.riskLevel;
    const prevHrStatus = this.riskAssessment?.hrEval?.status;
    const prevNotice = this.warningNotice;
    const prevContactErr = this.contactMissingError;

    const assessment = evaluateThermalEmergencyRisks({
      estimatedProxyTempC,
      safeCeilingC,
      ambientC,
      routeBreached,
      thermalDesert,
      profile,
      heartRateReading,
      hrHistory,
      symptoms,
      now,
    });
    this.riskAssessment = assessment;

    // Never interrupt an active SOS confirmation, alert dispatch, or unresolved SOS alert
    if (
      this.state === SOS_STATES.AWAITING_CONFIRMATION ||
      this.state === SOS_STATES.SOS_TRIGGERED ||
      this.state === SOS_STATES.ALERT_SENDING ||
      this.state === SOS_STATES.ALERT_SENT ||
      this.state === SOS_STATES.ALERT_FAILED
    ) {
      return this.getSnapshot();
    }

    if (assessment.sosConfirmationRecommended) {
      if (!this.settings.autoSosEnabled) {
        this._enterThermalWarning(assessment, now);
        return this._emit();
      }
      if (!isValidEmergencyContact(this.settings)) {
        this.contactMissingError =
          'Automatic 30-second SOS cannot notify anyone until a valid emergency contact is configured.';
        this._enterThermalWarning(assessment, now);
        return this._emit();
      }
      this.contactMissingError = '';
      const acuteBypass = assessment.acuteSymptoms?.length > 0 && now - this.lastSafeConfirmedAt >= 10_000;
      if (!acuteBypass && now - this.lastSafeConfirmedAt < this.confirmCooldownMs) {
        // Respect recent I'M OKAY confirmation during cooldown unless acute symptoms appear or user triggers manual SOS
        this._enterThermalWarning(assessment, now, { silent: true });
        return this._emit();
      }
      return this.startConfirmation(assessment.reason, now);
    }

    if (assessment.warningRecommended) {
      this._enterThermalWarning(assessment, now);
      return this._emit();
    }

    if (this.state === SOS_STATES.THERMAL_WARNING || this.state === SOS_STATES.INCIDENT_RESOLVED) {
      this.state = SOS_STATES.NORMAL;
      this.warningNotice = '';
    }
    if (
      prevState !== this.state ||
      prevRisk !== assessment.riskLevel ||
      prevHrStatus !== assessment.hrEval.status ||
      prevNotice !== this.warningNotice ||
      prevContactErr !== this.contactMissingError
    ) {
      return this._emit();
    }
    return this.getSnapshot();
  }

  _enterThermalWarning(assessment, now, { silent = false } = {}) {
    const wasWarning = this.state === SOS_STATES.THERMAL_WARNING;
    this.state = SOS_STATES.THERMAL_WARNING;
    const stopHint = this.recommendedCoolStop?.name
      ? ` Nearby cooling spot: ${this.recommendedCoolStop.name}.`
      : '';
    this.warningNotice =
      `Your body may be experiencing excessive heat stress. Please stop walking and move to a cool place.${stopHint}`;

    if (!silent && (!wasWarning || now - this.lastWarningAt > 45_000)) {
      this.lastWarningAt = now;
      this._speakCritical(
        `Warning. Your thermal risk is increasing. Please stop walking and move to a cool place.${stopHint}`,
        `sos-warn:${Math.floor(now / 30000)}`,
        now,
      );
      this.hapticFn?.(false);
    }
  }

  dismissWarning() {
    if (this.state === SOS_STATES.THERMAL_WARNING) {
      this.state = SOS_STATES.NORMAL;
      this.warningNotice = '';
      this._emit();
    }
  }

  startConfirmation(reason = 'Possible heat stress detected', now = this.nowFn()) {
    // Guard against duplicate countdowns or interrupting active SOS dispatch
    if (
      this.state === SOS_STATES.AWAITING_CONFIRMATION ||
      this.state === SOS_STATES.SOS_TRIGGERED ||
      this.state === SOS_STATES.ALERT_SENDING ||
      this.state === SOS_STATES.ALERT_SENT
    ) {
      return this.getSnapshot();
    }

    this._stopCountdownTimer();
    this.incidentId = `sos-${now}-${Math.random().toString(36).slice(2, 7)}`;
    this.triggerType = null;
    this.alertDelivery = null;
    this.state = SOS_STATES.AWAITING_CONFIRMATION;
    this.countdownTotalS = this.settings.countdownSeconds || 30;
    this.countdownRemainingS = this.countdownTotalS;
    this.countdownDeadlineMs = now + this.countdownTotalS * 1000;
    this._spokenMarks = new Set([this.countdownTotalS]);

    if (!this.riskAssessment) {
      this.riskAssessment = { riskLevel: 'CRITICAL', reason, hrEval: { status: 'UNAVAILABLE', reliable: false } };
    } else if (reason) {
      this.riskAssessment = { ...this.riskAssessment, reason };
    }

    this._speakCritical(
      `Are you feeling okay? Select I'm okay if you are safe, or select Send SOS. Emergency alert in ${this.countdownTotalS} seconds if you do not respond.`,
      `sos-confirm:${this.incidentId}`,
      now,
    );
    this.hapticFn?.(true);

    if (typeof setInterval !== 'undefined') {
      this._timerId = setInterval(() => {
        this.tickCountdown(this.nowFn());
      }, 250);
    }

    return this._emit();
  }

  tickCountdown(now = this.nowFn()) {
    if (this.state !== SOS_STATES.AWAITING_CONFIRMATION || this.countdownDeadlineMs == null) {
      return this.getSnapshot();
    }
    const remMs = Math.max(0, this.countdownDeadlineMs - now);
    const nextSec = Math.ceil(remMs / 1000);
    const changed = nextSec !== this.countdownRemainingS;
    this.countdownRemainingS = nextSec;

    if (nextSec > 0 && (nextSec === 20 || nextSec === 10 || nextSec === 5) && !this._spokenMarks.has(nextSec)) {
      this._spokenMarks.add(nextSec);
      this._speakCritical(
        `Emergency alert in ${nextSec} seconds if you do not respond.`,
        `sos-cd-${this.incidentId}-${nextSec}`,
        now,
      );
    }

    if (remMs <= 0) {
      this._stopCountdownTimer();
      void this._initiateSosDispatch('automatic_timeout', now);
      return this.getSnapshot();
    }

    if (changed) {
      this._emit();
    }
    return this.getSnapshot();
  }

  syncClock(now = this.nowFn()) {
    return this.tickCountdown(now);
  }

  confirmSafe(now = this.nowFn()) {
    if (this.state !== SOS_STATES.AWAITING_CONFIRMATION) {
      return this.getSnapshot();
    }
    this._stopCountdownTimer();
    this.countdownRemainingS = 0;
    this.countdownDeadlineMs = null;
    this.lastSafeConfirmedAt = now;
    this.state = SOS_STATES.USER_CONFIRMED_SAFE;
    this.warningNotice = 'Confirmed safe. Please rest in shade and stay hydrated.';
    this._speakCritical(
      'Confirmation received. Countdown cancelled. Please move to a cool place and hydrate.',
      `sos-safe:${this.incidentId}`,
      now,
    );
    return this._emit();
  }

  async triggerManualSos(reason = 'Manually triggered SOS by user', now = this.nowFn()) {
    if (
      this.state === SOS_STATES.ALERT_SENDING ||
      this.state === SOS_STATES.ALERT_SENT
    ) {
      return this.getSnapshot();
    }
    this._stopCountdownTimer();
    if (!this.incidentId || this.state === SOS_STATES.INCIDENT_RESOLVED || this.state === SOS_STATES.USER_CONFIRMED_SAFE) {
      this.incidentId = `sos-${now}-${Math.random().toString(36).slice(2, 7)}`;
    }
    if (!this.riskAssessment) {
      this.riskAssessment = { riskLevel: 'CRITICAL', reason, hrEval: { status: 'UNAVAILABLE', reliable: false } };
    }
    return this._initiateSosDispatch('manual_sos', now, reason);
  }

  async _initiateSosDispatch(triggerType, now = this.nowFn(), overrideReason = null) {
    const activeId = this.incidentId || `sos-${now}`;
    if (this._sendingLock || this._sentIncidents.has(activeId)) {
      return this.getSnapshot();
    }

    this.incidentId = activeId;
    this.triggerType = triggerType;
    this.state = SOS_STATES.SOS_TRIGGERED;
    this._emit();

    const cleanPhone = sanitizeSosPhone(this.settings.contactPhone);
    const contactValid = isValidEmergencyContact(this.settings);
    const reason = overrideReason || this.riskAssessment?.reason || 'Possible heat-stress emergency';
    const riskLevel = this.riskAssessment?.riskLevel || 'CRITICAL';
    const hrEval = this.riskAssessment?.hrEval || { status: 'UNAVAILABLE', reliable: false };
    const tsIso = new Date(now).toISOString();

    if (this.settings.shareLocationAllowed && typeof this.refreshLocationFn === 'function') {
      try {
        const freshLoc = await Promise.race([
          this.refreshLocationFn(),
          new Promise((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
        if (freshLoc && Number.isFinite(Number(freshLoc.lat)) && Number.isFinite(Number(freshLoc.lon))) {
          this.recordLocation({ ...freshLoc, label: freshLoc.label || 'Live SOS GPS', timestamp: now }, now);
        }
      } catch {
        // Keep lastKnownLocation fallback cleanly if GPS lookup fails
      }
    }

    let locPayload = null;
    if (this.settings.shareLocationAllowed && this.lastKnownLocation) {
      const isLastKnown = now - (this.lastKnownLocation.timestamp || now) > 30_000;
      locPayload = {
        lat: this.lastKnownLocation.lat,
        lon: this.lastKnownLocation.lon,
        label: this.lastKnownLocation.label,
        isLastKnown,
        accuracy_m: this.lastKnownLocation.accuracy_m,
        timestampIso: new Date(this.lastKnownLocation.timestamp || now).toISOString(),
      };
    }
    this.sharedLocation = locPayload;

    const { text: alertMessage, mapsUrl } = formatEmergencyAlertText({
      userName: this.settings.userName,
      contactName: this.settings.contactName,
      contactRelationship: this.settings.contactRelationship,
      reason,
      riskLevel,
      estimatedProxyTempC: this.riskAssessment?.estimatedProxyTempC,
      hrEval,
      location: locPayload,
      shareLocationAllowed: this.settings.shareLocationAllowed,
      timestampIso: tsIso,
      triggerType,
    });

    const smsHref = cleanPhone
      ? `sms:${cleanPhone}?body=${encodeURIComponent(alertMessage)}`
      : `sms:?body=${encodeURIComponent(alertMessage)}`;
    const telHref = cleanPhone ? `tel:${cleanPhone}` : 'tel:108';

    this.state = SOS_STATES.ALERT_SENDING;
    this._sendingLock = true;
    this._speakCritical(
      'Emergency alert has been initiated. Your registered emergency contact is being notified.',
      `sos-init:${activeId}`,
      now,
    );
    this.hapticFn?.(true);
    this._emit();

    if (!contactValid) {
      this._sendingLock = false;
      this.state = SOS_STATES.ALERT_FAILED;
      this.contactMissingError =
        'No emergency contact configured. Automatic notifications cannot be delivered until one is added.';
      this.alertDelivery = {
        status: 'ALERT_FAILED',
        delivered: false,
        detail: this.contactMissingError,
        alertMessage,
        mapsUrl,
        smsHref,
        telHref,
        timestampIso: tsIso,
      };
      this._speakCritical(
        'We could not send your emergency alert because no emergency contact is configured. Please call emergency services directly if you need help.',
        `sos-nocontact:${activeId}`,
        now,
      );
      return this._emit();
    }

    if (this.isOnlineFn && !this.isOnlineFn()) {
      this._sendingLock = false;
      this.state = SOS_STATES.ALERT_FAILED;
      this.alertDelivery = {
        status: 'ALERT_FAILED',
        delivered: false,
        detail: 'Internet connection unavailable. Use Send SMS or Call Contact directly.',
        alertMessage,
        mapsUrl,
        smsHref,
        telHref,
        timestampIso: tsIso,
      };
      this._speakCritical(
        'We could not send your emergency alert. Please contact emergency services directly if you need help.',
        `sos-offline:${activeId}`,
        now,
      );
      return this._emit();
    }

    try {
      const apiPayload = {
        incident_id: activeId,
        city_id: this.recommendedCoolStop?.city_id || 'bengaluru',
        user_name: this.settings.userName || 'Registered User',
        emergency_contact_name: this.settings.contactName,
        emergency_contact_phone: cleanPhone,
        emergency_contact_relationship: this.settings.contactRelationship || '',
        share_location_allowed: Boolean(this.settings.shareLocationAllowed),
        trigger_type: triggerType,
        alert_reason: reason,
        thermal_risk_level: riskLevel,
        estimated_proxy_temp_c: this.riskAssessment?.estimatedProxyTempC ?? null,
        location: locPayload
          ? {
              lat: locPayload.lat,
              lon: locPayload.lon,
              label: locPayload.label,
              is_last_known: locPayload.isLastKnown,
              accuracy_m: locPayload.accuracy_m,
              timestamp_iso: locPayload.timestampIso,
            }
          : null,
        heart_rate:
          hrEval.bpm != null && hrEval.reliable
            ? {
                bpm: hrEval.bpm,
                timestamp_iso: new Date(hrEval.timestamp || now).toISOString(),
                source: hrEval.source,
                reliable: true,
                sensor_name: hrEval.sensorName || '',
              }
            : null,
        incident_timestamp_iso: tsIso,
      };

      const res = await this.dispatchSosFn?.(apiPayload);
      this._sendingLock = false;
      this._sentIncidents.add(activeId);

      if (res && res.delivered === true) {
        this.state = SOS_STATES.ALERT_SENT;
        this.alertDelivery = {
          status: 'ALERT_SENT',
          delivered: true,
          detail: res.detail || 'Emergency contact notified.',
          alertMessage: res.alert_message || alertMessage,
          mapsUrl: res.maps_url || mapsUrl,
          smsHref: res.sms_href || smsHref,
          telHref: res.tel_href || telHref,
          timestampIso: tsIso,
        };
        this._speakCritical(
          'Your emergency contact has been notified.',
          `sos-sent:${activeId}`,
          this.nowFn(),
        );
      } else {
        this.state = SOS_STATES.ALERT_FAILED;
        this.alertDelivery = {
          status: 'ALERT_FAILED',
          delivered: false,
          detail:
            res?.detail ||
            'Automated delivery could not confirm receipt. Tap Send SMS or Call Contact directly.',
          alertMessage: res?.alert_message || alertMessage,
          mapsUrl: res?.maps_url || mapsUrl,
          smsHref: res?.sms_href || smsHref,
          telHref: res?.tel_href || telHref,
          timestampIso: tsIso,
        };
        this._speakCritical(
          'We could not send your emergency alert. Please contact emergency services directly if you need help.',
          `sos-fail:${activeId}`,
          this.nowFn(),
        );
      }
    } catch (err) {
      this._sendingLock = false;
      this.state = SOS_STATES.ALERT_FAILED;
      this.alertDelivery = {
        status: 'ALERT_FAILED',
        delivered: false,
        detail: err?.message || 'Emergency notification request failed.',
        alertMessage,
        mapsUrl,
        smsHref,
        telHref,
        timestampIso: tsIso,
      };
      this._speakCritical(
        'We could not send your emergency alert. Please contact emergency services directly if you need help.',
        `sos-err:${activeId}`,
        this.nowFn(),
      );
    }

    return this._emit();
  }

  resolveIncident(now = this.nowFn()) {
    this._stopCountdownTimer();
    this._sendingLock = false;
    this.countdownRemainingS = 0;
    this.countdownDeadlineMs = null;
    this.triggerType = null;
    this.alertDelivery = null;
    this.selectedFacility = null;
    this.sharedLocation = null;
    this.warningNotice = '';
    this.incidentId = null;
    this.lastSafeConfirmedAt = now;
    this.state = SOS_STATES.INCIDENT_RESOLVED;
    return this._emit();
  }

  _stopCountdownTimer() {
    if (this._timerId != null) {
      clearInterval(this._timerId);
      this._timerId = null;
    }
  }

  destroy() {
    this._stopCountdownTimer();
  }
}
