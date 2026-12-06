import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SOS_STATES,
  ThermalSosEngine,
  evaluateHeartRateReadings,
  evaluateThermalEmergencyRisks,
  isValidEmergencyContact,
} from '../src/emergency/sosEngine.js';
import {
  VoiceAnnouncementManager,
  parseSosVoiceResponse,
} from '../src/navigation/voiceManager.js';

const VALID_CONTACT = {
  userName: 'Ramesh Rao',
  contactName: 'Anita Rao',
  contactPhone: '+919876543210',
  contactRelationship: 'Spouse',
  shareLocationAllowed: true,
  countdownSeconds: 30,
  autoSosEnabled: true,
};

function makeHarness({ settings = VALID_CONTACT, dispatchResult = null, onDispatch = null } = {}) {
  let clockMs = 1_000_000;
  const spoken = [];
  const vm = new VoiceAnnouncementManager({
    speakFn: (text) => spoken.push(text),
  });
  const dispatches = [];
  const engine = new ThermalSosEngine({
    voiceManager: vm,
    settings,
    nowFn: () => clockMs,
    dispatchSosFn: async (payload) => {
      dispatches.push(payload);
      if (onDispatch) return onDispatch(payload);
      return dispatchResult ?? { status: 'ALERT_SENT', delivered: true, detail: 'Delivered via webhook' };
    },
  });

  return {
    engine,
    vm,
    spoken,
    dispatches,
    setNow: (ms) => {
      clockMs = ms;
    },
    advanceSec: (sec) => {
      clockMs += sec * 1000;
      return engine.tickCountdown(clockMs);
    },
  };
}

test('1. Normal thermal-risk conditions stay NORMAL without warnings or SOS', () => {
  const { engine, spoken } = makeHarness();
  const snap = engine.evaluateConditions({
    estimatedProxyTempC: 37.2,
    safeCeilingC: 38.2,
    ambientC: 30.0,
    heartRateReading: { bpm: 84, timestamp: 1_000_000, source: 'ble_sensor', reliable: true },
    hrHistory: [{ bpm: 82, timestamp: 980_000, source: 'ble_sensor', reliable: true }],
    now: 1_000_000,
  });
  assert.equal(snap.state, SOS_STATES.NORMAL);
  assert.equal(snap.riskAssessment.riskLevel, 'LOW');
  assert.equal(spoken.length, 0);
  engine.destroy();
});

test('2. Increasing thermal-risk conditions trigger THERMAL_WARNING with cooling guidance and voice', () => {
  const { engine, spoken } = makeHarness();
  const snap = engine.evaluateConditions({
    estimatedProxyTempC: 38.08,
    safeCeilingC: 38.2,
    ambientC: 39.5,
    routeBreached: true,
    recommendedCoolStop: { name: 'Jayanagar Metro AC' },
    now: 1_000_000,
  });
  assert.equal(snap.state, SOS_STATES.THERMAL_WARNING);
  assert.equal(snap.riskAssessment.riskLevel, 'HIGH');
  assert.match(snap.warningNotice, /stop walking and move to a cool place/i);
  assert.ok(spoken.some((t) => /thermal risk is increasing/i.test(t)));
  engine.destroy();
});

test('3. Concerning thermal risk + reliable sustained elevated HR launches AWAITING_CONFIRMATION (not single glitch)', () => {
  const { engine, spoken } = makeHarness();
  const profile = { hr_stress_bpm: 115, hr_severe_bpm: 130, safe_tcore_c: 38.2 };

  // Single noisy reading under normal/mild load does NOT initiate SOS confirmation
  const singleCheck = evaluateThermalEmergencyRisks({
    estimatedProxyTempC: 37.8,
    safeCeilingC: 38.2,
    profile,
    heartRateReading: { bpm: 122, timestamp: 1_000_000, source: 'ble_sensor', reliable: true },
    hrHistory: [{ bpm: 122, timestamp: 1_000_000, source: 'ble_sensor', reliable: true }],
    now: 1_000_000,
  });
  assert.equal(singleCheck.sosConfirmationRecommended, false);

  // Sustained elevated HR + critical proxy thermal risk -> starts 30s confirmation
  const snap = engine.evaluateConditions({
    estimatedProxyTempC: 38.25,
    safeCeilingC: 38.2,
    profile,
    heartRateReading: { bpm: 124, timestamp: 1_000_000, source: 'ble_sensor', reliable: true, sensorName: 'Garmin Watch' },
    hrHistory: [
      { bpm: 98, timestamp: 950_000, source: 'ble_sensor', reliable: true },
      { bpm: 118, timestamp: 980_000, source: 'ble_sensor', reliable: true },
      { bpm: 124, timestamp: 1_000_000, source: 'ble_sensor', reliable: true },
    ],
    currentGps: { lat: 12.9295, lon: 77.5801, accuracy: 8 },
    now: 1_000_000,
  });

  assert.equal(snap.state, SOS_STATES.AWAITING_CONFIRMATION);
  assert.equal(snap.countdownRemainingS, 30);
  assert.ok(spoken.some((t) => /Are you feeling okay/i.test(t)));
  engine.destroy();
});

