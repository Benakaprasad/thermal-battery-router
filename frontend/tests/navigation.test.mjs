import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRouteIndex,
  haversineDistanceM,
  matchLocationToRoute,
} from '../src/navigation/geo.js';
import {
  VOICE_PRIORITY,
  VoiceAnnouncementManager,
  loadVoicePrefs,
  normalizeSpeechText,
  parseVoiceCommand,
  rankDeviceVoices,
} from '../src/navigation/voiceManager.js';
import {
  NAV_STATUS,
  NavigationEngine,
} from '../src/navigation/navEngine.js';

function makeSampleRoute({ withPitstop = false } = {}) {
  // Path:
  // (12.9300, 77.5800) -- ~220m east --> (12.9300, 77.5820)
  // -- ~220m north --> (12.9320, 77.5820)
  const coords = [
    [77.5800, 12.9300],
    [77.5810, 12.9300],
    [77.5820, 12.9300],
    [77.5820, 12.9310],
    [77.5820, 12.9320],
  ];

  const leg1Dist = haversineDistanceM({ lat: 12.9300, lon: 77.5800 }, { lat: 12.9300, lon: 77.5820 });
  const leg2Dist = haversineDistanceM({ lat: 12.9300, lon: 77.5820 }, { lat: 12.9320, lon: 77.5820 });

  const steps = [
    {
      step_id: 'step-0',
      index: 0,
      type: 'walk',
      maneuver_type: 'DEPART',
      instruction: 'Your journey has started. Head east on 11th Main Road.',
      short_instruction: 'Head east on 11th Main Road',
      road_name: '11th Main Road',
      distance_m: 0,
      duration_s: 0,
      cumulative_start_m: 0,
      cumulative_end_m: 0,
      start_location: { lat: 12.9300, lon: 77.5800 },
      end_location: { lat: 12.9300, lon: 77.5800 },
    },
    {
      step_id: 'step-1',
      index: 1,
      type: 'walk',
      maneuver_type: 'STRAIGHT',
      instruction: 'Continue straight on 11th Main Road.',
      short_instruction: 'Continue on 11th Main Road',
      road_name: '11th Main Road',
      distance_m: leg1Dist,
      duration_s: leg1Dist / 1.35,
      cumulative_start_m: 0,
      cumulative_end_m: leg1Dist,
      start_location: { lat: 12.9300, lon: 77.5800 },
      end_location: { lat: 12.9300, lon: 77.5820 },
      geometry: [
        [77.5800, 12.9300],
        [77.5810, 12.9300],
        [77.5820, 12.9300],
      ],
    },
  ];

  let nextCum = leg1Dist;
  if (withPitstop) {
    steps.push({
      step_id: 'step-pit',
      index: steps.length,
      type: 'pitstop',
      maneuver_type: 'PITSTOP',
      instruction: 'Stop at Jayanagar AC Mall for cooling.',
      short_instruction: 'Cool down at Jayanagar AC Mall',
      road_name: 'Jayanagar AC Mall',
      distance_m: 0,
      duration_s: 300,
      cumulative_start_m: leg1Dist,
      cumulative_end_m: leg1Dist,
      start_location: { lat: 12.9300, lon: 77.5820 },
      end_location: { lat: 12.9300, lon: 77.5820 },
      pitstop: { id: 'ps-1', name: 'Jayanagar AC Mall', cooling_drop_c: 0.45 },
    });
  }

  steps.push({
    step_id: 'step-2',
    index: steps.length,
    type: 'walk',
    maneuver_type: 'TURN_LEFT',
    instruction: 'Turn left onto 4th Block Avenue.',
    short_instruction: 'Turn left onto 4th Block Avenue',
    road_name: '4th Block Avenue',
    distance_m: leg2Dist,
    duration_s: leg2Dist / 1.35,
    cumulative_start_m: nextCum,
    cumulative_end_m: nextCum + leg2Dist,
    start_location: { lat: 12.9300, lon: 77.5820 },
    end_location: { lat: 12.9320, lon: 77.5820 },
    crosses_major_road: true,
    crossing_caution: 'Major intersection ahead. Proceed with caution.',
    geometry: [
      [77.5820, 12.9300],
      [77.5820, 12.9310],
      [77.5820, 12.9320],
    ],
  });

  steps.push({
    step_id: 'step-arrive',
    index: steps.length,
    type: 'arrive',
    maneuver_type: 'ARRIVE',
    instruction: 'You have arrived at your destination.',
    short_instruction: 'Destination reached',
    distance_m: 0,
    duration_s: 0,
    cumulative_start_m: nextCum + leg2Dist,
    cumulative_end_m: nextCum + leg2Dist,
    start_location: { lat: 12.9320, lon: 77.5820 },
    end_location: { lat: 12.9320, lon: 77.5820 },
  });

  return {
    geometry: { type: 'LineString', coordinates: coords },
    navigation_steps: steps,
  };
}

