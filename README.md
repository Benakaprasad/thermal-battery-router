# Thermal-Battery & Pitstop Router (`ThermalRoute`)

**Clinical Medication & Smartwatch-Aware "Human Thermal-Battery" Navigation, Cooling Pitstop Routing, Per-Lane Radiant Heat (`Est. T_mrt`) Visualization & Automated Closest Family Member Escalation.**

Existing heat-aware walking/running apps optimize generic shade for an average smartphone user. When direct paths expose a vulnerable **elderly pedestrian on heat-intolerant medications** or push an **athlete/runner wearing a fitness watch** toward exertional heatstroke, standard routers still send them down unmitigated streets.

**ThermalRoute** models each person's physiological thermal ceiling:
1. **Two Focused Candidate Profiles (`backend/data/medications.json`):**
   - **Elderly Person (Medication-Sensitive):** Toggleable heat-intolerant medications (`Beta-Blockers`, `Diuretics`, `Anticholinergics / SSRIs`, `Insulin Carrier`) + dehydration/symptom risk, with strict blunted cardiac HR thresholds (`>= 120 bpm` on beta-blockers, `>= 130 bpm` otherwise).
   - **Athlete / Marathon / Morning Runner (Smartwatch-Connected):** Models higher exertional metabolic heat (`1.38x` at ~`8.5 km/h` pace), favors water/hydration & shaded park stops, tolerates normal aerobic running HR (`< 158 bpm`) without false aborts, and triggers urgent triage on heat-strain (`>= 158 bpm` + high stress rate) or severe exertional HR (`>= 175 bpm`).
2. **Per-Edge Core Body Temp (`T_core`) & Radiant Heat (`Est. T_mrt`) Simulation:** Uses `Astral` solar azimuth/elevation + `Open-Meteo` ambient weather (`backend/engine/weather.py`, `backend/engine/thermal_model.py`).
3. **Configurable Cooling Pitstops (`3m / 5m / 8m`) + Live Seat/Status Reporting:** Inserts AC pharmacies, clinics, metro stations, drinking water kiosks, and shaded parks (with OSM seating/bench tags + crowdsourced `Closed / Dry` and `No Seats` rerouting), or triggers **Emergency Nearest-Shelter Override** when strain peaks.
4. **Closest Family Member Auto-Alerts (`backend/engine/family_alerts.py`):** Automatically generates pickup/check-in alerts containing live patient/runner GPS (`maps.google.com`), active medications, live Smartwatch HR, nearest shelter coordinates, one-tap `Call Family` / `Share GPS Alert`, and SSRF-guarded push webhook dispatch (`ntfy.sh`, Discord, Slack).

---

## System Architecture

```mermaid
flowchart TB
    subgraph Clients["Client Surfaces"]
        WEB["React 19 + MapLibre Web / PWA"]
        APK["Android APK (Capacitor 9: GPS + BLE Watch HR + Haptics + Speech)"]
    end

    subgraph API["FastAPI Backend (backend/main.py)"]
        GW["GZip + Timing Middleware + Static SPA"]
        CACHE["RouteLRUCache (512 entries, 15m TTL)"]
        WX["Open-Meteo Weather + Astral Solar Geometry + Est. T_mrt"]
        CLIN["Profile Resolver (Elderly+Meds & Watch-Connected Athlete)"]
        ROUTER["3-Tier State-Space Pitstop Router + Seat & Closure Filtering"]
        LIVE["Locate-Me GPS & On-Demand Live OSMnx Area Fetcher"]
        FAM["Closest Family Alert Builder & Push Dispatcher"]
    end

    subgraph Storage["Spatial Graph, Cache & Resilient Store"]
        OSM["Pre-Cached OSMnx GraphMLs (Bengaluru / Ahmedabad) + On-Demand Live Graphs"]
        SQLITE["SQLite telemetry.db (WAL + In-Memory Fallback: Family Alerts, Config, Corridors, Pitstops)"]
        EXT["Open-Meteo / Overpass / Nominatim / Family Push Webhooks (SSRF-Guarded)"]
    end

    WEB <-->|HTTPS / JSON| GW
    APK <-->|HTTPS / JSON| GW
    GW --> CACHE
    CACHE -->|Miss| WX
    CACHE -->|Miss| CLIN
    GW --> LIVE
    LIVE --> EXT
    WX --> EXT
    WX --> ROUTER
    CLIN --> ROUTER
    OSM --> ROUTER
    SQLITE <--> ROUTER
    ROUTER --> FAM
    FAM -->|Alert + GPS + Shelter| SQLITE
    FAM -->|Auto Push HTTP POST| EXT
```

---

## Key Features Implemented

- **Any-Location Live Routing & Destination Auto-Prediction (`backend/engine/live_area.py`):**
  - Drag Start (`A`) / Destination (`B`) pins, tap anywhere on the map, search places via Nominatim (`GET /api/geocode`), or tap **My GPS** (`POST /api/locate-and-predict`) to download walkable OSM streets and cooling pitstops on demand anywhere (outside Bengaluru `5,884`-node & Ahmedabad `2,292`-node pre-cached maps).
