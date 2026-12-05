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

export function fetchWardAlerts(cityId = 'bengaluru') {
  return request(`/api/ward-alerts?city_id=${encodeURIComponent(cityId)}`);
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

export function dispatchPhcWebhook(payload) {
  return request('/api/ward-alerts/dispatch', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updatePhcWebhookConfig(payload) {
  return request('/api/ward-alerts/config', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function sendInboundSms(payload) {
  return request('/api/sms/inbound', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
