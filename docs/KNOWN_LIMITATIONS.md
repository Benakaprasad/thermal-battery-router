# Data Sources & Known Limitations (Judge Q&A Reference)

## 1. Exact Data Sources Used (Not a Trained ML Dataset)
We use **open geospatial & weather data** paired with a **rule-based physiological thermal model**, rather than a trained machine learning dataset:

| Source | What It Provides | How It Is Used |
| :--- | :--- | :--- |
| **OpenStreetMap** (via `OSMnx`) | Walkable street graphs (`5,884` Bengaluru nodes / `2,292` Ahmedabad nodes), street bearings, road classes, parks/water polygons, and cooling POIs (`442` total pitstops) | Pre-cached offline as `.graphml` and `.geojson` in `backend/data/` |
| **Open-Meteo API** | Live air temperature, relative humidity, wind speed, and hourly shortwave solar radiation | Queried with a 15-minute TTL cache and automatic offline JSON fallback |
| **Astral** | Solar elevation and compass azimuth at the selected Bengaluru / Ahmedabad IST time | Computed analytically (library calculation, not a dataset) |
| **CDC / NDMA Guidance (`medications.json`)** | Relative cooling-efficiency penalties and safe `T_core` ceilings for medications and heat profiles | Heuristic proxy model designed for clinical calibration—not trained on patient data |

---

## 2. Known Limitations & Honest Engineering Boundaries

1. **Physiological Proxy (Not a Medical Device):**
   The `T_core` model is a deterministic proxy informed by CDC heat-medication guidance (e.g., beta-blockers blunting skin vasodilation, diuretics accelerating fluid loss). It does not model unlisted drugs or replace clinical advice, and a 5-minute cooling reset (`-0.35°C` to `-0.70°C`) would be calibrated with medical partners using ISO 7933 PHS in a real pilot.
2. **Shade Estimation Without 3D LiDAR:**
   `shade_score` combines OSM road classification (`footway`/`residential` vs `primary`/`trunk`), a 75 m buffer around OSM park/forest/water polygons, and solar canyon alignment (`Astral`). It does not use 3D building LiDAR ray-tracing (`T_mrt`).
3. **OSM Pitstop Opening Hours & Crowdsourcing:**
   Public OSM pharmacy/water nodes often lack `opening_hours`, so a pharmacy could be closed at night. Users can report unavailable pitstops (`POST /api/pitstops/{id}/report`), though anti-spam rate limiting / authentication is left for production deployment.
4. **2G SMS & PHC Alerts:**
   The backend compiles strict GSM-7 ASCII `≤160`-character SMS routes, runs a live two-way inbound parser (`POST /api/sms/inbound` with `ROUTE <from>, <to>, <H|E|P|W>`, `HELP`, fuzzy `1/2` disambiguation, and per-sender rate limiting), launches the native `sms:` composer for caregiver relay, and auto-triggers SSRF-validated PHC background webhooks with 5-minute deduplication. Only **paid telecom SMS aggregator credentials** (Twilio/MSG91) and carrier USSD registration (`*99*4328#`) plus official government PHC endpoint integration remain for Phase 2 rollout.
5. **Ephemeral Free-Tier Disk on Render:**
   SQLite (`telemetry.db`) resets if the free Render container redeploys or spins down; production deployment would move alerts, corridors, and pitstop status to managed PostgreSQL.
