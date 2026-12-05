# HackBites 4.0 — Phase-by-Phase Presentation & 24-Hour Pacing Playbook

> **Rule Check First:** Verify the HackBites 4.0 Rule Book on pre-built code vs. starting from scratch during the 24-hour clock. Most hackathons allow open-source frameworks, public datasets (OpenStreetMap, Open-Meteo), and architecture planning ahead of time, while requiring implementation commits to happen during the 24 hours. Always be truthful about what was planned vs. built during the event.

---

## Judging Structure Overview (From HackBites 4.0 Slide 7)

| Round | Who | Focus | Marks | Strict Time |
| :--- | :--- | :--- | ---: | :--- |
| **Round 1: Idea** | All Teams | Problem, solution, tech stack & 24-hour plan *(no code needed)* | **50** | **3 min pitch + 2 min Q&A** |
| **Round 2: Prototype** | All Teams | Live demo of what works + plan to finish | **50** | **5 min demo + 2 min Q&A** |
| **Finals Stage A: Final Demo** | Top 50 *(fresh start at 0)* | Finished product working live | **100** | **5 min demo + 3 min Q&A** |
| **Finals Stage B: Final Pitch** | Top 10 | Pitch to the full jury panel | **50** | **7 min pitch + 5 min Q&A** |

---

## Round 1: Idea Pitch (3 + 2 min · 50 Marks)

**What Judges Expect:**
- A sharp, urgent problem with a named vulnerable user (not "everyone").
- Proof that you didn't just copy an existing app.
- Clean tech stack + realistic 24-hour execution plan.
- **Do NOT show a finished Android APK or full multi-city dashboard here.** Round 1 explicitly says *"No code needed"*—showing a completely polished product at Hour 1 triggers suspicion instead of higher marks.

### 3-Minute Script
- **0:00–0:45 (Problem & Gap):**
  - *"Existing shade-routing tools like ASU Cool Routes and CoCo optimize for a healthy 30-year-old with a smartphone. They fail three groups: (1) elderly/chronic patients on beta-blockers or diuretics that impair sweating and vasodilation, (2) situations where even the shadiest direct route causes heat exhaustion, and (3) seniors and outdoor workers on ₹900 2G feature phones."*
- **0:45–1:45 (Solution — "Thermal-Battery Routing"):**
  - Explain the 3 pillars: **Medication-Aware `T_core` Budget** (Health), **Mandatory 5-Min Cooling Pitstops** at AC pharmacies/water kiosks + **Thermal Desert** city ROI (Sustainability), and **≤160-char 2G SMS + PHC Surge Alerts** (Connectivity).
- **1:45–2:30 (Tech Stack & Architecture):**
  - Show your clean architecture diagram: `OSMnx + NetworkX` (pre-cached street graphs so routing never fails on venue Wi-Fi), `Open-Meteo + Astral` solar geometry, `FastAPI + SQLite`, `React + MapLibre GL JS`, wrapped in `Capacitor` for Android.
- **2:30–3:00 (24-Hour Milestone Plan):**
  - **Hours 0–6:** Pre-cache Bengaluru Jayanagar/Lalbagh walkable graph + cooling POIs & solar shade scoring.
  - **Hours 6–12:** Build medication thermoregulation proxy + 2-tree Dijkstra pitstop solver + `≤160`-char SMS compiler.
  - **Hours 12–18:** Build React + MapLibre UI, `T_core` curve, and 2G SMS/PHC dashboard.
  - **Hours 18–24:** Add live dual-walker animation, crowdsourced closed-pitstop rerouting, 2nd city (Ahmedabad 43°C), cloud deploy & Android APK.

---

## Round 2: Prototype Check (5 + 2 min · 50 Marks)

**What Judges Expect (~Mid-Hackathon):**
- Proof that your core algorithm actually runs on real data (not static mockups).
- Honest visibility into what is done vs. what you are building in the remaining hours.

### What to Demo in Round 2 (Keep Scope Focused & Credible)
1. **Show the Core Engine Working Live (3 min):**
   - Pick **Jayanagar Metro → BMTC Hospital** in Bengaluru.
   - Show **Healthy Adult (25 yrs)** → `Direct Shaded Path Safe (37.4°C)`.
   - Toggle **Elderly Cardiac Patient (68 yrs)** (Beta-Blockers + Diuretics) → show the unmitigated route breaching `38.1°C` at the `!` marker, the emerald route snapping to **Eye Care Clinic**, the `T_core` Recharts dip, and the live `117/160`-char **2G SMS** text.
2. **Briefly Show Your Pre-Cached Data & Latency (1 min):**
   - Mention the pre-cached Bengaluru graph (`5,884` nodes, `17,186` edges, `347` snapped cooling pitstops) and show response speed (`~300 ms`).
