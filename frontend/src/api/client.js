const STORAGE_API_KEY = 'thermal_battery_api_base_v1';
const DEFAULT_CLOUD_API = 'https://thermal-battery-router.onrender.com';

export function getApiBase() {
  try {
    const saved = localStorage.getItem(STORAGE_API_KEY);
    if (saved) return saved.replace(/\/+$/, '');
  } catch {
    // ignore storage error
  }
  if (import.meta.env.VITE_API_BASE) {
    return import.meta.env.VITE_API_BASE.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) {
    return DEFAULT_CLOUD_API;
  }
  return '';
}

export function setApiBase(url) {
  try {
    const cleaned = (url || '').trim().replace(/\/+$/, '');
    if (cleaned) localStorage.setItem(STORAGE_API_KEY, cleaned);
    else localStorage.removeItem(STORAGE_API_KEY);
  } catch {
    // ignore
  }
}

async function request(path, options = {}) {
  const base = getApiBase();
  const res = await fetch(`${base}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch {
      // ignore non-json error body
    }
    throw new Error(detail);
  }
  return res.json();
}

export function fetchMetadata(cityId = 'bengaluru', hourOfDay = 14.5, heatwaveMode = true) {
  return request(
    `/api/metadata?city_id=${encodeURIComponent(cityId)}&hour_of_day=${hourOfDay}&heatwave_mode=${heatwaveMode}`
  );
}

export function fetchPitstops(cityId = 'bengaluru') {
  return request(`/api/pitstops?city_id=${encodeURIComponent(cityId)}`);
}

export function fetchFamilyAlerts(cityId = 'bengaluru') {
  return request(`/api/family-alerts?city_id=${encodeURIComponent(cityId)}`);
}

export function calculateThermalRoute(payload, signal) {
  return request('/api/route', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}

export function locateAndPredict(payload) {
  return request('/api/locate-and-predict', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function geocodePlace(query, lat, lon) {
  const params = new URLSearchParams({ q: query });
  if (lat != null && lon != null) {
    params.set('lat', String(lat));
    params.set('lon', String(lon));
  }
  return request(`/api/geocode?${params.toString()}`);
}

export function saveBackendCorridor(payload) {
  return request('/api/corridors', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function deleteBackendCorridor(id) {
  return request(`/api/corridors/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function reportPitstopStatus(pitstopId, payload) {
  return request(`/api/pitstops/${encodeURIComponent(pitstopId)}/report`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function dispatchFamilyWebhook(payload) {
  return request('/api/family-alerts/dispatch', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateFamilyAlertConfig(payload) {
  return request('/api/family-alerts/config', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchNeuralVoices() {
  return request('/api/tts/voices');
}

export async function fetchNeuralTtsBlob({ text, voice_id, rate }, signal) {
  const base = getApiBase();
  const res = await fetch(`${base}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice_id, rate }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`TTS HTTP ${res.status}`);
  }
  return res.blob();
}

export function fetchEmergencyFacilities({ cityId = 'bengaluru', lat, lon, limit = 5 } = {}) {
  const params = new URLSearchParams({ city_id: cityId, limit: String(limit) });
  if (lat != null && lon != null) {
    params.set('lat', String(lat));
    params.set('lon', String(lon));
  }
  return request(`/api/emergency-facilities?${params.toString()}`);
}

export function triggerEmergencySos(payload) {
  return request('/api/sos/trigger', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
