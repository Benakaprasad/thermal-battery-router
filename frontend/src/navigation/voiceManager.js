import { fetchNeuralTtsBlob } from '../api/client.js';

export const VOICE_PRIORITY = Object.freeze({
  LOW: 1,
  NORMAL: 2,
  HIGH: 3,
  CRITICAL: 4,
});

export const VOICE_PREFS_STORAGE_KEY = 'thermal_nav_voice_prefs_v1';

export const CURATED_NEURAL_VOICES = Object.freeze([
  {
    id: 'en-IN-NeerjaExpressiveNeural',
    label: 'Neerja — Natural Indian English (Recommended)',
    locale: 'en-IN',
    gender: 'Female',
  },
  {
    id: 'en-IN-NeerjaNeural',
    label: 'Neerja Calm — Clear Indian English',
    locale: 'en-IN',
    gender: 'Female',
  },
  {
    id: 'en-IN-PrabhatNeural',
    label: 'Prabhat — Warm Indian English',
    locale: 'en-IN',
    gender: 'Male',
  },
  {
    id: 'en-US-AvaNeural',
    label: 'Ava — Natural US English',
    locale: 'en-US',
    gender: 'Female',
  },
  {
    id: 'en-US-AndrewNeural',
    label: 'Andrew — Calm US English',
    locale: 'en-US',
    gender: 'Male',
  },
  {
    id: 'en-GB-SoniaNeural',
    label: 'Sonia — Clear UK English',
    locale: 'en-GB',
    gender: 'Female',
  },
]);

export const DEFAULT_VOICE_PREFS = Object.freeze({
  provider: 'auto', // 'auto' (Neural + Offline Fallback) | 'neural' | 'device'
  lang: 'en-IN',
  neuralVoiceId: 'en-IN-NeerjaExpressiveNeural',
  deviceVoiceURI: '', // '' means auto-pick highest-ranked natural voice
  rate: 0.98,
  pitch: 1.0,
  muted: false,
});

const ROBOTIC_VOICE_PATTERNS =
  /\b(espeak|pico|flite|festival|compact|fred|albert|ralph|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|organ|trinoids|whisper|zarvox|kathy|junior)\b/i;
const NATURAL_VOICE_PATTERNS =
  /\b(neural|natural|online|expressive|enhanced|premium|siri|google|network|studio|wavenet|rishi|veena|neerja|samantha|ava|aria|jenny|sonia|daniel|arthur|andrew|libby)\b/i;

export function loadVoicePrefs() {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_VOICE_PREFS };
    const raw = localStorage.getItem(VOICE_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VOICE_PREFS };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_VOICE_PREFS,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
      rate: Number.isFinite(Number(parsed?.rate))
        ? Math.max(0.75, Math.min(1.25, Number(parsed.rate)))
        : DEFAULT_VOICE_PREFS.rate,
      pitch: Number.isFinite(Number(parsed?.pitch))
        ? Math.max(0.85, Math.min(1.15, Number(parsed.pitch)))
        : DEFAULT_VOICE_PREFS.pitch,
    };
  } catch {
    return { ...DEFAULT_VOICE_PREFS };
  }
}