test('4. Missing or unreliable heart-rate readings are never treated as normal & never crash detection', () => {
  const missing = evaluateHeartRateReadings(null, [], { hr_stress_bpm: 115 }, 1_000_000);
  assert.equal(missing.status, 'UNAVAILABLE');
  assert.equal(missing.reliable, false);

  const implausible = evaluateHeartRateReadings(
    { bpm: 290, timestamp: 1_000_000, source: 'ble_sensor', reliable: true },
    [],
    { hr_stress_bpm: 115, hr_severe_bpm: 130 },
    1_000_000,
  );
  assert.equal(implausible.status, 'UNRELIABLE');
  assert.equal(implausible.reliable, false);

  const stale = evaluateHeartRateReadings(
    { bpm: 160, timestamp: 800_000, source: 'ble_sensor', reliable: true },
    [],
    { hr_stress_bpm: 115, hr_severe_bpm: 130 },
    1_000_000,
  );
  assert.equal(stale.status, 'UNRELIABLE');
});

test('5. User pressing I\'M OKAY cancels countdown cleanly and sets USER_CONFIRMED_SAFE', () => {
  const { engine, dispatches, spoken, advanceSec } = makeHarness();
  engine.startConfirmation('Heat stress detected', 1_000_000);
  advanceSec(10);
  assert.equal(engine.getSnapshot().countdownRemainingS, 20);
  assert.ok(spoken.some((t) => /20 seconds/i.test(t)));

  const safeSnap = engine.confirmSafe(1_010_000);
  assert.equal(safeSnap.state, SOS_STATES.USER_CONFIRMED_SAFE);
  assert.equal(safeSnap.countdownRemainingS, 0);
  assert.equal(dispatches.length, 0);
  assert.ok(spoken.some((t) => /Countdown cancelled/i.test(t)));
  assert.equal(parseSosVoiceResponse("yes I'm okay"), 'confirm_safe');
  engine.destroy();
});

test('6. User pressing SEND SOS immediately sends manual_sos alert without waiting 30s', async () => {
  const { engine, dispatches, spoken } = makeHarness();
  engine.recordLocation({ lat: 12.9295, lon: 77.5801, accuracy: 6 }, 1_000_000);
  engine.startConfirmation('Heat stress detected', 1_000_000);

  const sentSnap = await engine.triggerManualSos('User pressed SEND SOS', 1_003_000);
  assert.equal(sentSnap.state, SOS_STATES.ALERT_SENT);
  assert.equal(sentSnap.triggerType, 'manual_sos');
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].trigger_type, 'manual_sos');
  assert.match(sentSnap.alertDelivery.alertMessage, /Manually triggered SOS by the user/i);
  assert.ok(spoken.some((t) => /emergency contact has been notified/i.test(t)));
  assert.equal(parseSosVoiceResponse('please send SOS help'), 'send_sos');
  engine.destroy();
});

