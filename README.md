# Thermal-Battery & Pitstop Router (`ThermalRoute`)

**Medication-Aware "Human Thermal-Battery" Navigation, Mandatory Cooling Pitstop Routing, 2G Feature-Phone SMS Delivery & PHC Surge Telemetry.**

Existing heat-aware walking apps (ASU *Cool Routes*, *CoCo*, *CoolPaths*) optimize shade for a generic healthy smartphone user. When even the shadiest direct route is clinically unsafe for an elderly cardiac patient on beta-blockers/diuretics, a pregnant pedestrian, or an outdoor worker, those tools still route them straight through heat exhaustion.

**ThermalRoute** treats a vulnerable human body like an EV battery with a clinical thermal budget:
1. Models **pharmacological thermoregulation impairment** (`Beta-Blockers`, `Diuretics`, `Anticholinergics/SSRIs`, `Insulin Carrier`, `Pregnancy`, `Pre-Walk Dehydration`, and `Heart Rate / Heat Symptoms`).
2. Simulates **edge-by-edge Core Body Temperature (`T_core`)** and **dehydration debt** using solar geometry (`Astral`) + ambient heat/humidity (`Open-Meteo`).
3. **Automatically inserts mandatory 5-minute cooling pitstops** (AC pharmacies, clinics/hospitals, metro concourses, public water kiosks, shaded parks) whenever direct shaded paths breach the user's clinical ceiling—or flags a **Thermal Desert** to nearby Primary Health Centers (PHCs).
4. Compiles every route into a **≤160-character 2G/USSD SMS** for ₹900 feature phones alongside a mobile/Android `.apk` with live dual-walker simulation, GPS, voice/haptic alerts, and crowdsourced pitstop status reporting.

---

## System Architecture

