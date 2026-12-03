# Steady — The Super-Easy Beginner’s Guide

Welcome! If you are totally new to web apps, Chrome extensions, or databases, this guide explains **every single feature** of Steady, **what tech makes it run**, and **why we picked two different kinds of databases** — all in plain, everyday English.

---

## 1. What Is Steady? (30-Second Intro)

Most to-do apps are like sticky notes: you write *"Study Databases"*, get distracted by YouTube, come back an hour later, forget where you stopped, and feel guilty looking at an unchecked box.

**Steady** is a calm, ADHD-friendly local study workspace that solves that problem by putting four tools in one place:

1. **A gentle planner & task board** that lets you break scary tasks into tiny steps and leave yourself *"Here is where I paused"* notes.
2. **A smart focus timer** that counts real, active focus time — and can even verify with Chrome that you actually spent 25 minutes on your required study websites.
3. **A distraction guardrail** that blocks websites you ban in Chrome and pops up a calm caution screen before you fall down a rabbit hole.
4. **A personal insights coach (ML Analysis)** that looks at your own study sessions, browsing logs, and mood check-ins to show when you focus best and what triggers tab-switching drift.

> **Important note:** Everything runs locally on your own computer inside Docker containers. Steady gives helpful study patterns — it does **not** make medical diagnoses.

---

## 2. How All the Pieces Connect

Think of Steady like a small cafe team working together behind the counter:

```mermaid
flowchart LR
    U["You in Chrome Browser (localhost:3000)"] --> UI["Steady Web App (HTML + CSS + JS)"]
    EXT["Chrome Extension (Background Tracker & Banned-Site Guard)"] --> API["Backend Server (Node.js + Express API)"]
    UI --> API
    API --> PG["PostgreSQL (Strict Relational Database - 20 Tables)"]
    API --> MG["MongoDB (Fast Activity Diary - 2 Collections)"]
```

- **Web App (`web/`)**: What you see and click on (`http://localhost:3000`).
- **Chrome Extension (`extension/`)**: A tiny optional helper in your browser toolbar that notes which website domain you have open and blocks banned websites.
- **Backend Server (`api/`)**: The traffic cop. It checks passwords, validates every button click, does math/ML, and talks to both databases.
- **PostgreSQL (`db/`)**: Your strict filing cabinet for accounts, tasks, timers, plans, and rules.
- **MongoDB**: Your fast timeline diary for thousands of tiny browser-activity slices.

---

## 3. All Features of Steady (Screen by Screen)

### A. Sign Up, Theme & Comfort Controls
- **Private Local Account**: Create an account with your name, email, timezone, and a strong password (`10–128` characters). Passwords are never stored as plain text — they use salted `scrypt` cryptography.
- **Light & Dark Mode (`☀ Light` / `☾ Dark`)**: Switch themes anytime from the top bar.
- **Calm Top Controls & `⌘K` / `Ctrl+K` Command Palette**: Jump to any screen, create a task, toggle Light/Dark mode, or launch the 30-second breather using just your keyboard (`⌘K` on Mac, `Ctrl+K` on Windows/Linux).
- **1-Click Sample Study Week**: New to the app and want to see charts right away? Click **`Load sample study week`** in **Preferences** (or inside **ML analysis**) to populate sample tasks across 2 projects, focus blocks, check-ins, and 4 days of local browsing logs immediately.

---

### B. Overview (Your Home Screen)
- **Today at a Glance**: Shows planned vs. completed tasks, focus time logged today, and your active workspace rhythm without nagging red badges.
- **Daily Mood Check-in (`Focus`, `Stress`, `Energy` 1–5 + Note)**: Log how your brain feels in 5 seconds. Shows `"Latest today: ..."` right on Overview so you know what you already logged.
- **Quick Capture**: Type a task name and hit Enter before you forget it.
- **Collapsible Browser Companion Banner**: If you aren’t using the Chrome extension right now, click **`Hide`** on `Overview` or `My tasks` to tuck the setup box into a clean one-line reminder (`Show setup` brings it back anytime).

---

