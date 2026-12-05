# Judge Q&A Playbook & Stage Pitch Guide

## 1. Tough Judge Questions & Winning Answers

### Q1: "Doesn't ASU Cool Routes, CoCo, or Google Maps already do shade routing?"
> **Answer:**
> "Those tools optimize shade or Land Surface Temperature for a **healthy 30-year-old with a smartphone**. Our competitive audit found three exact blind spots none of them solve:
> 1. They ignore **medications**—beta-blockers blunt skin vasodilation, diuretics accelerate dehydration, and anticholinergics/SSRIs suppress sweating.
> 2. They only return a **least-bad direct path**. If even the shadiest direct route pushes an elderly patient past 38.1°C, they still tell them to walk straight through. Our router treats the body like an EV battery and **inserts a mandatory 5-minute AC pharmacy/water pitstop** to bring `T_core` back into the green zone.
> 3. They require smartphone maps. We compile every route into a **<160-character 2G SMS** (`*99*4328#`) and emit **114-byte PHC surge alerts**."

---

### Q2: "How did you derive the core-temperature math? Is this clinically validated?"
> **Answer:**
> "To be 100% transparent: this is a **physiological proxy model**, not a certified medical device. The relative thermal penalties and mechanisms are grounded in CDC and NDMA clinical heat-medication guidance—for example, beta-blockers limiting cutaneous vasodilation and diuretics compounding dehydration. In a real-world deployment with municipal health partners, we would replace the linear proxy with an **ISO 7933 Predicted Heat Strain (PHS)** model calibrated against IRB-approved wearable trials."
*(Never bluff clinical certification—judges consistently score honesty + clear calibration path higher.)*

---

### Q3: "Isn't your 2G SMS and PHC alert just simulated on screen?"
> **Answer:**
> "No — the **≤160-character GSM-7 compiler** (`sms_compiler.py`), **two-way inbound parser** (`POST /api/sms/inbound` supporting `ROUTE <from>, <to>, <H|E|P|W>`, `HELP`, and `1/2` fuzzy disambiguation), and **automated 114-byte PHC surge alert engine** (`BackgroundTasks` + cooldown deduplication + SQLite queue) are real working backend services. Tapping **Open Phone SMS App** launches the phone's real SMS composer for caregiver relay, **Simulate** in the 2G SMS tab hits `POST /api/sms/inbound` live, and armed public PHC webhooks auto-dispatch in the background. Only paid carrier SIM/SMPP credentials (`Twilio` / `MSG91`) and carrier USSD shortcode registration (`*99*4328#`) are left for telecom rollout."

---

### Q4: "What if a public water kiosk is dry or a pharmacy is closed at 2 PM?"
> **Answer:**
> "We built crowdsourced **Pitstop Availability Reporting** backed by SQLite (`POST /api/pitstops/{id}/report`). If a user or community health worker taps **Report Closed / Dry**, that node is blacklisted in the database, the route cache is invalidated, and every active walker is immediately rerouted to the next closest working AC clinic or pharmacy."

---

### Q5: "How accurate is your shade score without 3D LiDAR?"
> **Answer:**
> "For a ₹0 city-portable stack, we combine OpenStreetMap road hierarchy, 75-meter buffered park/tree/water polygons, and **Astral** solar azimuth/elevation street-canyon alignment—so north-south vs. east-west streets change shade dynamically from 8 AM to 6 PM. LiDAR DSM/SOLWEIG ray-tracing (which ASU uses for one campus) isn't openly available across Indian wards, so our proxy scales cleanly to any city on OpenStreetMap—like **Ahmedabad** and **Bengaluru**, both running live right now."

---

### Q6: "Why pre-cache `.graphml` files instead of calling Overpass live? Does this scale?"
> **Answer:**
> "Calling Overpass live takes 40–60 seconds and fails on flaky venue Wi-Fi. Pre-caching a neighborhood graph plus our **512-entry LRU route cache** keeps routing latency under **350 ms** (and **< 2 ms** on cache hits). To scale across all of India, we partition cities into 5 km × 5 km regional graph tiles or deploy Contraction Hierarchies / OSRM with Redis caching."

