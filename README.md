# Steady

A local task and reflection workspace with ADHD-informed interaction design. Users break work into steps, save a daily plan, run focus sessions, leave a note for their next return, and reflect on their day. Optional Chrome tracking adds domain-level observations. The application does not diagnose ADHD or infer attention from browsing.

**Current tracking:** Chrome companion connection, foreground-domain activity logs, and task time goals verified against uploaded browser observations are implemented. Unit and real PostgreSQL/MongoDB integration tests pass; real Chrome UI acceptance remains to be completed. See [browser tracking and verification](docs/browser-tracking.md).

## Start the application

Requirements: Node.js 22 or later for the setup helper, Docker Desktop with a working engine, and Chrome 120 or later for the optional extension. Initial container builds require internet access.

Run these commands from this `steady` folder:

```sh
node scripts/setup.mjs
docker compose up --build -d
docker compose ps
```

Open **http://localhost:3000**, select **Create an account**, and register with your own email, password and time zone. No account or activity data is preloaded. Email is a login identifier; this demonstration does not send email.

The setup helper generates local database passwords in `.env`. Keep this file private. Containers retain data in named volumes when stopped.

```sh
docker compose logs --tail=100 app
docker compose down
```

The second command stops the application while keeping database data. Do not add `--volumes` unless you intentionally want to erase the databases. Do not share the database volumes or `.env` in a submission archive.

If Docker is unavailable, install or repair Docker Desktop and start its engine before continuing. A static web server cannot replace this backend. The old `steady-demo` sibling folder is a separate illustrative prototype.

## Connect Chrome and verify time

1. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select this project's `extension` directory. If already installed, **Reload** it and approve any updated permissions.
2. Reload **http://localhost:3000** and sign in. Click **Connect & enable tracking** in the connection banner. The extension reconnects automatically on future visits; pause remains respected.
3. Add a task with **25 target minutes** and **required domains**, for example `leetcode.com`.
4. Start its focus session and work on those sites. Only active foreground time on the required domains counts. Other sites, idle time, pauses, and unknown gaps earn no credit.
5. Use **Activity log** to see timestamped browsing and task progress. End the session, then mark the task complete when it reaches **25:00 verified**. Early completion is rejected by the backend.

The browser extension is necessary to observe other tabs. It logs domain names and timestamps, not page contents or full URLs. Updates normally arrive within 30 seconds, followed by the dashboard's 15-second refresh. Manual timers remain available for tasks without required domains. [Setup, limits, privacy, and testing details](docs/browser-tracking.md).

## What is included

- Email/password authentication, logout, cookie sessions and request protection.
- Projects, tasks, one level of subtasks, status history and version conflict checks.
- Immutable daily-plan revisions with copied time estimates.
- Focus sessions with pause/resume, retry-safe starts and recorded work segments.
- Resume notes and optional focus/stress/energy check-ins.
- Domain/category event ingestion with explicit consent, offline retry, upload deduplication, and retention.
- Required-domain task goals, verified progress across sessions, server-enforced completion, and a paginated activity timeline.
- Daily/hourly activity, domain totals, tab transitions, recorded focus time, check-in extrema and original-plan completion.
- Data export, browser-record deletion, device revocation, quiet overview and reduced motion.

## Project map

| Folder/file | Responsibility |
|---|---|
| `web/` | Dashboard: HTML, CSS and browser JavaScript; calls the API |
| `api/src/server.js` | HTTP routes, authentication, ownership checks and workflow rules |
| `api/src/db.js` | Database connections, transactions and outbox delivery |
| `api/src/metrics.js` | Time-zone boundaries and interval-based calculations |
| `api/src/security.js` | Password hashing and token generation |
| `db/001_schema.sql` | Relational tables, keys, constraints, indexes and triggers |
| `extension/` | Opt-in Chrome observation and pairing popup |
| `api/test/` | Unit and real-service integration tests |
| `compose.yaml` | Runs PostgreSQL, MongoDB and application containers together |
| `docs/` | Database model, API, privacy, demonstration and verification notes |

## Test commands

Without databases:

```sh
cd api
npm ci --ignore-scripts
npm test
```

With the Compose services healthy, from the project root:

```sh
docker compose exec app npm run test:integration
```

Integration tests create two test accounts and task records in the running database. Use a demonstration instance. They verify account isolation, CSRF rejection, concurrent/retried focus starts, consent enforcement, event deduplication, report totals, deletion and revocation.

## Documentation

Start here: [Complete beginner’s handbook, DBMS purpose assessment and recommended improvements](docs/BEGINNERS_HANDBOOK.md). It explains the project from zero, with examples, setup help, viva answers and official references.

- [Easy explanation, architecture and demonstration](docs/guide.md)
- [Database justification, Chen & Crow's-foot ER diagrams, and calculations](docs/database.md)
- [Chen ER diagram (vector SVG)](docs/er-diagram-chen.svg)
- [API and privacy contract](docs/api-and-privacy.md)
- [Implemented scope and verification status](docs/implementation-status.md)

Earlier research papers and 26-table diagrams describe a larger proposed system. This implementation follows the subsequently approved core scope. Do not present planned baseline detection, clinical outcomes or unperformed experiments as implemented results.
