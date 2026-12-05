# Thermal-Battery & Pitstop Router (`ThermalRoute`)

**Medication & Smartwatch-Aware "Human Thermal-Battery" Navigation, Cooling Pitstop Routing, Per-Lane Radiant Heat (`Est. T_mrt`), Live Turn-by-Turn Neural Audio Directions & 30-Second Closest Family SOS Escalation.**

> **Final Project Scope:** Focused specifically on vulnerable **Elderly Pedestrians on Heat-Intolerant Medications** and **Watch-Connected Athletes / Marathoners / Morning Runners**, combining physiological heat routing with live spoken turn-by-turn navigation and closest-family emergency escalation. *(2G SMS and institutional PHC workflows are out of scope for this release.)*

---

## System Architecture

```mermaid
flowchart TB
    subgraph Clients["Client Surfaces"]
        WEB["React 19 + MapLibre Web / PWA"]
        APK["Android APK (Capacitor 9: GPS + BLE Watch HR + Native TTS + Haptics)"]
    end

    subgraph FrontendEngines["Live Navigation & Safety Engines (frontend/src)"]
        NAV["Turn-by-Turn NavEngine & Geo Matcher<br/>(150m/50m/now Cues, Off-Route 3-Fix Reroute, GPS Recovery)"]
        VOICE["VoiceManager<br/>(Neural TTS + Capacitor TTS + Web Speech + Priority Queue)"]
        SOSE["30-Second Thermal SOS State Machine<br/>(Sustained HR + Risk Confirmation -> Auto Family Escalation)"]
    end

    subgraph API["FastAPI Backend (backend/main.py)"]
        GW["GZip + Timing Middleware + Static SPA"]
        CACHE["RouteLRUCache (512 entries, 15m TTL)"]
        WX["Open-Meteo Weather + Astral Solar Geometry + Est. T_mrt"]
        CLIN["Profile Resolver (Elderly+Meds & Watch-Connected Athlete)"]
        ROUTER["3-Tier State-Space Pitstop Router + Junction Maneuver Builder"]
        LIVE["Locate-Me GPS & On-Demand Live OSMnx Area Fetcher"]
        TTS["Neural TTS Service (edge-tts + Text Normalizer + 256-Item Audio Cache)"]
        FAM["Closest Family Alert Builder, Emergency Facilities & SOS Idempotency"]
    end

    subgraph Storage["Spatial Graph, Cache & Resilient Store"]
        OSM["Pre-Cached OSMnx GraphMLs (Bengaluru / Ahmedabad) + On-Demand Live Graphs"]
        SQLITE["SQLite telemetry.db (WAL + In-Memory Fallback: Family Alerts, SOS Incidents, Config, Corridors, Pitstops)"]
        EXT["Open-Meteo / Overpass / Nominatim / Closest-Family Push Webhooks (SSRF-Guarded)"]
    end

    WEB <--> FrontendEngines
    APK <--> FrontendEngines
    FrontendEngines <-->|HTTPS / JSON / MP3| GW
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
    GW --> TTS
    FAM -->|Idempotent SOS & GPS| SQLITE
    FAM -->|Auto Push HTTP POST| EXT
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for sequence diagrams and physiological routing equations.

---

## What Is Implemented (Locked Feature Set)

### 1. Two Focused Candidate Profiles (`backend/data/medications.json`, `backend/engine/thermal_model.py`)
- **Elderly Person (Medication-Sensitive, `elderly_cardiac`):**
  - Toggleable heat-intolerant medications: `Beta-Blockers`, `Diuretics`, `Anticholinergics / SSRIs`, and `Insulin Carrier`, plus `Already Dehydrated / Fasting`.
  - Strict blunted cardiac heart-rate thresholds (`>= 120 bpm` severe / `>= 108 bpm` stress when taking beta-blockers; `>= 130 bpm` / `>= 115 bpm` otherwise).
  - Prioritizes air-conditioned stops (`ac_pharmacy`, `clinic`, `metro_ac`) alongside seating metadata.
- **Athlete / Marathon / Morning Runner (`athlete_runner`):**
  - Models elevated exertional metabolic heat (`1.38x` at ~`8.5 km/h` pace) and higher sweat/electrolyte demand.
  - Prioritizes hydration and shade (`water_kiosk`, `shaded_park`), keeps healthy aerobic running heart rates (`< 158 bpm`) unflagged, and escalates only on exertional strain (`>= 158 bpm` + high thermal stress rate) or severe exertional HR (`>= 175 bpm`).

### 2. Any-Location Live Routing & Destination Auto-Prediction (`backend/engine/live_area.py`)
- Pre-cached walkable city graphs for **Bengaluru** (`5,884` nodes, `17,186` edges, `347` pitstops) and **Ahmedabad** (`2,292` nodes, `6,252` edges, `95` pitstops).
- **Drag `A`/`B` pins**, **tap anywhere on the map**, search via OpenStreetMap Nominatim (`GET /api/geocode`), or tap **My GPS** (`POST /api/locate-and-predict`) to download local OSM streets & cooling pitstops dynamically outside cached cities (`allow_live_fetch`) and auto-predict a safe nearby destination.
- Enforces `<= 6 km` live fetch bounds, `<= 600 m` street snapping checks, disconnected-island protection, and Open-Meteo offline fallback (`weather_fallback.json`) with zero solar load at night.

### 3. 3-Tier Pitstop Solver, Configurable Stay & Crowdsourced Seating/Status (`backend/engine/pitstop_router.py`, `backend/engine/family_store.py`)
- Computes **Fastest Direct**, **Coolest Direct**, **1-Stop / 2-Stop Pitstop Rescue** (forward-progress filtered so detours never backtrack), and **Emergency Nearest-Shelter Override** (`emergency_shelter_triage`).
- Supports **`3m / 5m / 8m` configurable cooling stay** scaling physiological core-temp drop (`0.65x`–`1.35x`).
- Enriches stops with OSM seating tags (`has_seating`, `seating_label`) and lets users report **`Closed / Dry`** (`unavailable`) or **`No Seats (Reroute)`** (`no_seats`) via `POST /api/pitstops/{id}/report`, invalidating the 512-entry LRU cache and immediately rerouting.
- SQLite `telemetry.db` uses `WAL` mode + `busy_timeout=15000` + process-memory fallback (`_MEM_ALERTS`, `_MEM_PITSTOPS`, `_MEM_SOS_INCIDENTS`) so disk/lock errors never trigger HTTP `500`.

### 4. Red-Shaded `Est. T_mrt` Street Lanes & Dual-Walker Simulator (`frontend/src/components/ThermalMap.jsx`, `CoreTempChart.jsx`)
- Computes per-edge Estimated Mean Radiant Temperature (`est_tmrt_c`), emitting `thermal_segments_geojson`, `avg_tmrt_c`, and `peak_tmrt_c` for both `fastest_direct` and `safe_route`.
- Renders lanes in MapLibre along a red radiant spectrum (`36°C` light blush `#fecaca` -> `48°C` `#ef4444` -> `56°C+` crimson `#7f1d1d`), keeping an emerald casing around the Safe corridor plus street click popups (`Est. T_mrt`, `% Shade`).
- Dual animated walker/runner dots stay pinned on exact `[0, 0]` street coordinates (vertically staggering only top labels when close), displaying live pitstop cooling countdowns (`❄ Cool M:SS`), `1x / 2x / 5x / 10x` speeds, and a live `Recharts` `T_core` timeline.