export function saveVoicePrefs(prefs) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(VOICE_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

export function normalizeSpeechText(text) {
  let s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';

  // Clean natural spacing for acronyms & street abbreviations (preserve sentence-ending periods)
  s = s
    .replace(/\bMG\s+(Rd|Road)\b/gi, 'M.G. Road')
    .replace(/\bBMTC\b/g, 'B.M.T.C.')
    .replace(/\bAC\b/g, 'air-conditioned')
    .replace(/\bRd\b\.?(?=\s+[a-z]|$)/g, 'Road')
    .replace(/\bRd\b/g, 'Road')
    .replace(/\bAve\b\.?(?=\s+[a-z]|$)/g, 'Avenue')
    .replace(/\bAve\b/g, 'Avenue')
    .replace(/\bBlvd\b\.?(?=\s+[a-z]|$)/g, 'Boulevard')
    .replace(/\bBlvd\b/g, 'Boulevard')
    .replace(/\bLn\b\.?(?=\s+[a-z]|$)/g, 'Lane')
    .replace(/\bLn\b/g, 'Lane')
    .replace(/\bHwy\b\.?(?=\s+[a-z]|$)/g, 'Highway')
    .replace(/\bHwy\b/g, 'Highway')
    .replace(/\bJct\b\.?(?=\s+[a-z]|$)/g, 'Junction')
    .replace(/\bJct\b/g, 'Junction')
    .replace(/(\d+(?:\.\d+)?)\s*°C\b/g, '$1 degrees Celsius')
    .replace(/\bT_core\b/g, 'core body temperature');

  // Remove awkward mid-sentence periods between distance and turn phrases if any remain
  s = s.replace(/\.\s+(in\s+\d+\s+(?:metres|kilometres))/gi, ' $1');
  return s;
}

/**
 * Ranks Android / Browser TTS voices cleanly so human-like natural en-IN voices win,
 * while strong neural en-US / en-GB voices beat legacy robotic voices.
 */
export function rankDeviceVoices(voices = [], preferredLang = 'en-IN') {
  if (!Array.isArray(voices) || !voices.length) return [];
  const pref = String(preferredLang || 'en-IN').toLowerCase();
  const prefBase = pref.split('-')[0];

  const scored = voices.map((v, index) => {
    const name = String(v?.name || '');
    const uri = String(v?.voiceURI || v?.name || String(index));
    const lang = String(v?.lang || '');
    const lowerLang = lang.toLowerCase();
    const combined = `${name} ${uri} ${lang}`;

    if (!lowerLang.startsWith(prefBase)) {
      return { voice: v, index, uri, name, lang, score: -1000 };
    }

    let score = 0;
    if (lowerLang === pref) score += 55;
    else if (lowerLang.startsWith('en-in')) score += 45;
    else if (lowerLang.startsWith('en-gb') || lowerLang.startsWith('en-us') || lowerLang.startsWith('en-au')) {
      score += 32;
    } else {
      score += 15;
    }

    if (/\b(neural|natural|online|expressive)\b/i.test(combined)) score += 120;
    else if (/\b(enhanced|premium|siri|wavenet|studio)\b/i.test(combined)) score += 105;
    else if (/\b(google)\b/i.test(combined)) score += 90;
    else if (/-network\b/i.test(combined)) score += 85;
    else if (/-local\b/i.test(combined) && lowerLang.startsWith('en-in')) score += 65;
    else if (NATURAL_VOICE_PATTERNS.test(combined)) score += 60;

    // Gentle preference for calm clear voices commonly tuned for navigation
    if (/\b(neerja|rishi|veena|ava|samantha|sonia|andrew|jenny|daniel|karen)\b/i.test(combined)) {
      score += 20;
    }

    if (v?.localService === false && /\bgoogle\b/i.test(name)) {
      score += 15;
    }

    if (ROBOTIC_VOICE_PATTERNS.test(combined)) {
      score -= 220;
    }

    return { voice: v, index, uri, name, lang, score };
  });

  return scored
    .filter((item) => item.score > -500)
    .sort((a, b) => b.score - a.score);
}

async function loadNativeTts() {
  try {
    if (typeof window === 'undefined') return null;
    const isNative = Boolean(window?.Capacitor?.isNativePlatform?.());
    if (!isNative) return null;
    const mod = await import('@capacitor-community/text-to-speech');
    return mod?.TextToSpeech || null;
  } catch {
    return null;
  }
}

export class VoiceAnnouncementManager {
  constructor({
    speakFn = null,
    stopFn = null,
    fetchTtsFn = null,
    rate = DEFAULT_VOICE_PREFS.rate,
    pitch = DEFAULT_VOICE_PREFS.pitch,
    lang = DEFAULT_VOICE_PREFS.lang,
    provider = DEFAULT_VOICE_PREFS.provider,
    neuralVoiceId = DEFAULT_VOICE_PREFS.neuralVoiceId,
    deviceVoiceURI = DEFAULT_VOICE_PREFS.deviceVoiceURI,
    muted = false,
    persistPrefs = false,
    onSpeak = null,
    onStateUpdate = null,
  } = {}) {
    this.speakFn = speakFn;
    this.stopFn = stopFn;
    this.fetchTtsFn = fetchTtsFn;
    this.persistPrefs = Boolean(persistPrefs);

    const saved = this.persistPrefs ? loadVoicePrefs() : DEFAULT_VOICE_PREFS;
    this.rate = this.persistPrefs ? saved.rate : rate;
    this.pitch = this.persistPrefs ? saved.pitch : pitch;
    this.lang = this.persistPrefs ? saved.lang : lang;
    this.provider = this.persistPrefs ? saved.provider : provider;
    this.neuralVoiceId = this.persistPrefs ? saved.neuralVoiceId : neuralVoiceId;
    this.deviceVoiceURI = this.persistPrefs ? saved.deviceVoiceURI : deviceVoiceURI;
    this.muted = Boolean(muted);

    this.onSpeak = onSpeak;
    this.onStateUpdate = onStateUpdate;

    this.queue = [];
    this.speaking = false;
    this.activePriority = 0;
    this.lastSpokenText = '';
    this.lastSpokenAt = -Infinity;
    this.recentKeys = new Map();
    this.history = [];
    this.deviceVoices = [];
    this.usingFallback = false;
    this.activeVoiceLabel = this._resolveInitialLabel();

    this._nativeTtsPromise = null;
    this._audioCache = new Map();
    this._activeAudio = null;
    this._activeAbort = null;
    this._haltedByControl = false;

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      this._refreshBrowserVoices();
      window.speechSynthesis.addEventListener?.('voiceschanged', () => {
        this._refreshBrowserVoices();
      });
    }
  }

  _resolveInitialLabel() {
    if (this.provider === 'device') return 'Offline Device Voice';
    const found = CURATED_NEURAL_VOICES.find((v) => v.id === this.neuralVoiceId);
    return found ? found.label.split('—')[0].trim() : 'Neerja Neural (en-IN)';
  }

  _emitState() {
    if (typeof this.onStateUpdate === 'function') {
      try {
        this.onStateUpdate(this.getStatus());
      } catch {
        // ignore listener errors
      }
    }
  }

  async refreshDeviceVoices() {
    try {
      if (!this._nativeTtsPromise) this._nativeTtsPromise = loadNativeTts();
      const nativeTts = await this._nativeTtsPromise;
      if (nativeTts?.getSupportedVoices) {
        const res = await nativeTts.getSupportedVoices();
        const raw = res?.voices || [];
        this.deviceVoices = rankDeviceVoices(raw, this.lang);
        this._emitState();
        return this.deviceVoices;
      }
    } catch {
      // ignore native enumeration errors
    }
    return this._refreshBrowserVoices();
  }

  _refreshBrowserVoices() {
    try {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
      const raw = window.speechSynthesis.getVoices?.() || [];
      this.deviceVoices = rankDeviceVoices(raw, this.lang);
      this._emitState();
      return this.deviceVoices;
    } catch {
      return [];
    }
  }

  getStatus() {
    const selectedNeural = CURATED_NEURAL_VOICES.find((v) => v.id === this.neuralVoiceId);
    const bestDevice =
      this.deviceVoices.find((v) => v.uri === this.deviceVoiceURI) || this.deviceVoices[0] || null;
    return {
      provider: this.provider,
      lang: this.lang,
      neuralVoiceId: this.neuralVoiceId,
      deviceVoiceURI: this.deviceVoiceURI,
      rate: this.rate,
      pitch: this.pitch,
      muted: this.muted,
      usingFallback: this.usingFallback,
      activeVoiceLabel:
        this.provider === 'device' || this.usingFallback
          ? bestDevice
            ? `${bestDevice.name} (${bestDevice.lang})`
            : `Offline ${this.lang}`
          : selectedNeural?.label || this.neuralVoiceId,
      deviceVoices: this.deviceVoices,
      neuralVoices: CURATED_NEURAL_VOICES,
    };
  }

  setConfig({ rate, pitch, lang, muted, provider, neuralVoiceId, deviceVoiceURI } = {}) {
    if (typeof rate === 'number' && Number.isFinite(rate)) {
      this.rate = Math.max(0.75, Math.min(1.25, rate));
    }
    if (typeof pitch === 'number' && Number.isFinite(pitch)) {
      this.pitch = Math.max(0.85, Math.min(1.15, pitch));
    }
    if (typeof lang === 'string' && lang.trim()) {
      this.lang = lang.trim();
      this._refreshBrowserVoices();
    }
    if (provider === 'auto' || provider === 'neural' || provider === 'device') {
      this.provider = provider;
      if (provider !== 'device') this.usingFallback = false;
    }
    if (typeof neuralVoiceId === 'string' && neuralVoiceId.trim()) {
      this.neuralVoiceId = neuralVoiceId.trim();
    }
    if (typeof deviceVoiceURI === 'string') {
      this.deviceVoiceURI = deviceVoiceURI;
    }
    if (typeof muted === 'boolean') {
      this.setMuted(muted);
    }

    if (this.persistPrefs) {
      saveVoicePrefs({
        provider: this.provider,
        lang: this.lang,
        neuralVoiceId: this.neuralVoiceId,
        deviceVoiceURI: this.deviceVoiceURI,
        rate: this.rate,
        pitch: this.pitch,
        muted: this.muted,
      });
    }
    this._emitState();
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.muted) {
      this.queue = this.queue.filter(
        (item) => item.essentialEmergency || item.priority >= VOICE_PRIORITY.CRITICAL,
      );
      if (this.speaking && this.activePriority < VOICE_PRIORITY.CRITICAL) {
        this._haltActiveSpeech();
      }
    }
    this._emitState();
  }

  isMuted() {
    return this.muted;
  }

  announce(
    text,
    {
      key = null,
      priority = VOICE_PRIORITY.NORMAL,
      essentialEmergency = false,
      ttlMs = 8000,
      cooldownMs = 4500,
      now = Date.now(),
    } = {},
  ) {
    const cleanText = normalizeSpeechText(text);
    if (!cleanText) return false;

    const isEssential = Boolean(essentialEmergency) || priority >= VOICE_PRIORITY.CRITICAL;
    if (this.muted && !isEssential) {
      return false;
    }

    const dedupKey = key || cleanText;
    const prevKeyAt = this.recentKeys.get(dedupKey);
    if (prevKeyAt != null && now - prevKeyAt < cooldownMs && !isEssential) {
      return false;
    }
    this.recentKeys.set(dedupKey, now);

    this.queue = this.queue.filter((item) => now - item.enqueuedAt <= item.ttlMs);

    const item = {
      text: cleanText,
      key: dedupKey,
      priority,
      essentialEmergency: isEssential,
      ttlMs,
      enqueuedAt: now,
    };

    if (this.speaking && priority > this.activePriority) {
      this._haltActiveSpeech();
      this.queue = this.queue.filter((q) => q.priority >= priority);
      this.queue.unshift(item);
    } else if (priority >= VOICE_PRIORITY.HIGH) {
      const insertAt = this.queue.findIndex((q) => q.priority < priority);
      if (insertAt === -1) this.queue.push(item);
      else this.queue.splice(insertAt, 0, item);
    } else {
      this.queue.push(item);
    }

    if (!this.speaking) {
      this._drainQueue(now);
    }
    return true;
  }

  previewVoice(
    sampleText = 'Turn left in 150 metres onto M.G. Road. You are approaching a recommended cooling stop just ahead.',
    now = Date.now(),
  ) {
    this.unlockAudio();
    const wasMuted = this.muted;
    this.stop({ includeEmergency: false });
    this.muted = false;
    const ok = this.announce(sampleText, {
      key: `preview:${now}`,
      priority: VOICE_PRIORITY.HIGH,
      cooldownMs: 0,
      now,
    });
    this.muted = wasMuted;
    return ok;
  }

  async prefetch(texts = []) {
    if (this.speakFn || this.provider === 'device') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const unique = [...new Set((texts || []).map(normalizeSpeechText).filter(Boolean))].slice(0, 10);
    for (const phrase of unique) {
      const cacheKey = `${this.neuralVoiceId}|${this.rate.toFixed(2)}|${phrase}`;
      if (this._audioCache.has(cacheKey)) continue;
      try {
        const blob = await this._fetchAudioBlob(phrase);
        if (blob) this._storeAudioCache(cacheKey, blob);
      } catch {
        break; // Stop prefetching cleanly when offline or server busy
      }
    }
  }

  _storeAudioCache(cacheKey, blob) {
    this._audioCache.set(cacheKey, blob);
    if (this._audioCache.size > 40) {
      const firstKey = this._audioCache.keys().next().value;
      const oldBlob = this._audioCache.get(firstKey);
      if (oldBlob?.url && typeof URL !== 'undefined') {
        URL.revokeObjectURL(oldBlob.url);
      }
      this._audioCache.delete(firstKey);
    }
  }

  repeatLast(now = Date.now()) {
    if (!this.lastSpokenText) return false;
    return this.announce(this.lastSpokenText, {
      key: `repeat:${now}`,
      priority: VOICE_PRIORITY.HIGH,
      cooldownMs: 0,
      now,
    });
  }

  stop({ includeEmergency = false } = {}) {
    this.queue = includeEmergency
      ? []
      : this.queue.filter((item) => item.essentialEmergency || item.priority >= VOICE_PRIORITY.CRITICAL);
    this._haltActiveSpeech();
  }

  resetHistory() {
    this.queue = [];
    this.recentKeys.clear();
    this.history = [];
    this.lastSpokenText = '';
    this.lastSpokenAt = -Infinity;
    this._haltActiveSpeech();
  }

  unlockAudio() {
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.resume?.();
        this._refreshBrowserVoices();
      }
    } catch {
      // ignore
    }
  }

  _haltActiveSpeech() {
    this._haltedByControl = true;
    this.speaking = false;
    this.activePriority = 0;
    try {
      if (this._activeAbort) {
        this._activeAbort.abort();
        this._activeAbort = null;
      }
      if (this._activeAudio) {
        this._activeAudio.pause();
        this._activeAudio.currentTime = 0;
        this._activeAudio = null;
      }
      if (this.stopFn) {
        this.stopFn();
      } else if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      if (this._nativeTtsPromise) {
        this._nativeTtsPromise.then((tts) => tts?.stop?.().catch(() => { })).catch(() => { });
      }
    } catch {
      // ignore stop errors
    }
  }

  _drainQueue(now = Date.now()) {
    if (this.speaking || this.queue.length === 0) return;
    const next = this.queue.shift();
    if (!next) return;

    this._haltedByControl = false;
    this.speaking = true;
    this.activePriority = next.priority;
    this.lastSpokenText = next.text;
    this.lastSpokenAt = now;
    this.history.push({
      text: next.text,
      priority: next.priority,
      essentialEmergency: next.essentialEmergency,
      at: now,
    });
    if (this.history.length > 40) this.history.shift();

    if (typeof this.onSpeak === 'function') {
      try {
        this.onSpeak(next);
      } catch {
        // ignore listener errors
      }
    }

    const done = () => {
      this.speaking = false;
      this.activePriority = 0;
      if (this.queue.length > 0) {
        this._drainQueue(Date.now());
      }
    };

    if (this.speakFn) {
      try {
        const res = this.speakFn(next.text, {
          rate: this.rate,
          pitch: this.pitch,
          lang: this.lang,
          provider: this.provider,
          neuralVoiceId: this.neuralVoiceId,
          deviceVoiceURI: this.deviceVoiceURI,
          priority: next.priority,
          essentialEmergency: next.essentialEmergency,
          onDone: done,
        });
        if (res && typeof res.then === 'function') {
          res.then(done).catch(done);
        } else {
          done();
        }
      } catch {
        done();
      }
      return;
    }

    this._speakPlatform(next.text).finally(done);
  }

  async _fetchAudioBlob(text, signal = null) {
    if (typeof this.fetchTtsFn === 'function') {
      return this.fetchTtsFn({ text, voice_id: this.neuralVoiceId, rate: this.rate }, signal);
    }
    return fetchNeuralTtsBlob(
      { text, voice_id: this.neuralVoiceId, rate: this.rate },
      signal,
    );
  }

  async _playNeuralAudio(text) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }
    if (typeof Audio === 'undefined' || typeof URL === 'undefined') {
      return false;
    }

    const cacheKey = `${this.neuralVoiceId}|${this.rate.toFixed(2)}|${text}`;
    let entry = this._audioCache.get(cacheKey);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._activeAbort = controller;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 2400) : null;

    try {
      if (!entry) {
        const blob = await this._fetchAudioBlob(text, controller?.signal);
        if (timeoutId) clearTimeout(timeoutId);
        if (!blob || this._haltedByControl) return false;
        const url = URL.createObjectURL(blob);
        entry = { blob, url };
        this._storeAudioCache(cacheKey, entry);
      } else if (timeoutId) {
        clearTimeout(timeoutId);
      }

      if (this._haltedByControl) return true;

      this.usingFallback = false;
      this._emitState();

      await new Promise((resolve, reject) => {
        const audio = new Audio(entry.url);
        this._activeAudio = audio;
        let settled = false;
        const cleanup = (ok) => {
          if (settled) return;
          settled = true;
          if (this._activeAudio === audio) this._activeAudio = null;
          ok ? resolve(true) : reject(new Error('Audio playback failed'));
        };
        audio.onended = () => cleanup(true);
        audio.onerror = () => cleanup(false);
        const playRes = audio.play();
        if (playRes && typeof playRes.catch === 'function') {
          playRes.catch(() => cleanup(false));
        }
      });
      return true;
    } catch {
      if (timeoutId) clearTimeout(timeoutId);
      return false;
    } finally {
      if (this._activeAbort === controller) this._activeAbort = null;
    }
  }

  async _speakDeviceOnly(text) {
    try {
      if (!this._nativeTtsPromise) {
        this._nativeTtsPromise = loadNativeTts();
      }
      const nativeTts = await this._nativeTtsPromise;
      if (nativeTts) {
        if (!this.deviceVoices.length) {
          await this.refreshDeviceVoices();
        }
        const chosen =
          this.deviceVoices.find((v) => v.uri === this.deviceVoiceURI) || this.deviceVoices[0] || null;
        await nativeTts.speak({
          text,
          lang: chosen?.lang || this.lang,
          rate: this.rate,
          pitch: this.pitch,
          volume: 1.0,
          voice: chosen ? chosen.index : undefined,
          category: 'playback',
        });
        return;
      }

      if (typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
        if (!this.deviceVoices.length) {
          this._refreshBrowserVoices();
        }
        const chosen =
          this.deviceVoices.find((v) => v.uri === this.deviceVoiceURI) || this.deviceVoices[0] || null;

        await new Promise((resolve) => {
          let settled = false;
          const finish = () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          };
          const utter = new SpeechSynthesisUtterance(text);
          if (chosen?.voice) {
            utter.voice = chosen.voice;
            utter.lang = chosen.lang || this.lang;
          } else {
            utter.lang = this.lang;
          }
          utter.rate = this.rate;
          utter.pitch = this.pitch;
          utter.volume = 1.0;
          utter.onend = finish;
          utter.onerror = finish;
          setTimeout(finish, Math.max(4500, Math.min(13000, text.length * 85)));
          window.speechSynthesis.resume?.();
          window.speechSynthesis.speak(utter);
        });
      }
    } catch {
      // Never halt navigation due to TTS error
    }
  }

  async _speakPlatform(text) {
    try {
      if (this.provider === 'auto' || this.provider === 'neural') {
        const playedNeural = await this._playNeuralAudio(text);
        if (playedNeural || this._haltedByControl) {
          return;
        }
        // Single-pass seamless fallback to offline device voice (no duplicate re-announce)
        if (!this.usingFallback) {
          this.usingFallback = true;
          this._emitState();
        }
      }

      if (!this._haltedByControl) {
        await this._speakDeviceOnly(text);
      }
    } catch {
      // ignore TTS failures cleanly
    }
  }
}

