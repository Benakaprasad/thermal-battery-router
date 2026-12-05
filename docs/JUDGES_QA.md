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
> "The **<160-character GSM payload compiler** and **114-byte PHC alert engine** are real backend code running live on the OpenStreetMap street graph—and in the Android APK, tapping **Open Phone SMS App** launches the phone's real SMS composer pre-filled with that exact route, while **Send Webhook** in the PHC tab dispatches a real HTTP POST to any clinic webhook (`ntfy.sh`, Slack, Discord). Only paid telecom SMPP/Twilio gateway credentials are omitted for a zero-cost hackathon build."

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

### Q7: "Who is the real user, and how does an elderly person without a smartphone actually use it?"
> **Answer:**
> "Two channels: (1) A family member, ASHA worker, or PHC clinic desk generates the route on the web/APK and taps **Open Phone SMS App** to text the `<160`-char turn-by-turn pitstop route to the senior's basic Nokia/JioPhone; or (2) the senior dials the USSD shortcode (`*99*4328#`) from any 2G phone with zero mobile data."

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