---

### Q7: "Who sends the SMS if the elderly user has a ₹900 feature phone with no app?"
> **Answer:**
> "Two paths — and we built the backend for both cleanly:
> 1. **Caregiver / ASHA / PHC Relay (Working Today):** A family member, pharmacist, or health worker generates the route on the web/APK and taps **Open Phone SMS App** to text the compiled `≤160`-character pitstop instructions to the senior's basic phone.
> 2. **Direct Two-Way SMS Parser (Built & Testable at `POST /api/sms/inbound`):** In the full carrier deployment (Phase 2 Twilio/MSG91 lease), any basic-phone user texts `ROUTE JAYANAGAR METRO, BMTC HOSP, E` (or `HELP`), our server fuzzy-matches landmarks (asking `Did you mean: 1 ..., 2 ...?` if ambiguous), runs the Thermal-Battery router, and replies with the ≤160-char GSM-7 route + `Call 108` safety note."
*(Slide 3 wording: **"SMS-ready routes for basic phones — Caregiver relay today, automated 2-way `/api/sms/inbound` parser built for Twilio/MSG91 carrier bridge next."**)*

---

### Q8: "Would elderly cardiac or pregnant patients even walk outside at 2 PM? Isn't marking a midday route 'SAFE' irresponsible?"
> **Answer:**
> "In Indian cities, heat exposure isn't a leisure choice: **elderly citizens walk the last 600–1,200 m from a bus or metro stop to clinics, pharmacies, and banks**, **pregnant women walk to PHCs/Anganwadis**, and **gig/construction/ASHA workers** don't get to skip 12:00–16:00 shifts. Telling people 'just stay indoors' ignores real-world necessity.
>
> At the same time, we do **not** encourage unnecessary midday exposure: for vulnerable profiles in `>= 40°C` heat, `/api/route` surfaces a **`PREVENTIVE ADVISORY` banner** telling users to postpone non-essential midday travel, includes a **`clinical_disclaimer`** clarifying this is a physiological proxy (not a medical device), and immediately flags **`THERMAL DESERT`** (do not walk / delay trip) whenever no AC pitstop can keep `T_core` under threshold."

---

### Q9: "What if the person already has heatstroke symptoms (`dizziness` or `stopped_sweating`) and the model recommends a long checkpoint route?"
> **Answer:**
> "That's a critical distinction between **preventive routing** and **acute medical triage**—and we handle it directly in code (`mode_used = emergency_shelter_triage`, `triage_override = True`):
> - As soon as `dizziness` or `stopped_sweating` is checked, the router **cancels the user's original destination**.
> - Instead of sending them along a long multi-stop path, it runs shortest-distance Dijkstra (`weight='length'`) straight to the **nearest reachable clinic or AC pharmacy**.
> - The UI raises the red **`Call 108` emergency banner**, the 2G SMS switches to `SOS HEAT TRIAGE! Stop trip -> NEAREST shelter... call 108`, and a `ACUTE_HEATSTROKE_TRIAGE` PHC alert is logged automatically."

---

### Q10: "What dataset did you use to train your model?"
> **Answer:**
> "We don't claim a proprietary or synthetic clinical ML dataset. We use **open geospatial & weather data** paired with a **deterministic physiological proxy**:
> 1. **OpenStreetMap** (`OSMnx`) for pre-cached walkable street networks and `442` cooling POIs across Bengaluru and Ahmedabad.
> 2. **Open-Meteo API** for live air temperature, relative humidity, wind, and hourly solar radiation (with automatic offline snapshot fallback).
> 3. **Astral** for analytical solar elevation and azimuth at the selected IST hour.
> 4. **CDC / NDMA guidance** (`medications.json`) for relative heat-medication impairment factors (documented transparently in `docs/KNOWN_LIMITATIONS.md`)."

---