test('7 & 8 & 9. 30-second timeout triggers automatic SOS once; no duplicate countdowns or duplicate alerts', async () => {
  const { engine, dispatches, setNow } = makeHarness();
  engine.recordLocation({ lat: 12.9295, lon: 77.5801, accuracy: 5 }, 1_000_000);

  const first = engine.startConfirmation('Critical heat load', 1_000_000);
  const firstId = first.incidentId;
  // Calling startConfirmation again (simulating React re-render/re-evaluation) must NOT reset deadline or incidentId
  setNow(1_012_000);
  const dupCall = engine.startConfirmation('Repeated warning', 1_012_000);
  assert.equal(dupCall.incidentId, firstId);

  // Reach 30s expiry -> triggers automatic SOS dispatch
  setNow(1_030_000);
  engine.tickCountdown(1_030_000);
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(engine.getSnapshot().state, SOS_STATES.ALERT_SENT);
  assert.equal(engine.getSnapshot().triggerType, 'automatic_timeout');
  assert.equal(dispatches.length, 1);

  // Attempting to fire manual/extra SOS for the same active sent incident is blocked
  await engine.triggerManualSos('Duplicate click', 1_031_000);
  assert.equal(dispatches.length, 1);
  engine.destroy();
});

test('10. GPS unavailable uses Last Known Location explicitly OR omits coordinates without fabrication', async () => {
  const h1 = makeHarness();
  // Stale location recorded 90s earlier -> flagged as is_last_known = true
  h1.engine.recordLocation({ lat: 12.9310, lon: 77.5820, label: 'Metro Gate' }, 910_000);
  await h1.engine.triggerManualSos('Manual test', 1_000_000);
  assert.equal(h1.dispatches[0].location.is_last_known, true);
  assert.match(h1.engine.getSnapshot().alertDelivery.alertMessage, /Last known location: 12\.93100, 77\.58200/);
  h1.engine.destroy();

  // Completely absent GPS -> never fabricates coordinates
  const h2 = makeHarness();
  await h2.engine.triggerManualSos('No GPS test', 1_000_000);
  assert.equal(h2.dispatches[0].location, null);
  assert.match(h2.engine.getSnapshot().alertDelivery.alertMessage, /Location: Unavailable/);
  h2.engine.destroy();
});

test('11. Internet unavailable sets ALERT_FAILED with offline SMS/Call fallback and voice failure prompt', async () => {
  const spoken = [];
  const dispatches = [];
  const vm = new VoiceAnnouncementManager({ speakFn: (text) => spoken.push(text) });
  const engine = new ThermalSosEngine({
    voiceManager: vm,
    settings: VALID_CONTACT,
    isOnlineFn: () => false,
    dispatchSosFn: async (payload) => {
      dispatches.push(payload);
      return { status: 'ALERT_SENT', delivered: true };
    },
  });
  const snap = await engine.triggerManualSos('Offline SOS', 1_000_000);
  assert.equal(snap.state, SOS_STATES.ALERT_FAILED);
  assert.equal(snap.alertDelivery.delivered, false);
  assert.equal(dispatches.length, 0);
  assert.match(snap.alertDelivery.smsHref, /^sms:\+919876543210\?body=/);
  assert.equal(snap.alertDelivery.telHref, 'tel:+919876543210');
  assert.ok(spoken.some((t) => /could not send your emergency alert/i.test(t)));
  engine.destroy();
});

test('12 & 13. Notification success vs failure states are cleanly surfaced and never spoofed', async () => {
  const okHarness = makeHarness({
    dispatchResult: { status: 'ALERT_SENT', delivered: true, detail: 'Webhook 200 OK' },
  });
  const okSnap = await okHarness.engine.triggerManualSos('OK test', 1_000_000);
  assert.equal(okSnap.state, SOS_STATES.ALERT_SENT);
  assert.equal(okSnap.alertDelivery.delivered, true);
  okHarness.engine.destroy();

  const failHarness = makeHarness({
    onDispatch: async () => {
      throw new Error('502 Gateway Timeout');
    },
  });
  const failSnap = await failHarness.engine.triggerManualSos('Fail test', 1_000_000);
  assert.equal(failSnap.state, SOS_STATES.ALERT_FAILED);
  assert.equal(failSnap.alertDelivery.delivered, false);
  assert.match(failSnap.alertDelivery.detail, /502 Gateway Timeout/);
  failHarness.engine.destroy();
});

