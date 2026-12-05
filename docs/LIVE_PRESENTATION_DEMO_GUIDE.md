# ThermalRoute — Live Stage Presentation & Demo Guide

This is your **exact, step-by-step live demo playbook** covering everything actually built into the final version of **ThermalRoute**. Follow these steps in order so judges immediately understand the problem, see every core trigger work live on screen, and receive zero surprises.

---

## 1. Before You Step Up (2-Minute Pre-Demo Setup)

Do these 4 quick checks before judges look at your screen:

1. **Start the app cleanly:**
   ```bash
   ./start.sh
   ```
   Open `http://127.0.0.1:5173/` in Chrome.

2. **Set up your Closest Family Member + `ntfy.sh` Push Receiver (for live SOS):**
   - Pick a unique demo topic URL, e.g. `https://ntfy.sh/thermalroute-live-demo`.
   - Open that same `ntfy.sh` URL on your **phone** (or a second browser tab) so judges can see the emergency alert pop up live.
   - In the app's **Left Sidebar → Emergency Contact & 30s Thermal SOS**:
     - **Your Name:** `Ramesh`
     - **Contact Name *:** `Kiran`
     - **Contact Phone *:** `+919845012345`
     - Confirm the small status badge turns green (**`Ready`**).
   - In the **Bottom-Right Drawer → Family Safety Alert**:
     - Check **"Auto-send push alert to Kiran webhook on danger"**.
     - Paste `https://ntfy.sh/thermalroute-live-demo` into **`Family Push URL (ntfy.sh/topic, Discord, Slack)`**.
     - Click **`Arm & Test`**.

3. **Unlock Natural Voice Audio once:**
   - In the top header bar, click **`Voice`** → click **`Test Voice`**.
   - Make sure **"Neerja — Natural Indian English (Recommended)"** (or your preferred voice) speaks cleanly through your laptop speakers, then close the Voice settings bar.

4. **Set Countdown for a Snappy Demo (Optional):**
   - Under **Emergency Contact & 30s Thermal SOS**, you can leave **`30s`** selected—or click **`15s`** if you want the auto-escalation timer to count down faster on stage.

---

## 2. The 4-Minute Live Demo Flow (Exact Script & Clicks)

### Act 1 — The Problem & Why Red Heat Shading + Medications Matter (45 sec)

**Say:**
> *"Standard map apps route every pedestrian along the shortest path—even at 2:30 PM on 40°C sun-baked asphalt. Our app models the human body like a thermal battery for two real-world high-risk groups: elderly people on heat-intolerant medications, and athletes/runners wearing fitness watches."*

**Click & Show:**
1. Point to the left sidebar preset: **`Jayanagar Metro -> BMTC Hospital`**.
2. Point to **Candidate Profile**: select **`Elderly Person (Medication-Sensitive)`** with **`Beta-Blockers`** and **`Diuretics`** checked.
3. Point directly at the **map** and the **bottom-left legend**:
   - **Dashed Red Lane (Fastest Direct):** Click a dark-red road block on the map so the popup opens—show judges **`Est. T_mrt`** (`~50°C+`) and **`Tree/Canopy Shade %`**.
   - **Emerald-Cased Red Lane (Safe Route):** Show how it detours onto shaded streets and stops at a **Cooling Pitstop** (AC pharmacy/clinic).
   - Point at the **`Simulated Core Body Temp (T_core)` chart** in the bottom-center: the dashed red curve crosses the **`Clinical Danger (38.1°C)`** line, while the green curve dips cleanly at the cooling stop and arrives safely below ceiling.

---

### Act 2 — Profile Switching: Elderly + Meds vs. Watch-Connected Runner (45 sec)

**Say:**
> *"Because sweat response and safe heart-rate limits completely differ between an elderly cardiac patient and a marathon runner, watch how the physics, pitstops, and watch thresholds adapt live."*

**Click & Show:**
1. Click **`Athlete / Marathon / Morning Runner (Watch HR)`** in **Candidate Profile**:
   - Point out that the medication clutter disappears and switches to **Runner / Morning Walk Mode** (`1.38x` exertional metabolic heat at ~8.5 km/h pace, prioritizing **`water_kiosk` / `shaded_park`** stops instead of AC pharmacies).
   - Look at the **Smartwatch Heart Rate** slider scale: **`Strain >= 158`, `Triage >= 175 bpm`**.
   - Drag the slider to **`145 bpm`** → show judges it stays in a **safe aerobic zone** and does *not* falsely trigger a heat emergency.
2. Switch back to **`Elderly Person (Medication-Sensitive)`** (with **`Beta-Blockers`** checked):
   - Point to the slider thresholds dropping immediately to **`Strain >= 108`, `Triage >= 120 bpm`** (because beta-blockers blunt heart-rate response in heat).
   - Also mention **`Pair Watch HR`** / **`All Watches`** for live Bluetooth LE (`0x180D` / `0x2A37`) smartwatch streaming on laptop Chrome or Android APK.

---

### Act 3 — Live Turn-by-Turn Audio Directions, Cooling Rest & "No Seats" Reroute (60 sec)