```mermaid
flowchart TB
    subgraph Clients["Client Surfaces"]
        WEB["React + MapLibre Web / PWA"]
        APK["Android APK (Capacitor + GPS + BLE HR + Haptics)"]
        SMS["2G Feature Phone (≤160-char SMS / USSD)"]
    end

    subgraph API["FastAPI Backend (backend/main.py)"]
        GW["GZip + Timing Middleware + Static SPA"]
        CACHE["RouteLRUCache (512 entries, 15m TTL)"]
        WX["Weather & Astral Solar Geometry"]
        CLIN["Clinical Profile & Meds Resolver"]
        ROUTER["Thermal-Battery Pitstop Router"]
        SMSC["2G SMS & PHC Alert Compiler"]
    end

    subgraph Storage["Pre-Cached Spatial & Telemetry Store"]
        OSM["OSMnx GraphML + Pitstops GeoJSON<br/>(Bengaluru: 5,884 nodes | Ahmedabad: 2,292 nodes)"]
        SQLITE["SQLite telemetry.db<br/>(PHC Alerts, Custom Corridors, Closed Pitstops)"]
        EXT["Open-Meteo API + PHC Webhooks"]
    end

    WEB <-->|HTTPS / JSON| GW
    APK <-->|HTTPS / JSON| GW
    GW --> CACHE
    CACHE -->|Miss| WX
    CACHE -->|Miss| CLIN
    WX --> EXT
    WX --> ROUTER
    CLIN --> ROUTER
    OSM --> ROUTER
    SQLITE <--> ROUTER
    ROUTER --> SMSC
    SMSC -->|≤160 chars| SMS
    SMSC -->|114B Surge Alert| SQLITE
    SMSC -->|HTTP POST| EXT
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for sequence flows, graph schema, and routing math.

---

## What Is Implemented

- **Multi-City Pre-Cached Street Networks (`backend/scripts/build_cache.py`):**
  - **Bengaluru (Jayanagar / Lalbagh):** `5,884` walkable nodes, `17,186` edges, `347` snapped cooling pitstops.
  - **Ahmedabad (Navrangpura / Civil Hospital — 43.4°C Heat Action Plan zone):** `2,292` walkable nodes, `6,252` edges, `95` snapped cooling pitstops.
- **Clinical & Physiological Modeling (`backend/engine/thermal_model.py`, `backend/data/medications.json`):**
  - 5 profiles: `Healthy Adult (25 yrs)`, `Elderly Cardiac (68 yrs)`, `Pregnant (2nd/3rd Trimester)`, `Outdoor Gig Worker`, `Custom`.
  - 4 medication penalties (`Beta-Blockers`, `Diuretics`, `Anticholinergics/SSRIs`, `Insulin Carrier`) + `Already Dehydrated / Fasting` + live `Heart Rate (bpm)` / BLE HR strap + symptom toggles (`Dizziness`, `Stopped Sweating`). Acute symptoms trigger **Emergency Nearest-Shelter Triage Mode** (`emergency_shelter_triage`), cancelling long destination detours to route straight to the nearest clinic/AC pharmacy with a `Call 108` warning, while vulnerable profiles in `>= 40°C` heat receive a preventive `travel_advisory` + `clinical_disclaimer`.
- **3-Tier State-Space Pitstop Solver (`backend/engine/pitstop_router.py`):**
  - Computes **Fastest Direct**, **Coolest Direct**, and **1-Stop / 2-Stop Pitstop Rescue** routes, plus **Thermal Desert** detection when no pitstop chain keeps `T_core <= safe_tcore_c`.
  - Enforces a `> 600 m` nearest-node coverage check, handles disconnected graph islands cleanly, validates finite Open-Meteo telemetry with offline fallback flags (`fallback_used`), and zeros solar load at night (`sun_elev <= 0.0` IST).
  - Collapses route edges into turn-by-turn walk + cooling stop instructions (`turn_steps`).
- **Crowdsourced Pitstop Availability (`backend/engine/phc_store.py`):**
  - SQLite-backed `POST /api/pitstops/{pitstop_id}/report` returns `404` on unknown IDs, blacklists closed pharmacies or empty water kiosks, invalidates the 512-entry LRU cache, and reroutes immediately.
- **2G SMS & PHC Surge Telemetry (`backend/engine/sms_compiler.py`):**
  - Transliterates/strips non-ASCII text (`_to_gsm_ascii`) so outputs stay strict `<= 160` GSM-7 ASCII characters (`*99*4328#` USSD tag) + native `sms:` phone composer link.
  - Logs `CRITICAL_THERMAL_DESERT` alerts in SQLite, ranks top unshaded 100 m blocks for municipal tree/water-kiosk ROI, and validates `/api/ward-alerts/dispatch` webhook URLs against SSRF (blocking localhost/private/link-local targets).
- **Mobile-Ready Frontend & Native Android `.apk` (`frontend/`):**
  - MapLibre GL JS + OpenFreeMap vector tiles + Recharts live `T_core` comparison chart, with `AbortController` cancellation on rapid profile toggles and `Call 108` emergency banner.
  - **60fps Dual-Walker Simulation** showing the unmitigated walker breaching vs. the safe walker pausing 5 minutes at a cooling pitstop, with spoken voice (`SpeechSynthesis`) and vibration (`@capacitor/haptics`).
  - Live GPS (`@capacitor/geolocation`), Bluetooth LE Heart-Rate strap (`@capacitor-community/bluetooth-le`, UUID `0x180D` / `0x2A37` for Android APK & Web Bluetooth with disconnect recovery), custom corridor saving, installable PWA (`manifest.webmanifest`, `sw.js`), and signed Android APK (`ThermalRoute-debug.apk`).

---

## Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Backend API** | Python 3.11+, FastAPI `0.115.12`, Uvicorn, Pydantic | Async REST API, GZip compression, request timing middleware |
| **Spatial & Graph** | OSMnx, NetworkX, Shapely, GeoPandas | Offline walkable street graphs, bearings, canopy shade scoring, Dijkstra routing |
| **Weather & Solar** | Open-Meteo REST API, Astral, HTTPX | Live temp/humidity/wind + solar elevation/azimuth + offline snapshot fallback |
| **Caching & Storage** | Custom `RouteLRUCache`, SQLite (`telemetry.db`) | Sub-2ms repeat route responses + persistent alerts, corridors & pitstop status |
| **Frontend UI** | React 19, Vite 6, Tailwind CSS v4, Recharts, Lucide | Responsive desktop + mobile tab dashboard, `T_core` chart, 2G SMS drawer |
| **Maps** | MapLibre GL JS, OpenFreeMap Liberty Tiles | Vector street map, dual animated walkers, breach pins, pitstop layers |
| **Mobile / APK** | Capacitor 9 (`@capacitor/android`, `geolocation`, `haptics`, `@capacitor-community/bluetooth-le`) | Native Android `.apk` with GPS, BLE Heart Rate (`0x180D`), vibration, HTTPS/local API switching |
| **Deployment** | Render (`render.yaml`), Docker (`backend/Dockerfile`) | Cloud API + SPA hosting (`https://thermal-battery-router.onrender.com`) |

---

## Repository Structure

```text
HeatWave/
├── README.md
├── render.yaml                         # Render Blueprint deployment config
├── start.sh                            # Single-command local launcher (backend + frontend)
├── docs/
│   ├── ARCHITECTURE.md                 # Deep-dive system diagrams, data schema & math
│   ├── JUDGE_DEFENSE_ALL_LOOPHOLES.md  # Master cool-point, clinical & technical loophole defense
│   ├── JUDGES_QA.md                    # Judge Q&A playbook & 3-minute stage pitch script
│   ├── KNOWN_LIMITATIONS.md            # Open data sources (not ML datasets) & honest boundaries
│   └── ROADMAP_AND_ALGORITHMS.md       # Implemented vs. gaps & precision algorithm upgrades
├── backend/
│   ├── main.py                         # FastAPI app, middleware, REST endpoints & SPA mount
│   ├── requirements.txt                # Pinned Python dependencies
│   ├── Dockerfile                      # Container build (API + frontend/dist)
│   ├── data/                           # Pre-cached GraphMLs, GeoJSON pitstops, clinical JSON
│   ├── engine/
│   │   ├── cache.py                    # Thread-safe bounded LRU + TTL route cache
│   │   ├── live_area.py                # On-demand live OSMnx street/pitstop fetcher & GPS destination predictor
│   │   ├── phc_store.py                # SQLite store (PHC alerts, corridors, pitstop status)
│   │   ├── pitstop_router.py           # 3-tier Fastest / Coolest / 1- & 2-stop Pitstop solver
│   │   ├── sms_compiler.py             # <=160-char GSM-7 2G SMS & PHC surge alert builder
│   │   ├── sms_inbound.py              # Two-way inbound SMS parser (ROUTE/HELP/1-2 disambig + rate limit)
│   │   ├── thermal_model.py            # Meds, HR, symptoms & edge-by-edge T_core model
│   │   └── weather.py                  # Open-Meteo client (city + live lat/lon) + fallback + Astral solar angle
│   ├── scripts/
│   │   └── build_cache.py              # Offline OSMnx downloader (--city bengaluru|ahmedabad)
│   └── tests/
│       └── test_api.py                 # QA suite (routing, profiles, SMS, weather, SSRF, LRU)
└── frontend/
    ├── capacitor.config.json           # Android APK wrapper config
    ├── public/                         # PWA manifest, service worker & app icons
    ├── android/                        # Capacitor native Android Gradle project
    └── src/
        ├── App.jsx                     # State orchestration, 60fps walk sim, mobile/desktop UI
        ├── api/client.js               # API client (auto-connects APK to Render cloud URL)
        ├── components/                 # ControlPanel, ThermalMap, CoreTempChart, SmsAlertDrawer
        └── utils/                      # simulation.js & deviceFeatures.js (GPS, Haptics, BLE)
```