export function parseVoiceCommand(transcript) {
  const clean = String(transcript || '').toLowerCase().trim();
  if (!clean) return null;

  if (/\b(repeat|say again|what did you say)\b/.test(clean)) return 'repeat';
  if (/\b(where am i|status|distance|how far|eta|remaining)\b/.test(clean)) return 'status';
  if (/\b(pause|wait|hold)\b/.test(clean)) return 'pause';
  if (/\b(resume|continue navigation|unpause)\b/.test(clean)) return 'resume';
  if (/\b(unmute|sound on|voice on)\b/.test(clean)) return 'unmute';
  if (/\b(mute|quiet|silence|sound off)\b/.test(clean)) return 'mute';
  if (/\b(recenter|center map)\b/.test(clean)) return 'recenter';
  if (/\b(stop navigation|end navigation|cancel route|exit)\b/.test(clean)) return 'stop';
  return null;
}

export function parseSosVoiceResponse(transcript) {
  const clean = String(transcript || '').toLowerCase().trim();
  if (!clean) return null;
  if (/\b(i am okay|i'm okay|im okay|okay|ok|i am safe|i'm safe|cancel|fine)\b/.test(clean)) {
    return 'confirm_safe';
  }
  if (/\b(send sos|sos|help|emergency|call for help)\b/.test(clean)) {
    return 'send_sos';
  }
  return null;
}