### C. My Tasks (List View & Kanban Board)
- **Projects & Clickable Filter Cards**: Group tasks under projects (for example *Systems & Databases*), and click any project card to filter your tasks to just that project.
- **Statuses That Match Real Life**: `Planned`, `In progress`, `Postponed`, `Completed`, or `Abandoned` (when you honestly decide to drop something instead of carrying it around forever).
- **Required Domains & Target Minutes**: Want Steady to *prove* you spent **25 minutes** on `postgresql.org` or `docs.python.org`? Add those domains to the task’s **Required domains** field!
- **One-Click `"3 steps"` Starter Breakdown**: Staring at a huge task and frozen? Click **`3 steps`** and Steady automatically splits it into 3 tiny starter sub-steps (`Define goal & gather materials`, `Work through core steps`, `Review & wrap up`).
- **List View vs. Kanban Board View**:
  - Toggle between a clean list and columns (`Planned`, `In Progress`, `Postponed`, `Done`).
  - **Checkable Inline Subtasks on the Board**: Tick off sub-steps right on a Kanban card! When all steps are checked, you get a **`"All steps done!"`** badge and a friendly nudge toast to mark the main task complete.
- **Combined Edit Modal + Resume Note**: Clicking **`Edit`** lets you update the title, project, estimate, due date, required websites, **and** save your `"Where I left off"` resume note in one click (**`Save task`**).

---

### D. Daily Plan
- **Realism Check with Live Capacity Meter**: As you tick tasks for today’s plan, Steady calculates `"X tasks selected · Y min planned"` live so you notice if you accidentally stuffed 9 hours of work into one afternoon.
- **Frozen Plan Revisions (`Save today’s plan` / `Save revision N`)**: Every time you save a plan, Steady freezes that snapshot (`frozen_at`) in PostgreSQL. If you edit a task’s estimate later that evening, your original saved morning plan stays honest and unchanged.
- **Empty-Plan Guard**: Prevents accidentally overwriting your plan with zero selected tasks.

---

### E. Focus Space (Your Deep-Work Room)
- **Live Browser Tab Countdown**: While focusing, your browser tab itself counts down (`24:59 · Task Name — Steady`) so you can glance at your time from any tab.
- **Gentle Completion Chime**: Plays a soft two-note Web Audio chime right inside your browser when a session target finishes (no external audio files needed).
- **Verified Goal Enforcement (The 25-Minute Checker)**:
  - If a task requires specific domains (like `postgresql.org` for `25 min`), Steady checks actual active Chrome foreground intervals matching that website (exact host or subdomains).
  - Idle time, paused breaks, time spent on the wrong websites, future timestamps, and duplicate network retries **do not** count toward verified completion! You can only mark a domain-goal task complete once verified active time reaches the target.
- **Active-Session Switch Guard**: Already have a focus timer running and click Play on a different task in `My tasks`? Steady gently warns you to finish or pause your active block first so two timers never collide.
- **Mindful Pause & Quick Resume Chips**: Clicking **`Pause`** stops the work segment immediately (so breaks don’t inflate work time), highlights the **`Leave a note for your future self`** box, and gives 3 one-click starter chips (`+ Continue from the next section`, `+ Finish the last test case`, `+ Review & wrap up remaining step`).
- **Built-in ADHD Calm Tools**:
  - **Ambient Focus Sound**: Local Web Audio synthesizer with **`Off`**, **`Brown noise`**, **`Soft rain`**, and **`Calm drone`** plus a live volume slider.
  - **Thought Parking Lot**: Random distracting thought popped into your head? Type it in the box and click **`Park`** — it saves straight to `My tasks` without breaking your timer.
  - **`30s breather`**: Guided inhale/hold/exhale breathing pause inside a modal.
  - **`Zen mode`**: Hides sidebars and extra navigation so only your timer, soundscape, and next step remain on screen.

---

### F. Chrome Extension & Banned Websites Guardrail
- **Automatic Local Pairing**: Load the `extension/` folder once in Chrome (`chrome://extensions` → Load unpacked), visit `http://localhost:3000`, and click **`Connect & enable tracking`**.
- **Privacy-First Logging**:
  - Records **only domain names** (like `github.com`), tab switches, and `active`/`idle` time intervals.
  - **Never** records full URLs, search queries, page text, passwords, keystrokes, or Incognito tabs.
  - Queues safely if your backend is temporarily offline and stops immediately when you click Pause or Revoke (`consent_epoch`).
- **Banned Websites & Chrome Caution Page**:
  - Add any distracting domain or URL in **Preferences** — or use 1-click preset chips (`+ youtube.com`, `+ reddit.com`, `+ instagram.com`, `+ x.com`, `+ tiktok.com`).
  - Whenever you try to open a banned site (including subdomains) in Chrome, the extension intercepts it and opens Steady’s **`Caution · Banned website`** screen with 3 clear choices:
    1. **`Back to Steady workspace`**
    2. **`Close tab`**
    3. **`Proceed anyway (5-minute pause)`** (a mindful 5-minute temporary pass, and time on banned domains never counts toward verified task goals).

