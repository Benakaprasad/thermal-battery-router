# Implementation Status, Known Gaps & Algorithmic Roadmap

## 1. Current Implementation Audit (Honest Engineering Breakdown)

| Component | Current Status | Notes |
| :--- | :--- | :--- |
| **Walkable Street Graph & Pitstops** | **Production-grade prototype** | Real OSMnx graphs pre-cached for Bengaluru (`5,884` nodes) & Ahmedabad (`2,292` nodes) with `442` total snapped cooling pitstops |
| **Clinical Profile & Meds Engine** | **Heuristic physiological proxy** | Encodes CDC/NDMA mechanisms for 5 profiles, 4 medication classes, dehydration, HR (`bpm`), and heat symptoms |
| **Pitstop Rescue Router** | **Working exact 2-tree solver** | Evaluates Fastest, Coolest, 1-stop (`top 30`), and 2-stop (`3 × 12`) routes + Thermal Desert detection in ~250–450 ms (`<2 ms` cached) |
| **2G SMS & Turn Steps** | **Working wire-ready compiler** | Strictly enforces `<=160` GSM-7 chars + launches native Android `sms:` composer; carrier SMS gateway (Twilio/MSG91) not wired |
| **PHC Surge & Pitstop Reporting** | **Working SQLite persistence** | Persists alerts, custom corridors, and closed/dry pitstops in `telemetry.db` + real HTTP webhook POST |
| **Android APK & Mobile UI** | **Built & installable (`16 MB`)** | Capacitor APK with Geolocation, Haptics, SpeechSynthesis voice alerts, BLE HR GATT client & Render cloud connection |

---

## 2. What Needs More Work Before Real-World Pilot

1. **Physiological Validation:** Current `T_core` accumulation is a simplified differential proxy rather than a validated multi-compartment human heat balance model.
2. **Urban Microclimate / Shade Precision:** Park buffers + road hierarchy + street bearing approximate shade, but lack 3D building shadows, pavement albedo (asphalt vs. concrete), and tree canopy crown density.
3. **Live Pitstop Operating Hours & Capacity:** OpenStreetMap `amenity=pharmacy` nodes often lack `opening_hours`, and public water kiosks lack real-time flow/potability sensors.
4. **Carrier 2G / USSD Gateway Integration:** Requires an aggregator (e.g., Gupshup / MSG91 / NIC USSD gateway) so `*99*4328#` works purely over cellular signaling without a smartphone.
5. **Cloud Persistence:** Render's free tier uses an ephemeral filesystem; `telemetry.db` resets on container redeploy unless backed by managed PostgreSQL / Turso / Render Persistent Disk.

---

## 3. How Existing Algorithms Can Be Enhanced for Precision

### A. Routing Algorithm: From 2-Tree Heuristic → True Label-Setting RCSP + Contraction Hierarchies
- **Current Limitation (`backend/engine/pitstop_router.py`):**
  Uses two `single_source_dijkstra` trees with fixed `thermal_cost` edge weights (`2500 * delta_tcore + 0.35 * length`), then tests 1-stop and top `3 × 12` 2-stop candidates sequentially. Fixed edge weights cannot adapt dynamically when accumulated fatigue/dehydration changes cooling efficiency mid-walk, and 2-stop search only checks a small candidate subset.
- **Precision Upgrade:**
  1. **Resource-Constrained Shortest Path (RCSP / Pulse Algorithm):** Maintain multi-dimensional state labels `(node, T_core, hydration_debt, stops_used)` with Pareto dominance pruning (`label A` dominates `B` only if `T_core_A <= T_core_B`, `dehyd_A <= dehyd_B`, and `dist_A <= dist_B`). This finds the **globally optimal** 0-, 1-, 2-, or N-stop route without arbitrary candidate cutoffs.
  2. **Time-Dependent Edge Costs:** Evaluate solar angle `astral` at the walker's **predicted arrival timestamp at each edge** rather than trip start time, important for 40+ minute walks across late-afternoon shadow transitions.
  3. **City-Scale Speedup:** Add **Contraction Hierarchies (CH)** or **A\* with Euclidean + minimum-shade lower-bound heuristic** so routing across a 500,000-node mega-city (all of Bengaluru or Delhi NCR) stays `< 80 ms`.

### B. Thermoregulation Model: From Linear Net-Rate → ISO 7933 / 2-Node Gagge Core-Shell Model
- **Current Limitation (`backend/engine/thermal_model.py`):**
  Computes `net_rate = gain_rate - cool_rate` linearly with constant `walk_speed_mps` and a flat cooling drop (`-0.65°C` / 5 min) at pitstops.
- **Precision Upgrade:**
  1. **ISO 7933 Predicted Heat Strain (PHS) / 2-Node Gagge Model:** Model **Skin Temperature (`T_skin`)** and **Core Temperature (`T_core`)** separately as coupled ODEs driven by convective heat exchange, radiative load (`T_mrt`), required evaporation (`E_req`), and maximum skin wettedness (`E_max`).
  2. **Pharmacokinetic & Age Curves:** Parameterize beta-blocker reduction in maximal skin blood flow (`SkBF_max`), anticholinergic sweat-rate ceiling (`S_max`), and age-attenuated thirst drive using clinical trial literature, plus dynamically adjust pitstop recovery `ΔT_core` using Newton's law of cooling based on indoor AC temperature (`~24°C`) vs. outdoor shade (`~34°C`).
  3. **Closed-Loop Wearable Calibration:** Stream continuous BLE Heart Rate (`0x2A37`) + skin temperature to infer **Thermal Strain Index (PSI)** in real time via a Kalman filter, tightening safety margins when observed HR drifts upward at constant pace (cardiovascular drift).

### C. Spatial Shade & Mean Radiant Temperature (`T_mrt`): From Road-Class Proxy → 3D Ray-Tracing + Satellite Fusion
- **Current Limitation (`backend/scripts/build_cache.py`):**
  Assigns `shade_score` from OSM `highway` tag + a `0.38` bonus inside `75 m` of park/forest polygons.
- **Precision Upgrade:**
  1. **3D Building & Canopy Ray-Tracing (SOLWEIG / UMEP):** Combine open building footprints with height tags (`building:levels` / Google Open Buildings 2.5D) and Sentinel-2 NDVI tree-canopy masks to cast **exact directional shadow polygons** per hour of day onto every 10-meter sub-segment.
  2. **Land Surface Temperature (LST) Fusion:** Blend Landsat-8/9 / ECOSTRESS 70m thermal bands to capture urban asphalt heat sinks vs. cool reflective roofs/parks.
  3. **Dynamic Pitstop Scoring:** Parse OSM `opening_hours`, fuse Google/municipal pharmacy status, and train a lightweight binary classifier predicting kiosk reliability from historical crowdsourced outage reports.

### D. Connectivity & Surge Intelligence: From Single-Alert Logging → Spatio-Temporal Anomaly Detection
- **Precision Upgrade:**
  - Aggregate anonymized route failures across 250 m H3 hexagons using a **sliding-window Poisson surge detector** to alert PHCs *before* heatstroke arrivals peak, and compute exact **DALY / heat-strain reduction per ₹1 lakh** spent on avenue trees vs. water ATMs in the City Planner ROI dashboard.
