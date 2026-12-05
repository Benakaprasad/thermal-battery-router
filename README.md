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
        APK["Android APK (Capacitor + GPS + Haptics)"]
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
  - 4 medication penalties (`Beta-Blockers`, `Diuretics`, `Anticholinergics/SSRIs`, `Insulin Carrier`) + `Already Dehydrated / Fasting` + live `Heart Rate (bpm)` / BLE HR strap + symptom toggles (`Dizziness`, `Stopped Sweating`).
- **3-Tier State-Space Pitstop Solver (`backend/engine/pitstop_router.py`):**
  - Computes **Fastest Direct**, **Coolest Direct**, and **1-Stop / 2-Stop Pitstop Rescue** routes, plus **Thermal Desert** detection when no pitstop chain keeps `T_core <= safe_tcore_c`.
  - Collapses route edges into turn-by-turn walk + cooling stop instructions (`turn_steps`).
- **Crowdsourced Pitstop Availability (`backend/engine/phc_store.py`):**
  - SQLite-backed `POST /api/pitstops/{pitstop_id}/report` blacklists closed pharmacies or empty water kiosks, invalidates the LRU cache, and reroutes immediately.
- **2G SMS & PHC Surge Telemetry (`backend/engine/sms_compiler.py`):**
  - Strictly enforces `<= 160` GSM characters (`*99*4328#` USSD tag) + native `sms:` phone composer link.
  - Logs `CRITICAL_THERMAL_DESERT` alerts in SQLite, ranks top unshaded 100 m blocks for municipal tree/water-kiosk ROI, and supports real HTTP webhook dispatch (`POST /api/ward-alerts/dispatch`).
- **Mobile-Ready Frontend & Native Android `.apk` (`frontend/`):**
  - MapLibre GL JS + OpenFreeMap vector tiles + Recharts live `T_core` comparison chart.
  - **60fps Dual-Walker Simulation** showing the unmitigated walker breaching vs. the safe walker pausing 5 minutes at a cooling pitstop, with spoken voice (`SpeechSynthesis`) and vibration (`@capacitor/haptics`).
  - Live GPS (`@capacitor/geolocation`), custom corridor saving, installable PWA (`manifest.webmanifest`, `sw.js`), and signed Android APK (`ThermalRoute-debug.apk`).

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
| **Mobile / APK** | Capacitor 7/9 (`@capacitor/android`, `geolocation`, `haptics`) | Native Android `.apk` with GPS, vibration, cleartext/HTTPS API switching |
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
│   ├── JUDGES_QA.md                    # Judge Q&A playbook & 3-minute stage pitch script
│   └── ROADMAP_AND_ALGORITHMS.md       # Implemented vs. gaps & precision algorithm upgrades
├── backend/
│   ├── main.py                         # FastAPI app, middleware, REST endpoints & SPA mount
│   ├── requirements.txt                # Pinned Python dependencies
│   ├── Dockerfile                      # Container build (API + frontend/dist)
│   ├── data/                           # Pre-cached GraphMLs, GeoJSON pitstops, clinical JSON
│   ├── engine/
│   │   ├── cache.py                    # Thread-safe bounded LRU + TTL route cache
│   │   ├── phc_store.py                # SQLite store (PHC alerts, corridors, pitstop status)
│   │   ├── pitstop_router.py           # 3-tier Fastest / Coolest / 1- & 2-stop Pitstop solver
│   │   ├── sms_compiler.py             # <=160-char 2G SMS & PHC surge alert builder
│   │   ├── thermal_model.py            # Meds, HR, symptoms & edge-by-edge T_core model
│   │   └── weather.py                  # Open-Meteo client + fallback + Astral solar angle
│   ├── scripts/
│   │   └── build_cache.py              # Offline OSMnx downloader (--city bengaluru|ahmedabad)
│   └── tests/
│       └── test_api.py                 # End-to-end API, pitstop blacklist, HR & city tests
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
| `POST` | `/api/route` | Returns `fastest_direct`, `coolest_direct`, `safe_route`, `turn_steps`, `sms`, `phc_alert` |
| `POST` | `/api/pitstops/{id}/report` | Marks a pitstop `unavailable` (closed/dry) or `available` and clears cache |
| `GET/POST/DELETE` | `/api/corridors` | Persistent custom walking corridors stored in SQLite |
| `GET` | `/api/ward-alerts?city_id=...` | Recent PHC surge alerts + top unshaded 100 m blocks for municipal ROI |
| `POST` | `/api/ward-alerts/dispatch` | Sends a real HTTP POST alert to an external PHC / ntfy / Slack / Discord webhook |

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
backend/.venv/bin/python -c "import sys; sys.path.insert(0, 'backend/tests'); import test_api; test_api.test_multicity_health_and_metadata(); test_api.test_pitstop_rescue_blacklist_reroute_and_hr_recalibration(); test_api.test_ahmedabad_routing_and_corridors_crud(); print('ALL PASSED')"
```

### 3. Live Cloud Deployment & Android APK
- **Live Render Web & API:** `https://thermal-battery-router.onrender.com` (auto-deployed from `render.yaml`).
- **Android APK Build:**
  ```bash
  cd frontend && npm run build && npx cap copy android
  cd android && ./gradlew assembleDebug
  ```
  The APK automatically targets `https://thermal-battery-router.onrender.com` on mobile networks and supports custom local server overrides via the header **API** button.

---

## Further Documentation
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Detailed system architecture, sequence diagram, data model, and routing math.
- [docs/JUDGES_QA.md](docs/JUDGES_QA.md) — How to answer tough judge questions honestly + 3-minute live demo script.
- [docs/ROADMAP_AND_ALGORITHMS.md](docs/ROADMAP_AND_ALGORITHMS.md) — Implemented features vs. prototype limitations + algorithmic upgrades for clinical & spatial precision.