test('14. Unconfigured emergency contact blocks automated SOS escalation and reports clear guidance', async () => {
  const badSettings = { ...VALID_CONTACT, contactName: '', contactPhone: '123' };
  assert.equal(isValidEmergencyContact(badSettings), false);

  const { engine, dispatches } = makeHarness({ settings: badSettings });
  const warnSnap = engine.evaluateConditions({
    estimatedProxyTempC: 38.6,
    safeCeilingC: 38.2,
    symptoms: ['dizziness'],
    now: 1_000_000,
  });
  // Falls back to THERMAL_WARNING with clear contactMissingError instead of bogus alert
  assert.equal(warnSnap.state, SOS_STATES.THERMAL_WARNING);
  assert.match(warnSnap.contactMissingError, /valid emergency contact/i);

  const failManual = await engine.triggerManualSos('No contact', 1_005_000);
  assert.equal(failManual.state, SOS_STATES.ALERT_FAILED);
  assert.equal(dispatches.length, 0);
  engine.destroy();
});

test('15. Resolving an emergency incident allows a brand-new incident to be created subsequently', async () => {
  const { engine, dispatches, setNow } = makeHarness();
  const s1 = await engine.triggerManualSos('Incident 1', 1_000_000);
  const id1 = s1.incidentId;
  assert.equal(s1.state, SOS_STATES.ALERT_SENT);
  assert.equal(dispatches.length, 1);

  const resolved = engine.resolveIncident(1_020_000);
  assert.equal(resolved.state, SOS_STATES.INCIDENT_RESOLVED);
  assert.equal(resolved.incidentId, null);

  setNow(1_050_000);
  const s2 = await engine.triggerManualSos('Incident 2', 1_050_000);
  assert.equal(s2.state, SOS_STATES.ALERT_SENT);
  assert.notEqual(s2.incidentId, id1);
  assert.equal(dispatches.length, 2);
  engine.destroy();
});

test('16. Live GPS refresh captures fresh emergency coordinates at SOS trigger and falls back cleanly on error', async () => {
  const dispatchesOk = [];
  const vmOk = new VoiceAnnouncementManager({ speakFn: () => {} });
  const okEngine = new ThermalSosEngine({
    voiceManager: vmOk,
    settings: VALID_CONTACT,
    refreshLocationFn: async () => ({ lat: 12.9277, lon: 77.5844, accuracy: 7 }),
    dispatchSosFn: async (payload) => {
      dispatchesOk.push(payload);
      return { status: 'ALERT_SENT', delivered: true, alert_message: 'ok' };
    },
  });
  okEngine.recordLocation({ lat: 12.9295, lon: 77.5801, label: 'Old Start' }, 900_000);
  const sFresh = await okEngine.triggerManualSos('Mid-route SOS', 1_000_000);
  assert.equal(sFresh.state, SOS_STATES.ALERT_SENT);
  assert.equal(dispatchesOk[0].location.lat, 12.9277);
  assert.equal(dispatchesOk[0].location.lon, 77.5844);
  assert.equal(dispatchesOk[0].location.is_last_known, false);
  okEngine.destroy();

  const dispatchesFallback = [];
  const vmFb = new VoiceAnnouncementManager({ speakFn: () => {} });
  const fbEngine = new ThermalSosEngine({
    voiceManager: vmFb,
    settings: VALID_CONTACT,
    refreshLocationFn: async () => {
      throw new Error('GPS timeout');
    },
    dispatchSosFn: async (payload) => {
      dispatchesFallback.push(payload);
      return { status: 'ALERT_SENT', delivered: true, alert_message: 'ok' };
    },
  });
  fbEngine.recordLocation({ lat: 12.9288, lon: 77.5812, label: 'Walk Point' }, 900_000);
  const sFb = await fbEngine.triggerManualSos('Fallback SOS', 1_000_000);
  assert.equal(sFb.state, SOS_STATES.ALERT_SENT);
  assert.equal(dispatchesFallback[0].location.lat, 12.9288);
  assert.equal(dispatchesFallback[0].location.is_last_known, true);
  fbEngine.destroy();
});

test('17. Pitstop-mitigated safe route staying below ceiling (37.97C vs 38.1C cap) stays NORMAL without false warning', () => {
  const { engine, spoken } = makeHarness();
  const snap = engine.evaluateConditions({
    estimatedProxyTempC: 37.97,
    safeCeilingC: 38.1,
    ambientC: 39.2,
    routeBreached: false,
    thermalDesert: false,
    now: 1_000_000,
  });
  assert.equal(snap.state, SOS_STATES.NORMAL);
  assert.equal(snap.riskAssessment.riskLevel, 'MODERATE');
  assert.equal(snap.riskAssessment.warningRecommended, false);
  assert.equal(spoken.length, 0);
  engine.destroy();
});