test('geo matching projects onto active leg and yields activeStepGeometry & nextTurnLocation', () => {
  const route = makeSampleRoute();
  const idx = buildRouteIndex(route.geometry.coordinates, route.navigation_steps);
  const match = matchLocationToRoute(idx, { lat: 12.93002, lon: 77.5808 }, { headingDeg: 90 });

  assert.ok(match);
  assert.ok(match.crossTrackErrorM < 5);
  assert.equal(match.activeStep.step_id, 'step-1');
  assert.equal(match.nextManeuver.step_id, 'step-2');
  assert.ok(match.activeStepGeometry.length >= 2);
  assert.ok(Math.abs(match.nextTurnLocation.lat - 12.9300) < 0.0005);
  assert.ok(match.distToNextManeuverM > 100 && match.distToNextManeuverM < 160);
});

test('full turn-by-turn sequence: synchronized visuals, 150m/50m/now warnings, turn completion, arrival', () => {
  const spoken = [];
  const vm = new VoiceAnnouncementManager({
    speakFn: (text) => spoken.push(text),
  });
  const engine = new NavigationEngine({ voiceManager: vm });
  const route = makeSampleRoute();

  const s0 = engine.startNavigation(route, { now: 1000 });
  assert.equal(s0.status, NAV_STATUS.NAVIGATING);
  assert.ok(s0.activeStepGeometry.length >= 2);
  assert.ok(spoken[0].includes('Head east'));

  // ~130m before turn (<= 150m)
  const sFar = engine.updateGpsFix({ lat: 12.9300, lon: 77.5808, accuracy: 5, speed: 1.3 }, 5000);
  assert.equal(sFar.nextManeuver.maneuver_type, 'TURN_LEFT');
  assert.ok(spoken.some((t) => /turn left in \d+ metres onto 4th block avenue/i.test(t)));

  // ~40m before turn (<= 50m)
  engine.updateGpsFix({ lat: 12.9300, lon: 77.58165, accuracy: 5, speed: 1.3 }, 9000);
  const countAfterNear = spoken.length;
  // Repeated nearby fix inside same tier should not duplicate announcement
  engine.updateGpsFix({ lat: 12.9300, lon: 77.58167, accuracy: 5, speed: 1.3 }, 10000);
  assert.equal(spoken.length, countAfterNear);

  // At intersection (now threshold) -> includes major junction caution
  engine.updateGpsFix({ lat: 12.9300, lon: 77.58193, accuracy: 4, speed: 1.3 }, 13000);
  assert.ok(spoken.some((t) => /Turn left onto 4th Block Avenue now/i.test(t)));
  assert.ok(spoken.some((t) => /Proceed with caution/i.test(t)));

  // After completing turn onto north leg
  const sAfterTurn = engine.updateGpsFix({ lat: 12.9305, lon: 77.5820, accuracy: 4, speed: 1.4 }, 20000);
  assert.equal(sAfterTurn.activeStep.step_id, 'step-2');
  assert.ok(spoken.some((t) => /Continue straight onto 4th Block Avenue/i.test(t)));

  // Arrive at destination
  const sArrived = engine.updateGpsFix({ lat: 12.93195, lon: 77.5820, accuracy: 4, speed: 1.2 }, 35000);
  assert.equal(sArrived.status, NAV_STATUS.ARRIVED);
  assert.ok(spoken.some((t) => /arrived at your destination/i.test(t)));
});