### 5. Turn-by-Turn Audio & Neural TTS Navigation (`backend/engine/navigation.py`, `tts_service.py`, `frontend/src/navigation/`)
- **Junction-Aware Maneuver Generation (`navigation.py`):** Classifies real street angles and branching into `TURN_LEFT`, `TURN_RIGHT`, `SLIGHT_LEFT/RIGHT`, `SHARP_LEFT/RIGHT`, `UTURN`, `FORK_LEFT/RIGHT`, `ROUNDABOUT`, `PITSTOP`, and `ARRIVE` steps with `Est. T_mrt` thermal risk hints.
- **Live Turn-by-Turn Engine (`navEngine.js`, `geo.js`, `NavigationOverlay.jsx`):** Projects simulated or real GPS positions onto active route legs, announces `150 m` / `50 m` / `now` turn warnings, pauses/resumes at cooling pitstops (`AT_PITSTOP` -> `resumeFromPitstop`), detects off-route drift (3-fix hysteresis -> automatic reroute), handles `GPS_LOST` timeouts cleanly, and includes Accessibility *"Where Am I"* / *"Repeat"* cues.
- **Natural Voice Stack (`tts_service.py`, `voiceManager.js`):** Server-side neural MP3 synthesis via `edge-tts` (`en-IN-NeerjaExpressiveNeural`, `NeerjaNeural`, `PrabhatNeural`, `Ava`, `Andrew`, `Sonia`) with road-name normalization (`MG Rd` -> `M.G. Road`, `AC` -> `air-conditioned`) and LRU audio caching, gracefully falling back offline to `@capacitor-community/text-to-speech` (Android) or Web `speechSynthesis` with robotic-voice filtering and priority preemption (`CRITICAL` alerts cut through mute).