---

### G. My Insights & 14-Day Rhythm
- **24-Hour Live Timeline (`00`–`23`)**: Shows your focus segments layered alongside your active browser time across categories (`study`, `necessary`, `leisure`, `uncategorized`) without turning empty hours into fake "idle" time.
- **14-Day Rhythm Mosaic**: A visual 2-week consistency grid combining PostgreSQL focus minutes and MongoDB active browsing minutes across each day.

---

### H. ML Analysis (Your Personal Behavioral Coach)
No black-box cloud AI — Steady runs deterministic math directly on your own PostgreSQL + MongoDB history (`api/src/ml.js`):
- **Hyperactivity / Restlessness Index (0–100)**: Looks at tab switches per minute, rapid burst switching (`<15s` gaps), and active-to-idle fragmentation, explaining *why* your score moved and comparing it to your **own personal baseline** (`mean ± std` and `z-score`).
- **Inattentiveness / Drift Index (0–100)**: Looks at short dwell bouts (`<60s`), median session length, domain scatter (`domainEntropy`), and off-study ratios.
- **K-Means 15-Minute Window Clusters**: Groups your 15-minute study blocks into **`Sustained Focus`**, **`Mixed Rhythm`**, and **`High-Friction / Scattered`**.
- **Focus-Session Purity & Guardrails**: Cross-checks every PostgreSQL focus work segment against MongoDB browsing logs to show what % of your focus time stayed on-task vs. drifted, plus total exposure to your banned sites.
- **24-Hour Circadian Readiness Strip**: Color-codes hours `00`–`23` (peak green vs. steady vs. high-friction orange) so you see which local hours you actually study best.
- **Mood vs. Behavior Correlations (Pearson `r`)**: Connects your daily Stress, Energy, and Focus check-in ratings to your actual browser switch rate and focus bout duration.
- **Adaptive Focus Recommendation**: Suggests a realistic starting duration (like `"Start 15m focus"` on a high-drift day) with one click that loads the task directly into `Focus space`.

---

### I. Activity Log & Preferences (Full Control Over Your Data)
- **Activity Log**: Inspect the raw intervals stored in MongoDB, domain-by-domain.
- **Preferences**:
  - **`Quiet overview`** (hides overview stats when numbers feel overwhelming) and **`Reduce motion`** (calmer transitions).
  - **`Pair extension`** / **`Revoke access`** for browser tokens.
  - **`Export`** (download your complete JSON record).
  - **`Delete browser records`** (clears browsing history, resets verified tracking, and bumps `consent_epoch` so stale buffered extension uploads are rejected).
  - **`Delete account`** (permanently wipes your user graph across **every** PostgreSQL table and MongoDB collection).

---

## 4. Complete Tech Stack (What Every Tool Does)

You don’t need a complicated web framework to build a fast, rock-solid app. Here is every technology Steady uses:

| Layer | Technology / Package | Plain-English Job |
| :--- | :--- | :--- |
| **Frontend UI** | **HTML5, CSS3, Vanilla ES Module JS** (`web/index.html`, `styles.css`, `app.js`) | Draws every screen, Kanban board, modal, Light/Dark theme, command palette (`⌘K`), and generates ambient noise + chimes using the browser’s **Web Audio API**. Zero heavy frontend frameworks! |
| **Browser Companion** | **Chrome Extension Manifest V3** (`extension/`, Chrome `120+`, `storage`, `alarms`, `tabs`, `idle`) | Runs silently in Chrome, tracks active foreground domain durations, handles offline retries, syncs banned sites, and redirects distractions to `caution.html`. |
| **Backend API** | **Node.js 22+** (`node:22-alpine`) + **Express `^5.1.0`** | Handles login/signup, task/plan/timer routes, verified-goal math, and serves the web UI. |
| **Security & Validation** | **Helmet `^8.1.0`**, **express-rate-limit `^8.1.0`**, **Zod `^4.1.12`**, Node **`crypto`** | Adds strict HTTP security headers (CSP), stops brute-force spam, validates every incoming JSON body, hashes passwords (`scrypt`), and compares tokens safely (`timingSafeEqual`). |
| **Time & Analytics** | **Luxon `^3.7.2`** + custom stats/ML module (`api/src/ml.js`) | Handles tricky timezones and daylight-saving days accurately, plus K-Means clustering, Shannon domain entropy, z-scores, and Pearson `r` correlations. |
| **Relational DB** | **PostgreSQL 17** (`postgres:17-alpine`) via **`pg ^8.16.3`** | Stores strict, rule-enforced structured records across **20 tables** with triggers, constraints, views, and `btree_gist`. |
| **NoSQL DB** | **MongoDB 8.0** (`mongo:8.0`) via **`mongodb ^6.20.0`** | Stores fast, high-volume time-series browsing intervals (`activity_events`) and event mirrors (`task_event_mirror`) with automatic **30-day TTL** expiration. |
| **Packaging & Tests** | **Docker & Docker Compose** + Node built-in **`node --test`** + **PGlite `^0.5.17`** | Runs Postgres, MongoDB, and the Node API cleanly in isolated containers with one command, and tests SQL rules both in-memory (`PGlite`) and against real Docker DBs. |