test('pitstop approach, arrival pause, and resumeFromPitstop advance to next leg', () => {
  const spoken = [];
  const vm = new VoiceAnnouncementManager({ speakFn: (text) => spoken.push(text) });
  const engine = new NavigationEngine({ voiceManager: vm });
  const route = makeSampleRoute({ withPitstop: true });

  engine.startNavigation(route, { now: 1000 });
  engine.updateGpsFix({ lat: 12.9300, lon: 77.5810, accuracy: 5 }, 5000);
  assert.ok(spoken.some((t) => /cooling stop at Jayanagar air-conditioned Mall/i.test(t)));

  const atStop = engine.updateGpsFix({ lat: 12.9300, lon: 77.5819, accuracy: 5 }, 10000);
  assert.equal(atStop.status, NAV_STATUS.AT_PITSTOP);
  assert.ok(spoken.some((t) => /arrived at your cooling stop, Jayanagar air-conditioned Mall/i.test(t)));

  const resumed = engine.resumeFromPitstop(15000);
  assert.equal(resumed.status, NAV_STATUS.NAVIGATING);
  assert.equal(resumed.activeStep.step_id, 'step-2');
  assert.ok(spoken.some((t) => /Resuming journey from cooling stop/i.test(t)));
});

test('off-route 3-fix hysteresis triggers reroute immediately (first reroute not blocked by cooldown) and recovers', () => {
  const spoken = [];
  const reroutes = [];
  const vm = new VoiceAnnouncementManager({ speakFn: (text) => spoken.push(text) });
  const engine = new NavigationEngine({
    voiceManager: vm,
    rerouteThresholdM: 30,
    rerouteConsecutiveFixes: 3,
    rerouteCooldownMs: 10000,
    onRerouteNeeded: (payload) => reroutes.push(payload),
  });
  const route = makeSampleRoute();

  // Start at t=1000 (< cooldown 10000) to confirm lastRerouteAt=-Infinity works
  engine.startNavigation(route, { now: 1000 });
  // 3 consecutive off-route fixes (~90m south of eastbound route)
  engine.updateGpsFix({ lat: 12.9292, lon: 77.5806, accuracy: 5 }, 2000);
  assert.equal(reroutes.length, 0);
  engine.updateGpsFix({ lat: 12.9292, lon: 77.5807, accuracy: 5 }, 3000);
  assert.equal(reroutes.length, 0);
  const rerouting = engine.updateGpsFix({ lat: 12.9292, lon: 77.5808, accuracy: 5 }, 4000);
  assert.equal(rerouting.status, NAV_STATUS.REROUTING);
  assert.equal(reroutes.length, 1);
  assert.ok(spoken.some((t) => /off route/i.test(t)));

  const recovered = engine.setReroutedRoute(makeSampleRoute(), {
    fix: { lat: 12.9300, lon: 77.5808 },
    now: 5000,
  });
  assert.equal(recovered.status, NAV_STATUS.NAVIGATING);
  assert.ok(spoken.some((t) => /Route recalculated/i.test(t)));
});

test('GPS timeout triggers GPS_LOST warning and subsequent fix restores NAVIGATING', () => {
  const spoken = [];
  const vm = new VoiceAnnouncementManager({ speakFn: (text) => spoken.push(text) });
  const engine = new NavigationEngine({ voiceManager: vm, gpsTimeoutMs: 8000 });

  engine.startNavigation(makeSampleRoute(), { now: 1000 });
  const lost = engine.checkGpsTimeout(10000);
  assert.equal(lost.status, NAV_STATUS.GPS_LOST);
  assert.equal(lost.gpsLost, true);
  assert.ok(spoken.some((t) => /GPS signal lost/i.test(t)));

  const restored = engine.updateGpsFix({ lat: 12.9300, lon: 77.5804, accuracy: 6 }, 12000);
  assert.equal(restored.status, NAV_STATUS.NAVIGATING);
  assert.equal(restored.gpsLost, false);
  assert.ok(spoken.some((t) => /GPS signal restored/i.test(t)));
});

test('Mute silences routine navigation speech while preserving CRITICAL thermal emergency alerts', () => {
  const spoken = [];
  const vm = new VoiceAnnouncementManager({
    muted: true,
    speakFn: (text) => spoken.push(text),
  });
  const engine = new NavigationEngine({ voiceManager: vm });

  engine.startNavigation(makeSampleRoute(), { now: 1000 });
  engine.updateGpsFix({ lat: 12.9300, lon: 77.5808, accuracy: 5 }, 3000);
  // Routine navigation instructions should be suppressed while muted
  assert.equal(spoken.length, 0);

  // Critical emergency thermal alert MUST still speak through mute
  engine.triggerThermalEmergencyAlert('Critical heat risk detected. Seek shade now.', 5000);
  assert.equal(spoken.length, 1);
  assert.match(spoken[0], /Critical heat risk/i);
});