---

## Key API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health?city_id=bengaluru` | Loaded cities, node/edge counts, pitstop count, LRU cache stats |
| `GET` | `/api/metadata?city_id=...` | Cities, clinical profiles, medications, presets, custom corridors, weather |
| `GET` | `/api/pitstops?city_id=...` | GeoJSON of cached cooling pitstops overlaid with live SQLite availability |
| `GET` | `/api/geocode?q=...` | OpenStreetMap Nominatim place search with local coordinate bias |
| `POST` | `/api/locate-and-predict` | Locates live GPS anywhere, loads local OSM streets/pitstops & auto-predicts nearby destination |
| `POST` | `/api/route` | Returns `fastest_direct`, `coolest_direct`, `safe_route`, `turn_steps`, `sms`, `phc_alert` (supports live OSM fetch) |
| `POST` | `/api/sms/inbound` | Two-way SMS gateway webhook (`ROUTE <from>, <to>, <H\|E\|P\|W>`, `HELP`, `1/2` fuzzy match, rate-limited) |
| `POST` | `/api/pitstops/{id}/report` | Marks a pitstop `unavailable` (closed/dry) or `available` and clears cache |
| `GET/POST/DELETE` | `/api/corridors` | Persistent custom walking corridors stored in SQLite |
| `GET` | `/api/ward-alerts?city_id=...` | Recent auto-logged PHC surge alerts + top unshaded 100 m blocks + auto-dispatch status |
| `GET/POST` | `/api/ward-alerts/config` | Configure SSRF-validated clinic webhook URL for automatic background dispatch |
| `POST` | `/api/ward-alerts/dispatch` | Sends a real HTTP POST alert to a validated public PHC / ntfy / Slack / Discord webhook |

---

## Quickstart

### 1. Run Locally in One Command (Auto-Installs on First Run)
- **Mac / Linux:**
  ```bash
  ./start.sh
  ```
- **Windows:**
  ```bat
  start.bat
  ```
Both scripts automatically create `backend/.venv`, install Python & npm dependencies on first run, boot FastAPI on `http://127.0.0.1:8000`, and start Vite on `http://127.0.0.1:5173` (plus print your Wi-Fi URL for mobile testing).

### 2. Run Backend Tests
```bash
backend/.venv/bin/python -c "import sys; sys.path.insert(0, 'backend/tests'); import test_api; [getattr(test_api, f)() for f in sorted(dir(test_api)) if f.startswith('test_')]; print('ALL 10 QA TEST SUITES PASSED!')"
```

### 3. Live Cloud Deployment & Android APK
- **Live Render Web & API:** `https://thermal-battery-router.onrender.com` (auto-deployed from `render.yaml`).
- **Android APK Build:**
  ```bash
  cd frontend && npm run build && npx cap copy android && npx cap update android
  cd android && ./gradlew assembleDebug
  ```
  The pre-built `ThermalRoute-debug.apk` in the repo root targets `https://thermal-battery-router.onrender.com` on mobile networks and supports custom local server overrides via the header **API** button. *(Requires Java 17 to build from source.)*

---

## Further Documentation
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Detailed system architecture, sequence diagram, data model, and routing math.
- [docs/JUDGE_DEFENSE_ALL_LOOPHOLES.md](docs/JUDGE_DEFENSE_ALL_LOOPHOLES.md) — Master defense playbook covering cool-point math, patient walkability, triage, and all loopholes.
- [docs/JUDGES_QA.md](docs/JUDGES_QA.md) — How to answer tough judge questions honestly + 3-minute live demo script.
- [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) — Exact open data sources (OSM, Open-Meteo, Astral, CDC/NDMA proxy) & honest engineering boundaries.
- [docs/ROADMAP_AND_ALGORITHMS.md](docs/ROADMAP_AND_ALGORITHMS.md) — Implemented features vs. prototype limitations + algorithmic upgrades for clinical & spatial precision.