---

## 5. Why We Used a Relational Database (PostgreSQL) — And Why We Also Used MongoDB

Beginners often ask: *"Why use two databases instead of just one?"*

Think of it using a simple everyday analogy:

- **PostgreSQL (Relational DB) = A Strict Bank Vault & Filing Cabinet.**
  Every folder has exact columns, IDs must match their owner, and an automated guard blocks impossible mistakes *before* anything is written.
- **MongoDB (NoSQL Document DB) = A Fast, Auto-Shredding Activity Diary.**
  Every few seconds Chrome scribbles down small JSON notes (*"active on `postgresql.org` from 10:00 to 10:05"*). It’s built for rapid logging and automatically shreds notes older than 30 days.

### What Goes Into PostgreSQL — And **Why** Relational Wins Here

Steady uses **20 PostgreSQL tables** (created across `db/001_schema.sql` through `db/005_banned_domains.sql`) whenever **strict rules, ownership, money-like all-or-nothing transactions, or complex relationships** matter:

1. **Accounts, Login Sessions & Security (`users`, `auth_sessions`, `user_preferences`, `devices`, `consent_events`, `auth_events`)**
   - **Why Relational:** User A must **never** be able to link their task or device to User B. PostgreSQL enforces **composite foreign keys** `(user_id, id)` across tables, lowercase email `CHECK` checks, banned-domain limits (`cardinality(banned_domains) <= 100`), and an append-only `consent_events` log so permission changes are auditable.
2. **Projects, Tasks, Subtasks & Audit History (`projects`, `tasks`, `task_checkpoints`, `task_events`, `task_statuses`, `task_event_types`)**
   - **Why Relational:** Tasks belong to projects and can have 1 level of subtasks (`parent_task_id`). A PostgreSQL trigger (`single_level_subtasks`) blocks infinitely deep sub-sub-subtasks, lookup tables enforce exact valid statuses (`planned`, `in_progress`, `postponed`, `completed`, `abandoned`), `tasks_domain_goal` ensures domain goals include an estimated duration, and append-only triggers protect `task_events` and `task_checkpoints` from silent deletion or rewriting.
3. **Frozen Daily Plans (`daily_plans`, `plan_tasks`)**
   - **Why Relational:** If you plan 60 minutes for Task A in the morning, then edit Task A at night, a normal app overwrites your morning history. In Steady, PostgreSQL triggers (`frozen_plan` and `frozen_members`) lock any plan revision that has `frozen_at` set — making old plans **impossible to rewrite in place**.
4. **Focus Timers & Non-Overlapping Work Segments (`focus_sessions`, `work_segments`)**
   - **Why Relational:**
     - **ACID Transactions:** Starting a focus timer creates the session, opens a work segment, logs a task event, and queues an outbox entry **together** — either all 4 succeed or all 4 roll back cleanly.
     - **Stopping Double-Click Bugs:** A partial unique index (`one_unfinished_session`) ensures a user can only have **one** active/paused session at a time, even if 200 requests hit the server simultaneously.
     - **Stopping Impossible Overlaps:** A PostgreSQL **`btree_gist` `EXCLUDE` constraint** (`work_segments_no_overlap`) guarantees two work segments for the same user can never overlap on the timeline.