**Say:**
> *"During real walking, users shouldn't stare at a map in bright sunlight—so we built turn-by-turn spoken navigation with real street maneuvers, pitstop rest timing, and live crowd-reported rerouting."*

**Click & Show:**
1. First show **`Locate Me`** (or drag Pin **A** / Pin **B** slightly on the map): explain that anyone can route anywhere—not just fixed presets—using live OpenStreetMap street/pitstop loading (`OSMnx`).
2. Click **`Start Walk`** (green button in bottom-right of map) and bump speed to **`2x`** (in the floating bottom walk bar):
   - Judges see the top **Navigation Banner** with turn arrows (`Turn left`, street names, **`150 m` / `50 m` / `now`** voice guidance in natural Indian English).
   - Look at the walker dots on the map: both walkers track accurately on the street lane without drifting off the road.
   - When the Safe walker reaches the cooling stop, point out the **`❄ Cool M:SS`** countdown on the pitstop and tap **`Resume`** on the cooling stop banner (or **`Exit`** after showing one turn + stop).
3. *(Quick crowd-reroute check)* In the **Bottom-Right Drawer → Steps & Pitstops** tab:
   - Point out the stop's **seating availability label** (from OSM tags) and click **`No Seats (Reroute)`** or **`Closed / Dry`**.
   - Show the route immediately recalculate to a different cooling stop—then click **`Reset Stops`** to restore cleanly.

---

### Act 4 — Mid-Route Emergency Reroute + 30s Closest Family SOS + Live `ntfy.sh` Push (60 sec)

**Say:**
> *"What happens if the elderly person actually experiences an emergency while already walking the safest route—their watch heart rate spikes or they feel dizzy? We never wait silently: we reroute immediately to the nearest medical clinic/AC shelter AND start an interactive 30-second SOS confirmation to notify their closest family member."*

**Click & Show:**
1. Make sure **Elderly Person (Beta-Blockers)** is active, start walking slightly past 15s of sim time (`Start Walk` at `2x` -> wait 2 seconds), then either:
   - Drag **Watch / Pulse HR** slider up to **`126 bpm`** and check **`Dizziness / Lightheaded`**, **OR**
   - Click the red **`SOS`** button at the bottom-right of the map to jump straight to emergency escalation.
2. **Show the Two Coordinated Things That Fire Together:**
   - **Automatic Emergency Shelter Reroute:** The top red banner warns `URGENT CARDIAC/HEAT TRIAGE`, cancels the long destination, and reroutes from the walker's **current GPS** straight to the **nearest clinic / AC shelter**, updating the spoken turn-by-turn banner automatically.
   - **30-Second Confirmation Overlay (`ARE YOU FEELING OKAY?`):**
     - Explain: *"If the user just overreacted or feels fine, one big tap on **`I'M OKAY`** cancels the SOS cleanly."*
     - Then click **`SEND SOS`** (or let the countdown hit `0`)!
3. **Final Payoff on Your Phone / Second Tab (`ntfy.sh`):**
   - The overlay turns green: **`Emergency Contact Notified (Kiran)`**, displaying:
     - Exact live/last-known GPS coordinates & Heart Rate reading
     - **`Verified Nearby Medical & AC Shelters`** with one-tap **`Route`** buttons
     - Fallback **`Send SMS`** / **`Call Kiran`** / **`Call 108 Emergency`** buttons
   - **Hold up your phone / switch to the `ntfy.sh` tab:** Judges literally see the **`THERMAL EMERGENCY ALERT`** message arrive live with:
     - Person (`Ramesh`), reason, Watch HR (`126 bpm`), and clickable **`Google Maps location`** link!
   - Click **`Resolve Incident`** when done so the UI resets cleanly.

---

## 3. Quick Cheat Sheet for Likely Judge Questions

- **"Is `Est. T_mrt` true 3D building LiDAR ray-tracing?"**
  > *"No—and we document that honestly. It's an open-data radiant proxy combining air temperature, OSM tree/canopy shade, street-canyon solar angle (`Astral`), and live `Open-Meteo` shortwave radiation."*
- **"How do you know a pharmacy or water kiosk has seats or is open?"**
  > *"We read OpenStreetMap `bench`/`seating` tags + category heuristics up front, and combine that with instant crowdsourced **`Closed / Dry`** and **`No Seats (Reroute)`** buttons that invalidate cache and reroute immediately."*
- **"Why not alert hospitals/PHCs or send raw 2G carrier SMS directly?"**
  > *"Hospital EHR and paid carrier SMS gateways require institutional contracts in production, so we deliberately focused this release on what works end-to-end today: Smartwatch BLE HR, turn-by-turn audio guidance, and direct escalation to the **closest family member** via live push webhook (`ntfy.sh` / Slack / Discord) plus native `tel:` / `sms:` fallback."*
- **"What if the watch loses signal or sends a glitchy spike?"**
  > *"Missing or single noisy spikes never trigger SOS alone—`sosEngine` validates packet bounds (`35–230 bpm`), freshness (`<= 90s`), and sustained elevation/trends before starting the 30-second countdown, and clearly marks missing HR as `Unavailable` rather than `Normal`."*