3. **State Your Remaining-Hours Plan Clearly (1 min):**
   - *"Our core pitstop solver and SMS compiler are live. Before Stage A finals, we are building four finishing upgrades: (1) animated dual-walker simulation with voice/haptic alerts, (2) crowdsourced 'Closed/Water Empty' pitstop blacklisting in SQLite, (3) HR/symptom recalibration + Pregnancy profile, and (4) scaling to Ahmedabad's 43°C Heat Action Plan zone + packaging an installable Android APK."*

---

## Finals Stage A: Final Demo (5 + 3 min · 100 Marks — Fresh Start at Zero!)

**What Judges Expect:**
- Stage A carries **two-thirds of your final score (100/150)** and restarts at zero. Every advanced feature must work live without crashes.

### 5-Minute Live Demo Choreography
1. **0:00–1:30 — Live Comparative Walk Simulation:**
   - Start on **Jayanagar Metro → BMTC Hospital** (`Healthy 25yo` → `37.4°C SAFE`).
   - Switch to **Elderly Cardiac (68 yrs)** and click **Start Walk Simulation** (`5x` or `10x` speed) with **Voice/Haptics** on.
   - Let judges watch both walkers move in real time: the red walker flashes `BREACH!`, while the emerald walker pauses at **Eye Care Clinic** (`❄ Cooling 5m`), drops `T_core` on both map and chart, and arrives safely at `38.0°C`.
2. **1:30–2:30 — Clinical Depth + Real-World Resilience:**
   - Open **Pulse & Symptom Recalibration**: bump heart rate to `124 bpm` or check **Dizziness** / **Already Dehydrated** to show `safe_tcore_c` tighten dynamically (`37.9°C`).
   - Open **Steps → Report Closed / Dry (Reroute)**: click it live so **Eye Care Clinic** turns grey on the map and the solver immediately snaps to the next working AC clinic/pharmacy!
3. **2:30–3:45 — Connectivity, Thermal Desert & City Planner ROI:**
   - Open **2G SMS** (`117/160` chars, `*99*4328#` USSD, **Open Phone SMS App** button).
   - Switch to **South End Circle → BTM Thermal Corridor** → triggers **THERMAL DESERT** → open **PHC Surge & ROI** tab showing the `114`-byte alert persisted in SQLite, live webhook dispatch, and top unshaded 100 m blocks (`Outer Ring Road`: 5% shade → `-0.55°C` tree/kiosk ROI).
4. **3:45–5:00 — Multi-City Scalability & Native Android APK:**
   - Switch **Heatwave City Zone → Ahmedabad (43.4°C)** to show multi-city portability (`2,292` nodes, `95` pitstops).
   - Hold up your Android phone running **ThermalRoute-debug.apk** over 4G connected to `https://thermal-battery-router.onrender.com` (tap **My GPS** or **Start Walk** on the phone).

---

## Finals Stage B: Final Jury Pitch (7 + 5 min · 50 Marks — Top 10 Only)

**What the Full Jury Evaluates:**
- Not just "does the code run?" (Stage A already proved that). Stage B decides the podium based on **real-world viability, technical rigor, honesty, and ecosystem impact**.

### 7-Minute Structure
1. **0:00–1:15 — The Human Hook:** Story of a 68-year-old hypertension patient on beta-blockers + diuretics walking 1.6 km to an OPD in a 40°C Indian heatwave with a basic feature phone.
2. **1:15–2:30 — Why Existing Solutions Fail (Competitive Moat):** Cite **ASU Cool Routes**, **CoCo**, and **CoolPaths** directly and contrast their 3 blind spots against your 3 innovations.
3. **2:30–4:00 — Crisp Live Proof (90-second "Best Of" Demo):** Run **Healthy → Elderly Cardiac → Start Walk → Closed Pitstop Reroute → 2G SMS** seamlessly (pre-wake Render at `/api/health` 2 min before going on stage, and keep `./start.sh` open locally as offline backup!).
4. **4:00–5:45 — Technical & Clinical Rigor:**
   - Explain the two-tree Dijkstra pitstop solver (`< 350 ms` uncached, `< 2 ms` LRU cached), SQLite telemetry, and **be upfront** that `T_core` is a CDC-grounded physiological proxy ready for ISO 7933 calibration with clinical partners.
5. **5:45–7:00 — Deployment, Cost & Municipal Impact:**
   - ₹0 open data stack (`OSMnx` + `Open-Meteo` + `OpenFreeMap` + `Render`), multi-city rollout (Bengaluru + Ahmedabad live), USSD/SMS reach for non-smartphone citizens, and BBMP/AMC tree-planting ROI for city planners.

---

## Pre-Stage Checklist (10 Minutes Before Any Round)
- [ ] Wake cloud backend: open `https://thermal-battery-router.onrender.com/api/health` (avoids 45s Render free-tier cold start).
- [ ] Keep `./start.sh` running locally on laptop (`http://127.0.0.1:5173/`) as instant zero-Wi-Fi fallback.
- [ ] Restore any blacklisted pitstops (`Steps → Reset`) before starting your demo so **Eye Care Clinic** is clean for the first toggle.
- [ ] Set a visible 3m / 5m / 7m timer—**timing is strict** per the rule book.