export function listenForEmergencyResponse({ lang = 'en-IN', onResponse, onUnsupported } = {}) {
  if (typeof window === 'undefined') {
    onUnsupported?.('Speech recognition unavailable');
    return { supported: false, stop: () => {} };
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    onUnsupported?.('Voice response not supported in this browser — use buttons');
    return { supported: false, stop: () => {} };
  }
  try {
    const rec = new Recognition();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (event) => {
      const idx = event?.results?.length ? event.results.length - 1 : 0;
      const transcript = event?.results?.[idx]?.[0]?.transcript || '';
      const action = parseSosVoiceResponse(transcript);
      if (action) onResponse?.(action, transcript);
    };
    rec.onerror = () => {};
    rec.start();
    return {
      supported: true,
      stop: () => {
        try {
          rec.stop();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    onUnsupported?.('Speech recognition unavailable — use buttons');
    return { supported: false, stop: () => {} };
  }
}

export function listenForVoiceCommand({ lang = 'en-IN', onCommand, onError, onEnd } = {}) {
  if (typeof window === 'undefined') {
    onError?.('Voice recognition is unavailable outside browser.');
    return { supported: false, stop: () => { } };
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    onError?.('Voice commands are not supported in this browser.');
    return { supported: false, stop: () => { } };
  }

  try {
    const rec = new Recognition();
    rec.lang = lang;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event?.results?.[0]?.[0]?.transcript || '';
      const cmd = parseVoiceCommand(transcript);
      onCommand?.(cmd, transcript);
    };
    rec.onerror = (err) => {
      onError?.(err?.error || 'Voice command error');
    };
    rec.onend = () => {
      onEnd?.();
    };
    rec.start();
    return {
      supported: true,
      stop: () => {
        try {
          rec.stop();
        } catch {
          // ignore
        }
      },
    };
  } catch (err) {
    onError?.(err?.message || 'Unable to start voice recognition.');
    return { supported: false, stop: () => { } };
  }
}
