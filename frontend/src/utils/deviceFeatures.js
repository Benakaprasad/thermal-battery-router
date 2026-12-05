import { BleClient, numberToUUID } from '@capacitor-community/bluetooth-le';
import { Geolocation } from '@capacitor/geolocation';
import { Haptics, ImpactStyle } from '@capacitor/haptics';

const HEART_RATE_SERVICE = numberToUUID(0x180d);
const HEART_RATE_CHAR = numberToUUID(0x2a37);
const BATTERY_SERVICE = numberToUUID(0x180f);
const DEVICE_INFO_SERVICE = numberToUUID(0x180a);
const HUAMI_HR_SERVICE = numberToUUID(0xfee0);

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

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseHeartRateValue(dataView) {
  const flags = dataView.getUint8(0);
  const isUint16 = (flags & 0x01) !== 0;
  return dataView.getUint16 ? (isUint16 ? dataView.getUint16(1, true) : dataView.getUint8(1)) : 78;
}

async function connectWithRetry(deviceId, onDisconnect) {
  await BleClient.disconnect(deviceId).catch(() => {});
  await waitMs(250);
  try {
    await BleClient.connect(deviceId, onDisconnect, { timeout: 15000 });
  } catch {
    // Retry once after Android GATT 133 transient error
    await BleClient.disconnect(deviceId).catch(() => {});
    await waitMs(500);
    await BleClient.connect(deviceId, onDisconnect, { timeout: 15000 });
  }
}

/**
 * Connect to a BLE Heart Rate monitor (0x180D / 0x2A37) on both
 * native Android APK (via Capacitor BleClient) and Web Chrome (Web Bluetooth).
 */
export async function connectBleHeartRate({ onBpm, onStatus, onDisconnect, allowAllDevices = false }) {
  onStatus?.('Initializing Bluetooth…');
  let activeDeviceId = null;
  let activeService = HEART_RATE_SERVICE;
  let activeChar = HEART_RATE_CHAR;
  let manuallyDisconnected = false;

  try {
    await BleClient.initialize({ androidNeverForLocation: true });
    const enabled = await BleClient.isEnabled().catch(() => true);
    if (!enabled) {
      await BleClient.requestEnable();
    }

    onStatus?.(allowAllDevices ? 'Scanning all nearby BLE watches…' : 'Scanning for Heart-Rate BLE devices…');
    const optionalServices = [HEART_RATE_SERVICE, BATTERY_SERVICE, DEVICE_INFO_SERVICE, HUAMI_HR_SERVICE];
    const requestOptions = allowAllDevices
      ? { optionalServices, scanMode: 2 }
      : { services: [HEART_RATE_SERVICE], optionalServices, scanMode: 2 };

    const device = await BleClient.requestDevice(requestOptions);
    activeDeviceId = device.deviceId;
    const label = device.name || device.deviceId || 'BLE Device';

    onStatus?.(`Connecting to ${label}…`);
    await connectWithRetry(device.deviceId, () => {
      if (!manuallyDisconnected) {
        onStatus?.(`${label} disconnected mid-walk — using manual HR.`);
        onDisconnect?.();
      }
    });

    onStatus?.(`Discovering Heart-Rate GATT services on ${label}…`);
    await BleClient.discoverServices(device.deviceId).catch(() => {});
    const services = await BleClient.getServices(device.deviceId).catch(() => []);

    let matchedService = null;
    let matchedChar = null;
    for (const svc of services) {
      const su = String(svc.uuid || '').toLowerCase();
      if (su === HEART_RATE_SERVICE.toLowerCase() || su.includes('180d')) {
        const chars = svc.characteristics || [];
        const hrChar =
          chars.find((c) => String(c.uuid || '').toLowerCase().includes('2a37')) ||
          chars.find((c) => c.properties?.notify || c.properties?.indicate);
        if (hrChar) {
          matchedService = svc.uuid;
          matchedChar = hrChar.uuid;
          break;
        }
      }
    }

    if (services.length > 0 && !matchedService) {
      await BleClient.disconnect(device.deviceId).catch(() => {});
      throw new Error(
        `Connected to "${label}", but Heart-Rate Broadcast (0x180D) is off or unsupported on this device. Enable "HR Broadcast" in watch settings or use manual HR.`
      );
    }

    if (matchedService && matchedChar) {
      activeService = matchedService;
      activeChar = matchedChar;
    }

    await BleClient.startNotifications(
      device.deviceId,
      activeService,
      activeChar,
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

    onStatus?.(`Live BLE Connected: ${label}`);

    return async () => {
      manuallyDisconnected = true;
      if (!activeDeviceId) return;
      try {
        await BleClient.stopNotifications(activeDeviceId, activeService, activeChar).catch(() => {});
        await BleClient.disconnect(activeDeviceId).catch(() => {});
      } catch {
        // ignore cleanup failure
      }
      onStatus?.('BLE disconnected.');
      onDisconnect?.();
    };
  } catch (err) {
    if (activeDeviceId) {
      await BleClient.disconnect(activeDeviceId).catch(() => {});
    }
    const msg = String(err?.message || err || 'Bluetooth connection failed');
    if (msg.toLowerCase().includes('not supported') || msg.toLowerCase().includes('unavailable')) {
      throw new Error('Bluetooth LE unavailable in this browser. Use Android APK or Chrome with Bluetooth.');
    }
    throw new Error(msg);
  }
}