5. **Mood Check-ins & Safe Sync Queue (`checkins`, `outbox_events`)**
   - **Why Relational:** `checkins` uses `CHECK` constraints (`BETWEEN 1 AND 5`) so invalid scores cannot sneak in. `outbox_events` implements the **Transactional Outbox pattern** — recording task updates reliably inside PostgreSQL first, then mirroring them cleanly to MongoDB (`task_event_mirror`) so an outage in one database never leaves your task history half-saved.

### What Goes Into MongoDB — And **Why** NoSQL Wins Here

Steady uses **2 MongoDB collections** (`activity_events` and `task_event_mirror`):

1. **`activity_events`**: Stores every browser activity interval (`start`, `end`, `state`, `domain`, `category`, `epoch`, `digest`) and tab switch (`type: "tab_switch"`).
2. **`task_event_mirror`**: Mirrors task lifecycle events from PostgreSQL’s `outbox_events` for unified timeline inspection.

**Why MongoDB fits this data better:**
- **High-Frequency Write Stream:** Every active Chrome user generates hundreds or thousands of tiny time slices per day without needing rigid multi-table joins on write.
- **Different Event Shapes in One Stream:** An `"interval"` event carries `start`/`end`/`domain`, while a `"tab_switch"` event is just a timestamp — MongoDB’s `$jsonSchema` (`oneOf`) validates both polymorphic shapes strictly in one collection.
- **Retry-Proof Deduplication:** Unique compound index `{ userId: 1, deviceId: 1, eventId: 1 }` drops accidental duplicate uploads when Chrome retries after spotty Wi-Fi.
- **Automatic 30-Day Privacy Cleanup:** A MongoDB **TTL Index** on `expiresAt` (`expireAfterSeconds: 0`) automatically purges old browsing intervals 30 days after capture with zero manual cleanup scripts.

---

### Quick Cheat-Sheet: Which Database Stores What?

| Data Type | Database | Why in One Sentence |
| :--- | :--- | :--- |
| **Users, passwords & login sessions** | **PostgreSQL** | Strict uniqueness, security rules, and cascading account deletion. |
| **Projects, tasks, subtasks & domain goals** | **PostgreSQL** | Structured relationships (`user_id` ownership), 1-level subtask guard, and goal constraints. |
| **Daily plans & revisions** | **PostgreSQL** | Database triggers freeze saved plans so future edits never rewrite history. |
| **Focus sessions & pause segments** | **PostgreSQL** | Prevents overlapping intervals (`EXCLUDE`) and duplicate active timers (`UNIQUE` partial index). |
| **Mood check-ins & consent ledger** | **PostgreSQL** | Strict 1–5 bounds checks and append-only consent audit history (`consent_epoch`). |
| **Browser time slices & tab switches** | **MongoDB** | Fast polymorphic JSON timeline writes, duplicate-safe keys, and auto 30-day TTL deletion. |
| **Task event mirror for timelines** | **MongoDB** | Synced reliably from PostgreSQL `outbox_events` so timeline reads stay fast. |

### How Both Databases Team Up (Polyglot Features)
Some of Steady’s coolest features **combine** both databases together at query time:
- **Verified 25-Minute Goals**: PostgreSQL holds your task’s `required_domains` and `focus_sessions`; verified browser slices come from MongoDB and merge idempotently into `focus_sessions.verified_ranges`.
- **Focus-Session Purity**: Intersects PostgreSQL `work_segments` timestamps with MongoDB `activity_events` to show how much of your timer was truly on-task vs. off-task or on banned sites.
- **Circadian Readiness & 14-Day Rhythm**: Combines PostgreSQL daily work segments with MongoDB hourly browsing switches and dwell durations.
- **Mood vs. Behavior Correlations**: Correlates PostgreSQL `checkins` (stress, focus, energy) against MongoDB restlessness features.

---

## 6. Quick Start (Run Steady Yourself in 3 Steps)

1. **Create `.env` & start the Docker stack** from the project root:
   ```bash
   node scripts/setup.mjs
   docker compose up --build -d
   ```
2. **Open Steady in Chrome**:
   - Visit **`http://localhost:3000`** and create your local account.
   - *(Tip: Click **`Load sample study week`** in **Preferences** or **ML analysis** to fill the dashboard with realistic practice data in 1 click!)*
3. **Optional — Turn on Chrome tracking & banned-site blocking**:
   - Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the **`extension/`** folder in this repo.
   - Reload `http://localhost:3000` and click **`Connect & enable tracking`**.
