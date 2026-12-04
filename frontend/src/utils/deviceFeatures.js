import { Geolocation } from '@capacitor/geolocation';
import { Haptics, ImpactStyle } from '@capacitor/haptics';

export async function getCurrentGpsPosition() {
  try {
    await Geolocation.requestPermissions().catch(() => {});
    const pos = await Geolocation.getCurrentPosition({
      enableHighAccuracy: true,
      timeout: 8000,
    });
    return {
      lat: Number(pos.coords.latitude.toFixed(6)),
      lon: Number(pos.coords.longitude.toFixed(6)),
      accuracy: Math.round(pos.coords.accuracy || 0),
    };
  } catch {
    if (!navigator.geolocation) {
      throw new Error('GPS geolocation unavailable on this device.');
    }
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (p) =>
          resolve({
            lat: Number(p.coords.latitude.toFixed(6)),
            lon: Number(p.coords.longitude.toFixed(6)),
            accuracy: Math.round(p.coords.accuracy || 0),
          }),
        (err) => reject(new Error(err.message || 'Location permission denied.')),
        { enableHighAccuracy: true, timeout: 8000 }
      );
    });
  }
}

export async function triggerHapticAlert(heavy = false) {
  try {
    await Haptics.impact({ style: heavy ? ImpactStyle.Heavy : ImpactStyle.Medium });
  } catch {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(heavy ? [180, 90, 180] : 120);
    }
  }
}

export function speakAlert(text) {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.05;
    utter.pitch = 1.0;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech errors
  }
}

export async function connectBleHeartRate(onBpm, onStatus) {
  if (typeof navigator === 'undefined' || !navigator.bluetooth) {
    throw new Error('Web Bluetooth is not supported in this browser/WebView.');
  }
  onStatus?.('Scanning for Bluetooth HR monitor…');
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: ['heart_rate'] }],
  });
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService('heart_rate');
  const char = await service.getCharacteristic('heart_rate_measurement');
  await char.startNotifications();
  char.addEventListener('characteristicvaluechanged', (event) => {
    const dv = event.target.value;
    const flags = dv.getUint8(0);
    const isUint16 = (flags & 0x01) !== 0;
    const bpm = isUint16 ? dv.getUint16(1, true) : dv.getUint8(1);
    onBpm(bpm);
  });
  onStatus?.(`Connected: ${device.name || 'BLE HR Sensor'}`);
  return () => {
    try {
      device.gatt?.disconnect();
    } catch {
      // ignore
    }
  };
}