### Q11: "What happens if Open-Meteo, GPS, or your cloud server fails during a heatwave or on stage?"
> **Answer:**
> "Every layer degrades gracefully: street graphs and pitstops are pre-cached locally in `backend/data/`, Open-Meteo timeouts fall back to our city snapshot (`fallback_used = True`), night hours (`sun_elev <= 0.0` IST) correctly zero solar load, GPS denial falls back to tapping origin/destination pins manually, BLE heart-rate strap disconnects revert gracefully without crashing, and `./start.sh` / `start.bat` boot the complete stack locally offline in one command."

---

### Q12: "How do you prevent webhook security abuse (`SSRF`), non-ASCII SMS truncation, or stale UI clicks?"
> **Answer:**
> - **Webhook SSRF:** `POST /api/ward-alerts/dispatch` validates URLs via `_validate_public_webhook_url()`, blocking `localhost`, private RFC-1918, loopback, link-local (`169.254.169.254`), and reserved IPs (`HTTP 400`).
> - **SMS Encoding:** `_to_gsm_ascii()` NFKD-transliterates/strips Kannada, Hindi, and emojis so messages stay pure `GSM-7` ASCII `<= 160` characters instead of shrinking to the 70-character UCS-2 limit.
> - **UI Concurrency:** Frontend `AbortController` cancels in-flight `/api/route` requests on rapid profile/symptom toggles so stale responses never overwrite newer state."

---

### Q13: "Why do Fastest Direct and Coolest Direct sometimes look similar before pitstops?"
> **Answer:**
> "In dense Indian grids, two parallel lanes one block apart can experience similar ambient temperature and street-canyon alignment at midday. That's **why shade-only routing (Coolest Direct) fails vulnerable patients**: even the shadiest direct street still breaches `38.1°C`. The big differentiation happens through **clinical ceilings** (Healthy stays `direct_safe`, Elderly Cardiac breaks into `pitstop_rescue` or `thermal_desert_alert`) and **mandatory AC cooling resets** (`-0.35°C` to `-0.70°C`)."

---

## 2. Winning 3-Minute Stage Demo Script

1. **0:00–0:35 (Hook & Contrast):**
   - Open `https://thermal-battery-router.onrender.com` (or local `./start.sh` backup).
   - Keep **Jayanagar Metro -> BMTC Hospital** selected under **Healthy Adult (25 yrs)**.
   - Point out: *"For a healthy 25-year-old at 2:30 PM in 40°C heat, the direct shaded path finishes safely at 37.4°C. Every existing heat-map app stops right here."*

2. **0:35–1:45 (The "Aha!" Moment — Toggle + Live Walk):**
   - Click **Elderly Cardiac Patient (68 yrs)** (Beta-Blockers + Diuretics).
   - Point to three things happening simultaneously:
     1. The **red dashed route** and **amber shade-only route** BOTH breach `38.1°C` (pulsing `!` marker).
     2. The **emerald route snaps to Eye Care Clinic** for a 5-minute AC/water cooling stop, dropping `T_core` back into the safe green zone (`38.0°C`).
     3. Hit **Start Walk Simulation**—watch both walkers move live while the `T_core` chart dots track them and the **2G SMS (`117/160` chars)** renders live.

3. **1:45–2:30 (Real-World Resilience & Multi-City):**
   - Open **Steps → Report Closed / Dry (Reroute)** to show the route dynamically snapping to the next working pitstop.
   - Switch to **South End Circle -> BTM Thermal Corridor** and open **PHC Surge & ROI** to show the **Thermal Desert** alert (`114 bytes`) and top unshaded 100 m blocks for municipal tree planting.
   - Briefly switch **Heatwave City Zone → Ahmedabad (43°C)** to prove multi-city portability, and hold up your phone running the **Android `.apk`**.

4. **2:30–3:00 (Close):**
   - *"We connect urban climate resilience (Sustainability) to medication-aware heatstroke prevention (Health) over 2G SMS & clinic surge alerts (Connectivity)—so you don't need a smartphone to survive a heatwave."*
