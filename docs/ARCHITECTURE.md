# System Architecture

## 1. End-to-End Request & Telemetry Flow

```mermaid
sequenceDiagram
    autonumber
    actor User as Walker / Clinician (Web or Android APK)
    participant UI as React + MapLibre UI
    participant API as FastAPI (main.py)
    participant Cache as RouteLRUCache
    participant WX as Open-Meteo + Astral
    participant Router as Pitstop Router (NetworkX)
    participant DB as SQLite (telemetry.db)
    participant SMS as 2G SMS & PHC Compiler

    User->>UI: Select City, Corridor, Profile, Meds, HR/Symptoms
    UI->>API: POST /api/route
    API->>Cache: Lookup (coords + city + profile + meds + HR + unavailable_count)
    alt Cache Hit (< 2 ms)
        Cache-->>API: Cached Route Payload (cache_hit: true)
    else Cache Miss
        API->>WX: get_environmental_state(hour, heatwave_mode, city_id)
        WX-->>API: Temp, RH%, Wind, Solar Elevation & Azimuth
        API->>DB: get_unavailable_pitstops(city_id)
        DB-->>API: Blacklisted Pitstop IDs
        API->>Router: route_thermal_battery(G, active_pitstops, env, profile)
        Router->>Router: 1) Fastest Direct (weight=length)<br/>2) Coolest Direct (weight=thermal_cost)<br/>3) Two-Tree Dijkstra 1-Stop / 2-Stop Pitstop Rescue
        Router-->>API: Telemetry series, breach_point, selected_pitstops, turn_steps
        API->>SMS: compile_2g_sms() + build_phc_surge_alert()
        opt Thermal Desert Detected
            API->>DB: record_phc_alert()
        end
        API->>Cache: Store payload (max 512 entries, 15m TTL)
    end
    API-->>UI: GZip JSON + X-Process-Time-Ms
    UI-->>User: Render Dual Routes, T_core Curve, Walker Animation & <=160c SMS
```

---

## 2. Offline Spatial Pre-Caching Pipeline (`backend/scripts/build_cache.py`)

To guarantee sub-second routing on stage Wi-Fi and zero runtime dependency on Overpass API availability, street networks and cooling POIs are pre-built once per city:

```mermaid
flowchart LR
    OP["Overpass API<br/>(graph_from_bbox + features_from_bbox)"] --> COMP["Largest Strongly Connected<br/>Walkable Component"]
    OP --> SHADE["Park / Wood / Water Polygons<br/>(75m Shapely Buffer + STRtree)"]
    COMP --> BEAR["Add Edge Compass Bearings"]
    SHADE --> SCORE["Compute Static shade_score (0.05–0.90)<br/>Highway Base + Canopy Bonus"]
    BEAR --> SCORE
    OP --> POIS["Filter Cooling Pitstops<br/>(Pharmacies, Clinics, Metro, Water, Parks)"]
    POIS --> SNAP["ox.distance.nearest_nodes()<br/>Snap to Walk Graph"]
    SCORE --> GML["Save *_walk.graphml"]
    SNAP --> GEO["Save *_pitstops.geojson"]
```

### Pre-Cached Datasets Included

| City | Bounding Box `(W, S, E, N)` | Nodes | Edges | Cooling Pitstops |
| :--- | :--- | ---: | ---: | ---: |
| **Bengaluru** (Jayanagar / Lalbagh) | `77.5680, 12.9130, 77.6040, 12.9530` | `5,884` | `17,186` | `347` |
| **Ahmedabad** (Navrangpura / Civil) | `72.5530, 23.0200, 72.5870, 23.0530` | `2,292` | `6,252` | `95` |

Pitstop cooling capacities encoded at extraction time:
- **AC Pharmacy / Clinic / Hospital:** `-0.65°C` recovery per 5-min stop (`has_ac=true`, `has_water=true`)
- **Metro Concourse AC:** `-0.60°C` recovery (`has_ac=true`)
- **Public Water Kiosk:** `-0.40°C` recovery (`has_water=true`)
- **Shaded Park Canopy:** `-0.35°C` recovery