### 6. Smartwatch BLE HR, Closest Family Escalation & 30-Second Thermal SOS (`frontend/src/utils/deviceFeatures.js`, `emergency/sosEngine.js`, `components/SosEmergencyOverlay.jsx`, `FamilyAlertDrawer.jsx`)
- **Smartwatch / Strap BLE (`0x180D` / `0x2A37`):** Supports `@capacitor-community/bluetooth-le` on Android and Web Bluetooth, with stale GATT disconnect cleanup, Android GATT `133` reconnect retries, `discoverServices`, and an **`All Watches`** scan fallback.
- **30-Second Thermal SOS Confirmation State Machine (`sosEngine.js`):** Evaluates thermal risk + sustained elevated Watch HR (ignoring missing/single-glitch readings while never treating missing HR as healthy):
  - Transitions smoothly across `NORMAL` -> `THERMAL_WARNING` -> `AWAITING_CONFIRMATION` (30-second countdown where tapping **`I'm Okay`** cancels to `USER_CONFIRMED_SAFE`, or tapping **`Send SOS`** escalates immediately) -> `ALERT_SENT` / `ALERT_FAILED` (with `sms:` / `tel:` offline emergency fallback and **`Resolve Incident`** reset).
- **Automated Family Escalation & Emergency Facilities (`family_alerts.py`, `main.py`):**
  - Idempotent `POST /api/sos/trigger` + automatic route-breach/triage `family_alert` generation containing exact patient/runner GPS (`maps.google.com` or `Last Known Location`), Watch HR + timestamp, active medications, closest family contact (`Call Family` / `Share GPS Alert`), and SSRF-validated public push webhook dispatch (`ntfy.sh`, Discord, Slack).
  - `GET /api/emergency-facilities` ranks nearby clinics and AC shelters (`is_medical`, `distance_m`, Google Maps link) so the user or family member can route directly to emergency cooling.

---

## Key API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Loaded cities, node/edge/pitstop counts, `RouteLRUCache` stats |
| `GET` | `/api/metadata` | Focused profiles (`elderly_cardiac`, `athlete_runner`), medications, presets, corridors, weather |
| `GET` | `/api/pitstops` | Cooling pitstops GeoJSON with live status (`unavailable`/`no_seats`) & OSM seating tags |
| `POST` | `/api/pitstops/{pitstop_id}/report` | Report stop `unavailable`, `no_seats`, or `available` and invalidate route cache |
| `GET/POST/DELETE` | `/api/corridors` | Persistent custom routes stored in SQLite (with `/api/corridors/{corridor_id}`) |
| `GET` | `/api/geocode` | OpenStreetMap Nominatim place search |
| `POST` | `/api/locate-and-predict` | Locate GPS anywhere, fetch OSM streets/pitstops & auto-predict safe destination |
| `POST` | `/api/route` | Compute `fastest_direct`, `coolest_direct`, `safe_route`, `thermal_segments_geojson`, `turn_steps` & `family_alert` |
| `GET` | `/api/family-alerts` | Recent Closest Family alerts + auto-dispatch configuration |
| `GET/POST` | `/api/family-alerts/config` | Configure closest family contact & SSRF-validated push webhook URL |
| `POST` | `/api/family-alerts/dispatch` | Immediately dispatch an alert to the configured family push webhook |
| `GET` | `/api/emergency-facilities` | Nearest verified clinics/hospitals & AC shelters ranked for emergency shelter routing |
| `POST` | `/api/sos/trigger` | Idempotent 30s timeout or manual Thermal SOS escalation with GPS/HR/contact payload |
| `GET` | `/api/tts/voices` | List available neural voice profiles (`en-IN`, `en-US`, `en-GB`) |
| `POST` | `/api/tts` | Synthesize normalized turn-by-turn MP3 navigation speech (`edge-tts` + LRU cache) |

---

## Tech Stack

| Layer | Technology & Version | Purpose |
| :--- | :--- | :--- |
| **Backend API** | Python `3.11+`, FastAPI `0.115.12`, Uvicorn `0.34.0`, Pydantic `>=2.10` | Async REST API, GZip compression, request timing middleware, SPA serving |
| **Spatial & Graph** | OSMnx `>=2.0.0`, NetworkX `>=3.4`, Shapely `>=2.0.6`, GeoPandas `>=1.0.1`, scikit-learn `>=1.5.0`, pyproj `<3.8` | Walk/run street graphs, street bearings, canopy shade, Dijkstra pitstop routing, junction maneuvers |
| **Weather & Audio** | Open-Meteo, Astral `>=3.2`, HTTPX `0.28.1`, `edge-tts >=7.0.0` | Live weather, solar geometry, and neural MP3 turn-by-turn TTS |
| **Cache & Storage** | Custom `RouteLRUCache`, SQLite `telemetry.db` | Sub-2ms repeat routes + WAL/in-memory storage for alerts, SOS incidents, corridors, stops |
| **Frontend UI** | React `19.0.0`, Vite `6.0.5`, Tailwind CSS v4, Recharts `2.15.0`, Lucide React `0.468.0` | Desktop/mobile dashboard, live navigation HUD, 30s SOS confirmation overlay, `T_core` chart |
| **Maps** | MapLibre GL JS `4.7.1`, OpenFreeMap Liberty Tiles | Vector street map, red `Est. T_mrt` lanes, pitstop seating/status markers, accurate dual walkers |
| **Mobile / APK** | Capacitor `9.0.0` (`android`, `geolocation`, `haptics`), `@capacitor-community/bluetooth-le` `8.4.0`, `@capacitor-community/text-to-speech` `8.0.2` | Android APK with GPS, BLE Watch HR, native TTS, haptics & API URL override |
| **Deployment** | Render (`render.yaml`), Docker (`backend/Dockerfile`) | Cloud API + SPA (`https://thermal-battery-router.onrender.com`) |