- **Red-Shaded `Est. T_mrt` Street Lanes & Accurate Walker Markers (`frontend/src/components/ThermalMap.jsx`):**
  - Renders `thermal_segments_geojson` along both **Safe Route** (emerald outer casing + red radiant core) and **Fastest Direct** (dashed red heat shades from `36°C` light blush `#fecaca` up to `56°C+` deep crimson `#7f1d1d`), with clickable street popups (`Est. T_mrt`, `% Shade`).
  - Dual animated walkers sit accurately at exact route street coordinates, show live pitstop countdowns (`❄ Cool M:SS`), `1x / 2x / 5x / 10x` speeds, voice cues, and haptic alerts.
- **Smartwatch Bluetooth LE Heart Rate (`frontend/src/utils/deviceFeatures.js`):**
  - Supports `@capacitor-community/bluetooth-le` on Android APK and Web Bluetooth (`0x180D` / `0x2A37`), with stale GATT disconnect recovery, retry for Android GATT `133`, `discoverServices`, and an **`All Watches`** scan fallback.
  - Crossing severe/stress HR thresholds mid-walk or mid-run (`>= 120 bpm` beta-blocker elderly, `>= 130 bpm` elderly, or `>= 175 bpm` athlete) automatically pauses simulation, re-anchors `origin` to current GPS, reroutes to nearest AC/medical shelter, and triggers the **Closest Family Member Alert**.
- **Closest Family Member Escalation (`frontend/src/components/FamilyAlertDrawer.jsx`):**
  - Displays emergency alert status, exact walker/runner coordinates + Google Maps link, pickup shelter name/seating, one-tap **`Call Family`** / **`Share GPS Alert to Family`**, recent triggers, and auto-push webhook settings (`/api/family-alerts/config`).
- **SQLite WAL + In-Memory Fallback (`backend/engine/family_store.py`):**
  - Configures `PRAGMA journal_mode=WAL`, `busy_timeout=15000`, and falls back to process-local memory on `sqlite3.Error` so filesystem hiccups never cause HTTP `500` during routing.

---

## Key API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Loaded cities, graph counts, pitstop counts, `RouteLRUCache` stats |
| `GET` | `/api/metadata` | Candidate profiles (`elderly_cardiac`, `athlete_runner`), medications, presets, corridors, weather |
| `GET` | `/api/pitstops` | Cooling pitstops GeoJSON with live availability (`unavailable` / `no_seats`) & OSM seating tags |
| `POST` | `/api/pitstops/{pitstop_id}/report` | Report stop as `unavailable` (Closed/Dry), `no_seats`, or `available` and clear cache |
| `GET/POST/DELETE` | `/api/corridors` | Persistent custom walking/running corridors in SQLite |
| `GET` | `/api/geocode` | OpenStreetMap Nominatim place search |
| `POST` | `/api/locate-and-predict` | Snap live GPS anywhere, fetch OSM streets/pitstops & predict safe cooling destination |
| `POST` | `/api/route` | Compute `fastest_direct`, `coolest_direct`, `safe_route`, `thermal_segments_geojson`, `turn_steps` & `family_alert` |
| `GET` | `/api/family-alerts` | Recent automated Closest Family alerts & webhook auto-dispatch config |
| `GET/POST` | `/api/family-alerts/config` | Configure closest family member name/phone & SSRF-validated public push webhook URL |
| `POST` | `/api/family-alerts/dispatch` | Dispatch instant alert payload to the configured public family push webhook |

---

## Honest Engineering Boundaries

- **Proxy Physiology & Radiant Model:** `T_core` and edge `est_tmrt_c` (`T_air + (1 - eff_shade) * sun_intensity * (shortwave / 900.0) * 18.0`) are open-data physiological/radiant proxies grounded in CDC/NDMA heat guidance, not LiDAR `SOLWEIG` ray tracing or a certified medical diagnostic device.
- **OSM Inferred Seating & BLE Watch Standards:** Pitstop seating is inferred from OSM tags (`bench`, `seating`) + category rules and updated by crowdsourced `no_seats` reports; BLE watch streaming requires devices advertising standard GATT Heart Rate Service `0x180D` (`0x2A37`).
- *(2G/USSD SMS and institutional PHC integrations are deferred to future carrier/municipal deployment phases.)*

---

## Quickstart

### 1. Run Locally in One Command
```bash
# Mac / Linux
./start.sh

# Windows
start.bat
```
Boots FastAPI at `http://127.0.0.1:8000` and Vite HMR at `http://127.0.0.1:5173`.

### 2. Run Backend QA Test Suites
```bash
backend/.venv/bin/python -c "import sys; sys.path.insert(0, 'backend/tests'); import test_api; fns = [f for f in sorted(dir(test_api)) if f.startswith('test_')]; [print('Running', f) or getattr(test_api, f)() for f in fns]; print(f'ALL {len(fns)} QA TEST SUITES PASSED!')"
```

### 3. Rebuild Frontend & Android Debug APK
```bash
cd frontend
npm run build
npx cap sync android
cd android && ./gradlew assembleDebug --no-daemon   # Requires Java 17
cp app/build/outputs/apk/debug/app-debug.apk ../../ThermalRoute-debug.apk
```