test('Voice priority preemption interrupts lower-priority speech cleanly', () => {
  let stopCount = 0;
  const spoken = [];
  let finishFirst = null;

  const vm = new VoiceAnnouncementManager({
    speakFn: (text, { onDone }) => {
      spoken.push(text);
      if (text === 'Low reassurance') {
        return new Promise((resolve) => {
          finishFirst = () => {
            onDone?.();
            resolve();
          };
        });
      }
      return undefined;
    },
    stopFn: () => {
      stopCount += 1;
    },
  });

  vm.announce('Low reassurance', { priority: VOICE_PRIORITY.LOW, key: 'low', now: 1000 });
  vm.announce('Turn left now', { priority: VOICE_PRIORITY.HIGH, key: 'high', now: 1100 });
  assert.equal(stopCount, 1);
  assert.deepEqual(spoken, ['Low reassurance', 'Turn left now']);
  finishFirst?.();
});

test('Accessibility mode: detailed start, Where Am I status, Repeat, and voice commands', () => {
  const spoken = [];
  const vm = new VoiceAnnouncementManager({ speakFn: (text) => spoken.push(text) });
  const engine = new NavigationEngine({ voiceManager: vm });

  engine.startNavigation(makeSampleRoute(), { accessibilityMode: true, now: 1000 });
  assert.ok(spoken[0].includes('Audio accessibility guidance active'));

  engine.updateGpsFix({ lat: 12.9300, lon: 77.5805, accuracy: 4 }, 3000);
  engine.speakCurrentStatus(4000);
  assert.ok(spoken[spoken.length - 1].includes('11th Main Road'));
  assert.ok(spoken[spoken.length - 1].includes('remaining to destination'));

  const beforeRepeat = spoken.length;
  engine.repeatLastInstruction(5000);
  assert.equal(spoken.length, beforeRepeat + 1);

  assert.equal(parseVoiceCommand('repeat last instruction'), 'repeat');
  assert.equal(parseVoiceCommand('where am I right now'), 'status');
  assert.equal(parseVoiceCommand('pause navigation'), 'pause');
  assert.equal(parseVoiceCommand('recenter map'), 'recenter');
  assert.equal(parseVoiceCommand('mute voice'), 'mute');
});

test('Voice ranker selects natural en-IN voice over robotic voices & excludes non-English', () => {
  const ranked = rankDeviceVoices([
    { name: 'Fred', voiceURI: 'Fred', lang: 'en-US', localService: true },
    { name: 'Google US English', voiceURI: 'Google US English', lang: 'en-US', localService: false },
    { name: 'Microsoft Neerja Online (Natural)', voiceURI: 'Neerja-IN', lang: 'en-IN', localService: false },
    { name: 'Rishi', voiceURI: 'Rishi-IN', lang: 'en-IN', localService: true },
    { name: 'espeak en-in', voiceURI: 'espeak', lang: 'en-IN', localService: true },
    { name: 'Amélie', voiceURI: 'Amelie', lang: 'fr-FR', localService: true },
  ], 'en-IN');

  assert.equal(ranked[0].name, 'Microsoft Neerja Online (Natural)');
  assert.ok(ranked.findIndex((v) => v.name === 'Rishi') < ranked.findIndex((v) => v.name === 'Fred'));
  assert.ok(!ranked.some((v) => v.lang === 'fr-FR'));
});