---

## 3. Clinical & Thermal-Battery Engine (`backend/engine/thermal_model.py`)

### Profile Resolution
Starting from baseline `T_core = 37.0°C` (or `37.25°C` if `pre_dehydrated=true`):
- **Cooling Efficiency (`0.45`–`1.00`):** Product of base profile efficiency (`1.0` healthy, `0.90` elderly cardiac, `0.80` pregnant 2nd/3rd trimester, `0.94` outdoor worker) and multiplicative medication factors (`Beta-Blockers: 0.78`, `Diuretics: 0.82`, `Anticholinergics/SSRIs: 0.74`, `Insulin Carrier: 0.92`), further attenuated if `pre_dehydrated` (`× 0.90`), `heart_rate_bpm >= 105`, or `stopped_sweating` (`× 0.78`).
- **Safe Core-Temp Ceiling (`safe_tcore_c`):** Minimum across profile cap (`38.5°C` healthy down to `38.0°C` pregnant), medication caps (`38.1°C`–`38.2°C`), and acute HR/symptom overrides (`37.9°C` on dizziness or anhidrosis).

### Per-Edge Solar & Heat Accumulation
1. **Solar Canyon Alignment:**
   $$\text{eff\_shade} = \min\Big(0.92,\ \text{shade\_score} + (1 - |\cos(\theta_{\text{street}} - \theta_{\text{sun}})|) \cdot 0.22 \cdot \sin(\alpha_{\text{sun}})\Big)$$
2. **Net Core-Temp Rate (°C/min):**
   - `gain_rate` combines metabolic baseline (`0.045`), ambient temperature + humidity drive, and unshaded shortwave solar radiation.
   - `cool_rate` scales `cooling_efficiency` with wind speed and humidity attenuation (high humidity impairs sweat evaporation).
   - Edge weight for coolest-path routing: `thermal_cost = (delta_tcore * 2500.0) + (length_m * 0.35)`.

---

## 4. State-Space Pitstop Solver (`backend/engine/pitstop_router.py`)

1. **Coverage Guard:** Rejects pins > `4,500 m` from the active city center (`HTTP 400`).
2. **Direct Baselines:** Computes `fastest_direct` (`weight="length"`) and `coolest_direct` (`weight="thermal_cost"`).
3. **Two-Tree Dijkstra Pitstop Search:** When `coolest_direct` breaches `safe_tcore_c`:
   - Runs `single_source_dijkstra` forward from `orig_node` and backward on `DG.reverse()` from `dest_node` (cutoff `1.9 × direct_cost`).
   - Filters out any pitstop marked `unavailable` in SQLite, ranks the top `30` mid-corridor candidates, verifies `Leg 1` does not breach before arrival, applies the 5-minute cooling + hydration recovery drop, and simulates `Leg 2`.
   - Prioritizes AC stops for `insulin_carrier`, then lowest `peak_tcore_c`, then shortest distance.
4. **2-Stop Fallback & Thermal Desert:** If no 1-stop rescue stays safe, evaluates top `3 × 12` 2-stop pairs; if still unsafe, sets `thermal_desert=true` and persists a `CRITICAL_THERMAL_DESERT` alert to SQLite.

---

## 5. Persistence, Scalability & Mobile Bridge

- **SQLite (`backend/engine/phc_store.py`):** Thread-locked tables `phc_alerts`, `custom_corridors`, and `pitstop_status` allow live multi-device sharing across web browsers and Android APKs.
- **Performance Layer (`backend/main.py`):** `GZipMiddleware` (compressing GeoJSON polylines), `RouteLRUCache` (512 entries / 15-min TTL, cleared on pitstop status changes), and `X-Process-Time-Ms` response instrumentation.
- **Native Android Bridge (`frontend/capacitor.config.json`, `frontend/src/api/client.js`):** Bundles `frontend/dist` inside a Capacitor WebView (`com.heatwave.thermalroute`) with `@capacitor/geolocation` and `@capacitor/haptics`, defaulting natively to `https://thermal-battery-router.onrender.com` while permitting local/custom API overrides.