---

## Repository Structure

```text
HeatWave/
├── README.md
├── render.yaml
├── start.sh / start.bat                 # Local full-stack launcher (FastAPI :8000 + Vite :5173)
├── docs/                                # Architecture, limitations & design notes
├── backend/
│   ├── main.py                          # FastAPI app & REST endpoints
│   ├── requirements.txt                 # Python deps including edge-tts>=7.0.0
│   ├── Dockerfile
│   ├── data/                            # Cached Bengaluru/Ahmedabad graphs, pitstops, medications, presets
│   ├── engine/
│   │   ├── cache.py                     # Thread-safe LRU + TTL route cache
│   │   ├── family_alerts.py             # Closest Family alert & share payload builder
│   │   ├── family_store.py              # SQLite WAL + memory fallback (alerts, SOS idempotency, corridors, stops)
│   │   ├── live_area.py                 # Live OSMnx area loader, GPS predictor & OSM seating enricher
│   │   ├── navigation.py                # Junction-aware turn maneuvers & Est. T_mrt step instructions
│   │   ├── pitstop_router.py            # 3-tier Fastest / Coolest / 1- & 2-stop / Triage shelter solver
│   │   ├── thermal_model.py             # Elderly+Meds & Athlete exertion physiology + Est. T_mrt
│   │   ├── tts_service.py               # Neural MP3 TTS + road abbreviation normalizer + audio cache
│   │   └── weather.py                   # Open-Meteo client, offline fallback & Astral solar geometry
│   ├── scripts/build_cache.py
│   └── tests/test_api.py                # 12 backend QA test suites
└── frontend/
    ├── package.json                     # React 19, Vite 6, MapLibre 4, Capacitor BLE + TTS + Geo + Haptics
    ├── android/                         # Capacitor Android Gradle project (requires Java 17)
    ├── tests/
    │   ├── navigation.test.mjs          # 10 turn-by-turn navigation & voice unit tests
    │   └── sos.test.mjs                 # 12 thermal SOS state-machine unit tests
    └── src/
        ├── App.jsx                      # State orchestration, live nav, SOS monitoring & walk/run sim
        ├── api/client.js                # API client (native APK defaults to Render URL)
        ├── components/                  # ControlPanel, ThermalMap, CoreTempChart, FamilyAlertDrawer, NavigationOverlay, SosEmergencyOverlay
        ├── emergency/sosEngine.js       # 30-second SOS escalation state machine & HR trend evaluation
        ├── navigation/                  # geo.js, navEngine.js, voiceManager.js
        └── utils/                       # deviceFeatures.js (GPS, BLE HR, native/web TTS, haptics) & simulation.js
```

---

## Quickstart & Verification

### 1. Run Locally
```bash
# Mac / Linux
./start.sh

# Windows
start.bat
```
Boots FastAPI on `http://127.0.0.1:8000` and Vite on `http://127.0.0.1:5173`.
*(Note: If dependencies were updated after an earlier first-run install, run `npm install --prefix frontend` and `backend/.venv/bin/pip install -r backend/requirements.txt`.)*

### 2. Run Automated Tests
```bash
# Backend (12 QA test suites)
backend/.venv/bin/python -c "import sys; sys.path.insert(0, 'backend/tests'); import test_api; fns = [f for f in sorted(dir(test_api)) if f.startswith('test_')]; [print('Running', f) or getattr(test_api, f)() for f in fns]; print(f'ALL {len(fns)} QA TEST SUITES PASSED!')"

# Frontend (22 unit tests: Turn-by-Turn Navigation, Voice & 30s SOS Engine)
node --test frontend/tests/navigation.test.mjs frontend/tests/sos.test.mjs
```

### 3. Build Web Bundle & Android Debug APK
```bash
cd frontend
npm install && npm run build
npx cap sync android
cd android && ./gradlew assembleDebug --no-daemon   # Requires Java 17
cp app/build/outputs/apk/debug/app-debug.apk ../../ThermalRoute-debug.apk
```