test('Voice preview, speech normalization, preference persistence, and single-pass offline fallback', async () => {
  assert.equal(
    normalizeSpeechText('Turn left onto MG Rd. Stop at AC shelter.'),
    'Turn left onto M.G. Road. Stop at air-conditioned shelter.',
  );

  // Mock localStorage in Node
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };

  const vm1 = new VoiceAnnouncementManager({
    persistPrefs: true,
    speakFn: () => {},
  });
  vm1.setConfig({ provider: 'auto', lang: 'en-IN', neuralVoiceId: 'en-IN-PrabhatNeural', rate: 0.92 });
  const reloaded = loadVoicePrefs();
  assert.equal(reloaded.neuralVoiceId, 'en-IN-PrabhatNeural');
  assert.equal(reloaded.lang, 'en-IN');
  assert.equal(reloaded.rate, 0.92);

  // Preview speaks immediately even if muted flag was set previously
  const previewSpoken = [];
  const vmPreview = new VoiceAnnouncementManager({
    muted: true,
    speakFn: (text) => previewSpoken.push(text),
  });
  vmPreview.previewVoice('Turn left in 150 metres onto MG Rd.', 9000);
  assert.equal(previewSpoken.length, 1);
  assert.match(previewSpoken[0], /M\.G\. Road/);
  assert.equal(vmPreview.isMuted(), true);

  // Offline / cloud-failure fallback inside _speakPlatform triggers device fallback ONCE (no duplicates)
  const fallbackSpoken = [];
  const vmFallback = new VoiceAnnouncementManager({
    provider: 'auto',
    fetchTtsFn: async () => {
      throw new Error('Network offline');
    },
  });
  vmFallback._playNeuralAudio = async () => false;
  vmFallback._speakDeviceOnly = async (text) => {
    fallbackSpoken.push(text);
  };
  await vmFallback._speakPlatform('Turn right in 50 metres.');
  assert.equal(fallbackSpoken.length, 1);
  assert.equal(vmFallback.usingFallback, true);
});

test('NavigationEngine ingests real /api/route payload shape (routes.safe_route.geojson) for start and emergency triage reroute', () => {
  const spoken = [];
  const vm = new VoiceAnnouncementManager({ speakFn: (text) => spoken.push(text) });
  const nav = new NavigationEngine({ voiceManager: vm });

  const realApiRoutePayload = {
    mode_used: 'pitstop_rescue',
    routes: {
      safe_route: {
        geojson: {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [77.5801, 12.9295],
              [77.5811, 12.9295],
              [77.5811, 12.9285],
            ],
          },
        },
        coords: [
          [77.5801, 12.9295],
          [77.5811, 12.9295],
          [77.5811, 12.9285],
        ],
      },
    },
    navigation_steps: [
      {
        step_id: 'step-0',
        index: 0,
        type: 'walk',
        maneuver_type: 'DEPART',
        instruction: 'Head east on 11th Main Road for 110 metres.',
        road_name: '11th Main Road',
        distance_m: 110,
        duration_s: 110,
        start_location: { lat: 12.9295, lon: 77.5801 },
        end_location: { lat: 12.9295, lon: 77.5811 },
        geometry: [
          [77.5801, 12.9295],
          [77.5811, 12.9295],
        ],
      },
      {
        step_id: 'step-1',
        index: 1,
        type: 'pitstop',
        maneuver_type: 'PITSTOP',
        instruction: 'Stop at nearest AC pharmacy: MedPlus Jayanagar.',
        road_name: 'MedPlus Jayanagar',
        distance_m: 110,
        duration_s: 300,
        start_location: { lat: 12.9295, lon: 77.5811 },
        end_location: { lat: 12.9285, lon: 77.5811 },
        geometry: [
          [77.5811, 12.9295],
          [77.5811, 12.9285],
        ],
      },
    ],
  };

  const snap = nav.startNavigation(realApiRoutePayload, { mode: 'live' });
  assert.equal(snap.status, NAV_STATUS.NAVIGATING);
  assert.equal(snap.steps.length, 2);
  assert.ok(snap.activeStepGeometry.length >= 2);

  // Emergency triage reroute replacing active route with urgent AC clinic path
  const emergencyTriagePayload = {
    mode_used: 'emergency_shelter_triage',
    routes: {
      safe_route: {
        geojson: {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [77.5808, 12.9295],
              [77.5820, 12.9295],
            ],
          },
        },
      },
    },
    navigation_steps: [
      {
        step_id: 'triage-0',
        index: 0,
        type: 'pitstop',
        maneuver_type: 'PITSTOP',
        instruction: 'Proceed straight 130 metres to Apollo Clinic.',
        road_name: 'Apollo Clinic',
        distance_m: 130,
        duration_s: 130,
        start_location: { lat: 12.9295, lon: 77.5808 },
        end_location: { lat: 12.9295, lon: 77.5820 },
        geometry: [
          [77.5808, 12.9295],
          [77.5820, 12.9295],
        ],
      },
    ],
  };

  const rerouted = nav.setReroutedRoute(emergencyTriagePayload, { fix: { lat: 12.9295, lon: 77.5808 } });
  assert.equal(rerouted.status, NAV_STATUS.NAVIGATING);
  assert.equal(rerouted.steps[0].step_id, 'triage-0');
  assert.ok(spoken.some((t) => /Route recalculated/i.test(t)));
});


