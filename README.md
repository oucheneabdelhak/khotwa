# خطوة · Khatwa

**Small steps, kept honestly.**

Khatwa is a private, local-first life tracker built around a simple evening habit: score the day, decide what happens to anything unfinished, and carry only what still matters into tomorrow. Yearly anchors give those daily steps a direction, and the dashboard shows how the days, weeks, months and year are actually going.

It is a single-user local web app: a Python standard-library server serves an offline vanilla HTML/CSS/JS interface. No accounts, cloud services, telemetry, CDNs, build step or third-party Python packages are involved.

---

## Quick start

### Debian / Ubuntu / Linux

Python 3.10 or newer is required. On a fresh Debian or Ubuntu install:

```bash
sudo apt update
sudo apt install -y python3
```

No `pip install` step is needed. From the project folder, launch it directly:

```bash
cd "tracking app"
./app.py
```

`python3 app.py` works too. Khatwa prints its local URL and opens `http://127.0.0.1:8765/` in your default browser. Press `Ctrl+C` in the terminal to stop it. To start without opening a browser:

```bash
./app.py --no-browser
```

### macOS

Python 3 from [python.org](https://www.python.org/downloads/) or Xcode Command Line Tools works. Check with `python3 --version`, then:

```bash
cd "/path/to/tracking app"
./app.py
```

If the executable bit was lost (for example after copying from a zip), run `chmod +x app.py` once, or use `python3 app.py`.

If `python3` prompts you to install developer tools, run `xcode-select --install` first. No Homebrew or pip packages are required.

### Windows

Install Python 3 from [python.org](https://www.python.org/downloads/) and tick **“Add python.exe to PATH”** during setup. Open PowerShell or Command Prompt in the project folder:

```powershell
cd "C:\path\to\tracking app"
py app.py
```

`python app.py` also works if `python` points to Python 3. If the command is not recognised, try `py -3 app.py`. On first launch, Windows Defender Firewall may ask about Python; Khatwa listens on `127.0.0.1` only, so local access is enough.

---

## What it does

### Today — the day's small steps

- Add a goal in one line; quickly link it to one or more yearly anchors.
- Complete or reopen a goal with the circle/checkbox.
- Edit a title/links inline, or delete an active goal.
- Move between days with the date arrows or date picker, and export the day as Markdown.
- See live progress, carried-in badges, and the year's anchors linked today.
- Press `N` to jump to the quick-add field.

### End-of-Day Review — the nightly ritual

Open a day's review and work through three steps:

1. **Reflect** — choose an end-of-day score from `1` (Rough) to `5` (Great), then write wins, blockers and notes. Drafts save automatically.
2. **Roll over** — resolve unfinished goals one at a time:
   - **Complete now** marks it done.
   - **Carry to tomorrow** creates a copy on the next day (with `carry_count + 1`, its links and its carry history).
   - **Drop / archive** closes it; an optional reason can be recorded.
3. **Seed tomorrow** — add a goal or two directly to tomorrow's list before closing the day.

Finishing requires a score and zero unresolved goals. Once complete, the day is marked closed, but the reflection can still be edited; saving later changes keeps it closed. Adding a new goal to a closed day, or carrying a goal into a closed day, reopens that day's review so nothing silently falls through the cracks.

Keyboard: `1`–`5` sets the score, `0` clears it (before closing), and `Esc` cancels the drop panel.

### Yearly Anchors — direction, not a scorecard

For each year, keep a short list of directions (for example *Move my body five times a week* or *Ship one meaningful project*). Each anchor can have a theme/category, target metric, description, tags and a status.

- Create, edit, complete, reopen, archive and restore anchors.
- Filter by `Current`, `Active`, `Completed` or `Archived`, by tag, or search title/description/tags.
- See linked daily goals, linked days, completion, carried/dropped counts and the last linked date.
- Change the year with the arrows, picker or “This year” button.

Completing or archiving an anchor never deletes it or its linked history. Daily goals can still link to archived anchors.

### Dashboard — the honest picture

Choose a `Day`, `Week`, `Month` or `Year` horizon, anchored on any date.

- **KPI cards** — completion, average score, review streak and rollover rate.
- **Completion at every horizon** — the same daily goals seen through day, week, month and year windows.
- **Logging rhythm** — reviews closed, active days, goals per active day and current/longest review streak.
- **Trajectory chart** — monthly completion bars and average score line (or daily detail for shorter horizons).
- **Scores & correlation** — score distribution, low/high/average and a Pearson correlation between score and completion when enough paired days exist.
- **Friction** — completed/carried/dropped/open breakdown, carry statistics and the most-carried goals all-time (flagged “Stalled” when still active and carried at least twice).
- **Alignment** — how many goal instances are linked to anchors, plus breakdowns by yearly anchor and theme.
- **Year heatmap** — every day of the year in `Activity`, `Completion` or `Score` mode; click a day to open its plan.
- **Reflections** — searchable, score-filterable list of the year's reflections, with day, month and year Markdown exports.

“Rollover rate” is `carried / (completed + carried + dropped)`. “Completion” is `completed / all goal instances`. A review streak requires consecutive closed reviews and stays alive if today or yesterday is closed.

---

## Command-line options

```text
./app.py [--host HOST] [--port PORT] [--data-dir DIR]
         [--no-browser] [--verbose] [--version]
```

| Option | Meaning |
| --- | --- |
| `--host` | Interface to bind. Default `127.0.0.1` (local only). |
| `--port` | Preferred port. Default `8765`; if busy, tries the next 24 ports and prints the actual URL. Use `--port 0` for an OS-assigned port. |
| `--data-dir` | Folder for JSON data. Default `./data` next to `app.py`. Also configurable with `KHATWA_DATA_DIR`. |
| `--no-browser` | Do not open the default browser on startup. |
| `--verbose` | Log HTTP requests to stderr. |
| `--version` | Print the version and exit. |

Examples:

```bash
./app.py --port 9000
./app.py --data-dir "/path/to/my-khatwa-data"
./app.py --no-browser --port 8790 --verbose
```

Binding to a non-loopback address (for example `--host 0.0.0.0`) prints a warning. Khatwa has no login or authentication, so only do that on a network you trust.

---

## Your data

Everything lives in one folder, by default `./data`:

```text
data/
├── yearly_goals.json          all yearly anchors
├── days/
│   └── YYYY-MM-DD.json        one file per day with goals and review
├── backups/
│   └── YYYY-MM-DD/
│       ├── yearly_goals.json  first snapshot of that path that day
│       └── days/YYYY-MM-DD.json
└── corrupt/                   quarantined unreadable files
```

- **Atomic writes** — every JSON save writes a temporary file in the same folder, flushes/fsyncs it, then renames it over the old file. A crash cannot leave a half-written live file.
- **Daily backups** — before a file is first changed on a local calendar day, its previous version is copied into `data/backups/<local-date>/`. Further changes that day leave that start-of-day snapshot alone.
- **Corruption recovery** — if a JSON file becomes unreadable or the wrong shape, Khatwa copies it to `data/corrupt/`, then loads the newest valid backup and restores the live file. If no valid backup exists, it starts a fresh empty record. A dismissible storage banner in the UI explains what happened.
- **Empty files are pruned** — a day file with no goals, review text, score or closed review is removed automatically. Its backup remains.
- **Manual backup** — stop the app and copy the whole `data` folder. You can also back it up while running; each individual JSON file is replaced atomically, though a folder copy may combine files from slightly different moments.
- **Reset** — stop the app, move or delete the `data` folder, then start again for a completely empty notebook. Day keys are local calendar dates (`YYYY-MM-DD`).

Khatwa starts with no anchors, goals or sample content: the first run creates only empty storage. Add your own yearly anchors and daily goals from the interface.

There is no built-in encryption: JSON files are plain text on your computer. Use full-disk encryption or your operating system's file permissions if you need that protection.

---

## Markdown export

The **Day digest** links, dashboard export buttons and review card download Markdown files such as `khatwa-digest-day-2027-01-01.md`, `khatwa-digest-month-2027-01.md` and `khatwa-digest-year-2027.md`.

- Day: overview, goal table with anchor links, feedback/carry status, reflection and score.
- Month: totals, rates, affected year anchors, daily log and rollover watch.
- Year: totals, streak, anchors table, month-by-month table, recent reflections and rollover watch.

Exports are generated from the current local JSON data; they do not include backups or modify anything.

---

## HTTP API

The browser UI uses this local JSON API. All responses are enveloped:

- Success: `{"ok": true, "data": ..., "warnings": [...]}` (creation endpoints return HTTP `201`).
- Failure: `{"ok": false, "error": "message", "code": "...", "warnings": [...], "details": ...}`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/meta` | App version, today's local date, data folder and score range. |
| `GET` | `/api/yearly?year=YYYY` | List anchors (all years if omitted) with linked-goal stats. |
| `POST` | `/api/yearly` | Create an anchor (`year` and `title` required). |
| `GET` | `/api/yearly/<id>` | Read one anchor. |
| `PUT`, `PATCH` | `/api/yearly/<id>` | Update fields/status (partial updates allowed). |
| `POST` | `/api/yearly/<id>/archive` | Archive an anchor. |
| `GET` | `/api/day/<date>` | Read a day; includes `exists` and `tomorrow`. |
| `POST` | `/api/day/<date>/goals` | Add a goal (`title`, optional `linked_yearly_ids`). |
| `PUT`, `PATCH` | `/api/day/<date>/goals/<id>` | Edit title/links or toggle `completed`. |
| `DELETE` | `/api/day/<date>/goals/<id>` | Delete a goal. |
| `PUT`, `POST`, `PATCH` | `/api/day/<date>/review` | Save score/wins/blockers/notes without closing the day. |
| `POST` | `/api/day/<date>/finalize` | Validate and close the review, optionally saving the review body. |
| `POST` | `/api/day/<date>/rollover` | Resolve one pending goal: `{"goal_id", "action": "complete"|"carry"|"drop", "reason"?}`. |
| `GET` | `/api/analytics?date=YYYY-MM-DD&horizon=day|week|month|year` | Multi-horizon analytics (defaults: today, `year`). |
| `GET` | `/api/export?scope=day|month|year&key=...` | Markdown download as an attachment. |

Examples:

```bash
curl -s http://127.0.0.1:8765/api/meta
curl -s -X POST http://127.0.0.1:8765/api/day/2027-01-01/goals \
  -H 'Content-Type: application/json' \
  -d '{"title": "Take a short walk"}'
curl -s "http://127.0.0.1:8765/api/analytics?date=2027-01-01&horizon=month"
curl -OJ "http://127.0.0.1:8765/api/export?scope=day&key=2027-01-01"
```

Validation errors return `400`, missing records `404`, and conflicts such as finalizing with unfinished goals or resolving an already-resolved goal return `409`. Request bodies are limited to 2 MB. Unknown non-API paths serve the single-page shell; unknown API paths return JSON `404`.

---

## Project layout

```text
.
├── app.py                  CLI, startup banner, browser launch, port retry
├── khatwa/
│   ├── __init__.py         version
│   ├── domain.py           validation, normalisation, date helpers, errors
│   ├── storage.py          atomic JSON, backups, corruption recovery
│   ├── service.py          anchors, daily goals, rollover, reviews, exports
│   ├── analytics.py        KPIs, streaks, series, alignment, heatmap, reflections
│   ├── digest.py           Markdown day/month/year digests
│   └── server.py           ThreadingHTTPServer, static files, JSON API
├── static/
│   ├── index.html          app shell and inline SVG icon sprite
│   ├── styles.css          responsive design system and components
│   ├── favicon.svg         brand mark
│   └── js/
│       ├── app.js          boot, hash router, warnings, shell chrome
│       ├── util.js         API client, dates, formatting, modal, toast
│       ├── charts.js       SVG charts, progress ring, meters, tooltips
│       └── views/
│           ├── today.js
│           ├── review.js
│           ├── anchors.js
│           └── dashboard.js
├── tests/
│   └── test_khatwa.py      unit, service, storage, analytics, export and HTTP tests
└── README.md
```

Routes in the single-page app:

- `#/today/YYYY-MM-DD`
- `#/review/YYYY-MM-DD`
- `#/anchors/YYYY`
- `#/dashboard/day|week|month|year/YYYY-MM-DD`

---

## Tests and checks

From the project folder:

```bash
python3 -m py_compile app.py khatwa/*.py
python3 -m unittest discover -s tests -v
```

The test suite uses only the standard library and temporary data folders. It covers empty-store initialisation, atomic writes and per-day backups, corruption recovery and quarantine, anchor CRUD and validation, daily goal linking and deletion, the complete/reopen/carry/drop rollover rules, review finalisation and reopening, analytics definitions and horizons, Markdown exports, HTTP envelopes/security headers/path traversal, corruption warnings over HTTP, and concurrent goal creation.

---

## Browser support and notes

- Designed for current Firefox, Chrome, Edge and Safari with ES modules enabled. No build step or transpiler is used.
- All interface assets are served locally; after the page loads, no internet connection is needed.
- The layout is responsive down to phone widths and respects `prefers-reduced-motion`.
- Dates are local calendar days. Changing the computer's clock or timezone can change which day is “today”, but does not rewrite existing day files.
- The server is single-user and local; do not expose it to the public internet.
- If port `8765` is busy, check the banner for the actual URL or pass `--port`.
- To stop the app, press `Ctrl+C` in the terminal where it is running.
