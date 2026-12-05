# Master Judge Defense & Loophole Playbook

Use this guide alongside [JUDGES_QA.md](file:///Users/mohanamahadevaiah/HeatWave/docs/JUDGES_QA.md) and [KNOWN_LIMITATIONS.md](file:///Users/mohanamahadevaiah/HeatWave/docs/KNOWN_LIMITATIONS.md) to handle deep technical, clinical, spatial, and deployment questions with zero loopholes.

---

## 1. Cool-Point Allocation & Directional Corridor Math (`backend/engine/pitstop_router.py`)

### Q: How does the router decide **how many** cool points to allocate, **which type** to pick per patient profile, and **in which direction** along source -> destination?

1. **Adaptive Count Allocation (0 -> 1 -> 2 -> Thermal Desert -> Emergency Triage):**
   - **0 Stops (`direct_safe`):** Evaluated first on `coolest_direct` (Dijkstra minimizing `thermal_cost = delta_tcore * 6500.0 + length_m * 0.14`). If `peak_tcore_c <= safe_tcore_c`, zero pitstops are added.
   - **1 Stop (`pitstop_rescue`):** Runs two single-source Dijkstra trees (`dist_from_orig` from origin, `dist_to_dest` reversed from destination, cutoff `direct_cost * 1.9`). Keeps pitstops in the forward `origin -> destination` envelope (`dist_from_orig[p] + dist_to_dest[p] <= direct_cost * 2.0`), excluding the origin/destination nodes themselves (`p_node in (orig_node, dest_node)`). Verifies `leg1` does not breach *before* reaching the pitstop, subtracts a 5-minute cooling drop (`_evaluate_pitstop_drop`), and verifies `leg2` finishes safely.
   - **2 Stops (`double_pitstop_rescue`):** If no 1-stop candidate keeps `peak_tcore_c <= safe_tcore_c`, chains the top 3 safe `leg1` candidates into a 2nd pool (`ranked_pitstops[:12]`) with a **strict forward-progress guard** (`dist_to_dest[p2_node] < dist_to_dest[p1_node]`) so stop 1 -> stop 2 never backtracks toward the start.
   - **Thermal Desert (`thermal_desert_alert`):** If even a 2-stop chain breaches `safe_tcore_c`, returns `thermal_desert = True`, avoids falsely labeling the route "SAFE", and emits an `114`-byte PHC alert (`CRITICAL_THERMAL_DESERT`).
   - **Emergency Triage (`emergency_shelter_triage`):** If acute heatstroke symptoms (`dizziness` or `stopped_sweating`) are selected, cancels the user's original destination completely and picks the shortest-distance (`weight="length"`) reachable clinic or AC pharmacy (`_select_emergency_triage_shelter`).

2. **Profile-Specific Cool Point Allocation (`thermal_model.py` + `pitstop_router.py`):**
   - **Elderly Cardiac / Beta-Blockers / Anticholinergics / Insulin Carrier (`requires_ac = True`):** Ranks `ac_pharmacy -> clinic -> metro_ac -> water_kiosk -> shaded_park`. AC shelters provide `>= 0.70°C` drop, whereas non-AC outdoor shade is penalized by `0.72×` because pharmacologically blunted sweating limits evaporative cooling in `>38°C` ambient air.
   - **Pregnant (2nd / 3rd Trimester) (`requires_ac = True`):** Prioritizes `clinic -> ac_pharmacy -> metro_ac -> shaded_park -> water_kiosk` with a strict `38.0°C` ceiling.
   - **Outdoor Gig / Construction Worker / Diuretics / Pre-Dehydrated (`requires_ac = False`):** Prioritizes `water_kiosk -> shaded_park -> ac_pharmacy -> metro_ac -> clinic`, applying `-0.40%` dehydration recovery and `>= 0.48°C` cooling drop when cold water is present.
   - **Healthy Adult (`requires_ac = False`):** Prioritizes `shaded_park -> water_kiosk -> metro_ac -> ac_pharmacy -> clinic` (`38.5°C` ceiling).

3. **Why Coolest vs. Fastest Direct Can Look Close Before Pitstops:**
   - Dense urban wards often share one main street alignment or narrow green canopy; at 2:30 PM, `solar_drive = (1 - eff_shade) * sun_intensity * (shortwave / 900.0) * 0.140` pushes *both* fastest and shade-only direct routes over `38.1°C` for cardiac patients. That is the core thesis: **direct shade routing alone fails**, while **AC pitstop snapping** creates true clinical separation.

---

## 2. Clinical & Patient Reality Questions (Zero Loopholes)

| Judge Attack Question | Exact Loophole-Free Answer | Code Proof |
| :--- | :--- | :--- |
| **"Would elderly cardiac or pregnant patients even walk outdoors at 2 PM?"** | In Indian cities, heat exposure is unavoidable last-mile access (bus/metro to clinics, pharmacies, banks, Anganwadis, and 12:00–16:00 outdoor shifts). We **do not** promote unnecessary walks: for high-risk profiles in `>= 40°C`, `travel_advisory` advises postponing non-essential midday travel, and `Thermal Desert` warns against walking altogether. | `backend/main.py` (`travel_advisory`, `clinical_disclaimer`) |
| **"What if someone already has heatstroke (`stopped_sweating` / `dizziness`) and gets routed on a long multi-stop path?"** | That triggers **Emergency Nearest-Shelter Triage Mode**: the original destination is dropped, Dijkstra routes strictly by shortest physical distance (`weight="length"`) to the nearest clinic/AC pharmacy, UI shows the **`Call 108`** banner, 2G SMS switches to `SOS HEAT TRIAGE!`, and PHC logs `ACUTE_HEATSTROKE_TRIAGE`. | `backend/engine/pitstop_router.py` (`_select_emergency_triage_shelter`), `backend/engine/sms_compiler.py` |
| **"Is a 5-minute cooling stop really enough to drop `T_core` by `0.70°C`?"** | Honest answer: the `-0.35°C` to `-0.70°C` step is a relative proxy reset reflecting chilled water + resting inside ~24°C AC vs. 42°C sun; it is **not** IRB-validated ISO 7933 calorimetry yet, which is why `clinical_disclaimer` is returned on every route and ISO 7933 calibration is documented as Phase 2. | `docs/KNOWN_LIMITATIONS.md`, `backend/main.py` |
| **"What if a patient takes a drug NOT in your 4-medication list?"** | We explicitly reject bluffing: `medications.json` models the 4 highest-incidence heat-risk mechanisms cited by CDC/NDMA (`Beta-Blockers`, `Diuretics`, `Anticholinergics/SSRIs`, `Insulin Carrier`). Unlisted prescriptions are outside model scope and covered by `clinical_disclaimer`. | `backend/data/medications.json`, `docs/KNOWN_LIMITATIONS.md` |
| **"Are your penalties monotonic if someone stacks multiple risk factors?"** | Yes — `cooling_factor` multiplies (`<= 1.0`), `safe_cap` uses `min(...)` (`37.9°C` floor on symptoms), `dehydration_factor` uses `max(...)` + `1.25×` pre-dehydration, and `HR >= 105` further tightens cap/efficiency. Adding risk factors can **never** reduce predicted risk (`test_same_route_different_profiles_and_monotonic_risk`). | `backend/engine/thermal_model.py`, `backend/tests/test_api.py` |

---

## 3. Data Sources, Open-Meteo & Night/Time-Zone Loopholes

- **Datasets Question ("What dataset did you train on?"):** No ML training dataset is used. We combine **OpenStreetMap** (`5,884` Bengaluru / `2,292` Ahmedabad walkable nodes + `442` cooling pitstops), **Open-Meteo API** (live temperature, RH, wind, shortwave radiation), **Astral** (analytical solar angle), and **CDC/NDMA guidance** (`medications.json`).
- **Night / Time-Zone Mismatch (`UTC` vs `IST`):** All routing uses `IST = UTC+05:30`. When `sun_elev <= 0.0` (e.g., 10 PM / 5 AM), `sun_intensity = 0.0` and `shortwave_radiation_wm2 = 0.0`, so routes return `breached = False` without false midday pitstops.
- **Open-Meteo Down / Malformed / Slow:** `httpx` enforces short timeouts, validates finite non-null numeric fields (`math.isfinite`), falls back seamlessly to `offline_weather_snapshot` with `fallback_used = True`, and caches weather per 15-minute TTL.

---

## 4. Infrastructure, Security, SMS & Mobile Edge Cases

- **Non-ASCII Feature-Phone SMS Overflow:** Kannada, Hindi, or emoji place names normally switch SMS encoding from `GSM-7` (160 chars) to `UCS-2` (70 chars). `_to_gsm_ascii()` NFKD-normalizes/transliterates and strips non-GSM characters so every alert stays `<= 160` characters (`encoding: "GSM-7"`).
- **Closed Pharmacies & Dry Water Kiosks:** `POST /api/pitstops/{id}/report` returns `404` on unknown IDs, persists blacklist status in SQLite, invalidates `RouteLRUCache`, and triggers immediate rerouting (verified in `test_pitstop_blacklist_all_closed_thermal_desert_and_cache_invalidation`). *Honest limitation:* OSM POIs lack reliable `opening_hours` at 2 AM, and public spam/auth rate-limiting is out of scope for the hackathon build.
- **SSRF on PHC Webhook Dispatch (`/api/ward-alerts/dispatch`):** `_validate_public_webhook_url()` resolves host IPs and rejects `localhost`, private RFC-1918, loopback, link-local (`169.254.169.254`), multicast, and reserved ranges with HTTP `400`.
- **BLE Heart-Rate & Mobile Offline Resilience:** Uses `@capacitor-community/bluetooth-le` (`0x180D` / `0x2A37`) across Android APK and Web Bluetooth with disconnect recovery; GPS denial falls back to manual map tap; `AbortController` cancels stale `/api/route` fetches on rapid button clicks; invalid coords or out-of-coverage (`> 600 m` snap / `> 4.5 km` radius / disconnected island) return clean `400`/`404`/`422` errors, never `500`.

---

## 5. Pre-Stage 60-Second Checklist (Do Not Skip Before Judging)
1. Ping `https://thermal-battery-router.onrender.com/api/health` 2 minutes before your turn to clear Render free-tier cold start (~45 s).
2. Reset any rehearsed blacklisted pitstops or clear SQLite alerts if you tested closing stops on stage.
3. Keep `./start.sh` running on laptop Wi-Fi as zero-latency offline backup if hall Wi-Fi drops.
4. Keep `ThermalRoute-debug.apk` pre-installed on your Android phone with **Location** + **Nearby Devices (BLE)** granted so `Call 108`, `sms:`, and GPS demo smoothly without permission popups mid-pitch.
