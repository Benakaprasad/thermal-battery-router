import { BleClient, numberToUUID } from '@capacitor-community/bluetooth-le';
import { Geolocation } from '@capacitor/geolocation';
import { Haptics, ImpactStyle } from '@capacitor/haptics';

const HEART_RATE_SERVICE = numberToUUID(0x180d);
const HEART_RATE_CHAR = numberToUUID(0x2a37);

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

function parseHeartRateValue(dataView) {
  const flags = dataView.getUint8(0);
  const isUint16 = (flags & 0x01) !== 0;
  return isUint16 ? dataView.getUint16(1, true) : dataView.getUint8(1);
}

/**
 * Connect to a standard BLE Heart Rate monitor (0x180D / 0x2A37) on both
 * native Android APK (via Capacitor BleClient) and Web Chrome (Web Bluetooth).
 */
export async function connectBleHeartRate({ onBpm, onStatus, onDisconnect }) {
  onStatus?.('Initializing Bluetooth…');
  let activeDeviceId = null;
  let manuallyDisconnected = false;

  try {
    await BleClient.initialize({ androidNeverForLocation: true });
    const enabled = await BleClient.isEnabled().catch(() => true);
    if (!enabled) {
      await BleClient.requestEnable();
    }

    onStatus?.('Scanning for Heart-Rate BLE devices…');
    const device = await BleClient.requestDevice({
      services: [HEART_RATE_SERVICE],
      optionalServices: [HEART_RATE_SERVICE],
    });
    activeDeviceId = device.deviceId;

    onStatus?.(`Connecting to ${device.name || 'BLE HR Strap'}…`);
    await BleClient.connect(device.deviceId, () => {
      if (!manuallyDisconnected) {
        onStatus?.('BLE device disconnected mid-walk — using manual HR.');
        onDisconnect?.();
      }
    });

    await BleClient.startNotifications(
      device.deviceId,
      HEART_RATE_SERVICE,
      HEART_RATE_CHAR,
      (value) => {
        try {
          const bpm = parseHeartRateValue(value);
          if (bpm >= 35 && bpm <= 230) {
            onBpm(bpm);
          }
        } catch {
          // ignore malformed GATT packet
        }
      }
    );

    onStatus?.(`Connected: ${device.name || 'BLE HR Sensor'}`);

    return async () => {
      manuallyDisconnected = true;
      if (!activeDeviceId) return;
      try {
        await BleClient.stopNotifications(activeDeviceId, HEART_RATE_SERVICE, HEART_RATE_CHAR).catch(() => {});
        await BleClient.disconnect(activeDeviceId).catch(() => {});
      } catch {
        // ignore cleanup failure
      }
      onStatus?.('BLE disconnected.');
      onDisconnect?.();
    };
  } catch (err) {
    const msg = String(err?.message || err || 'Bluetooth connection failed');
    if (msg.toLowerCase().includes('not supported') || msg.toLowerCase().includes('unavailable')) {
      throw new Error('Bluetooth LE unavailable in this browser. Use Android APK or Chrome with Bluetooth.');
    }
    throw new Error(msg);
  }
}
