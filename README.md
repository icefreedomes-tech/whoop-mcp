# whoop-ai-mcp

[![npm version](https://img.shields.io/npm/v/whoop-ai-mcp.svg)](https://www.npmjs.com/package/whoop-ai-mcp)
[![npm downloads](https://img.shields.io/npm/dw/whoop-ai-mcp.svg)](https://www.npmjs.com/package/whoop-ai-mcp)
[![GitHub stars](https://img.shields.io/github/stars/shashankswe2020-ux/whoop-mcp.svg)](https://github.com/shashankswe2020-ux/whoop-mcp/stargazers)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js 22.12+](https://img.shields.io/badge/node-22.12%2B-brightgreen.svg)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue.svg)](https://www.typescriptlang.org/)
[![MCP](https://img.shields.io/badge/MCP-compatible-purple.svg)](https://modelcontextprotocol.io/)

[![MCP Registry](https://img.shields.io/badge/MCP_Registry-published-green.svg)](https://registry.modelcontextprotocol.io/)

An [MCP (Model Context Protocol)](https://modelcontextprotocol.io/) server that connects AI assistants like Claude to your [WHOOP](https://www.whoop.com/) health and fitness data. Ask questions about your recovery, sleep, workouts, and more — all through natural conversation.

> 📦 **Published on the [MCP Registry](https://registry.modelcontextprotocol.io/)** as `io.github.shashankswe2020-ux/whoop` — discoverable by any MCP-compatible client.

## Features

> **0.7.0 — Trustworthy Personal Analytics:** Personal baselines, sleep debt,
> structured results, aggregate privacy and local diagnostics. See the
> [changelog](CHANGELOG.md#070---2026-09-10) and [release checklist](docs/plans/task-17-v070-trustworthy-personal-analytics.md).

- 🏋️ **20 health data tools:** recovery, sleep, workouts, cycles with steps, body measurements, profile, summaries, trends, comparisons, record lookups, today's snapshot, calendar, personal baselines, sleep debt, and a daily table of every metric with personal norms
- 📊 **4 MCP Resources** — ambient health context (latest recovery, sleep, cycle, profile) available without explicit tool calls
- 💬 **5 MCP Prompts** — guided conversation starters for common health queries
- 📅 **Rich natural date expressions** — use "last 7 days", "this week", "last 2 weeks", "last 3 months", "this quarter", "last year", "2026-05", and more
- 📈 **Built-in analytics** — weekly summaries, trend detection (linear regression), and period comparisons computed server-side
- **Personal analytics (0.7.0)** — personal baseline distributions and sleep deficits with sample counts, missing-data safeguards and bounded output
- **Structured results (0.7.0)** — output schemas and matching JSON-text results for all tools
- **Aggregate privacy (0.7.0)** — five allowlisted tools, no raw resources/prompts, and no caller override of the process policy
- **Local diagnostics (0.7.0)** — `doctor` checks configuration and token-file metadata without network or OAuth activity
- 🔐 **Secure OAuth2** — browser-based authentication with automatic token refresh
- 🔄 **Resilient** — automatic retry on rate limits, token refresh on expiry, auto-pagination, clear error messages
- 💾 **Secure token storage** — tokens stored at `~/.whoop-mcp/tokens.json` with `0600` permissions
- ⚡ **Zero config** — just add your WHOOP app credentials and go
- 📦 **Lightweight** — five runtime dependencies (`@modelcontextprotocol/sdk`, `zod`, `express`, `express-rate-limit`, `jose`)

## SOTA scan (WHOOP MCP packages on npm)

_Registry snapshot collected 2026-08-30. Versions and publish dates can change;
this is an ecosystem comparison, not a source-code security audit._

| Package | Latest | Published (UTC) | MCP Registry identity | Runtime deps | Notable signals |
|------|------:|-----------------|----------------------|-------------:|-----------------|
| **whoop-ai-mcp (this repo)** | **0.6.1** | 2026-08-07 | **✅ `io.github.shashankswe2020-ux/whoop`** | **2** | 14 tools, 4 resources, 5 prompts, analytics, HTTP + stdio, OAuth 2.1 connector |
| whoop-mcp-unofficial | 0.6.5 | 2026-08-29 | ✅ `io.github.davidmosiah/whoop-mcp` | 6 | 20+ tools, SQLite cache, privacy modes |
| mcp-server-whoop | 0.2.2 | 2026-07-17 | ✅ `io.github.Yadheedhya06/mcp-server-whoop` | 2 | Read-only/local-first, npm provenance, SBOM and security checks |
| @souravpn/whoop-mcp | 1.0.2 | 2026-05-27 | ✅ `io.github.souravpn/whoop-mcp` | 1 | Simple standalone server with OAuth setup |
| @nchemb/whoop-mcp | 0.2.0 | 2026-04-27 | — | 4 | Shared OAuth relay and local SQLite cache |
| whoop-mcp-server | 0.0.5 | 2026-03-13 | — | 2 | WHOOP Developer Platform API server |
| whoop-mcp | 0.1.2 | 2026-03-11 | — | 1 | Server built with the `xmcp` framework |
| @roebot0/whoop-mcp | 1.0.0 | 2026-04-06 | — | 3 | Axios-based server and separate auth command |
| @alacore/whoop-mcp-server | 1.0.1 | 2025-10-09 | — | 2 | API v2 integration; requires pnpm |

**Findings**

- MCP Registry discoverability is now table stakes: at least three alternatives also
  publish `mcpName` identities.
- The leading portability trade-off remains local-first/no-infrastructure
  operation versus richer remote hosting, caching, or relay features.
- Current best practice is to document security controls, test/verification
  commands, provenance or SBOM metadata, and the exact transport/auth model.
  This project provides the first two and supports both local stdio and
  authenticated Streamable HTTP; it does not claim to be a security audit.

**Published 0.6.1 strengths**

- 14 domain and analytical tools, 4 ambient resources, and 5 prompts in one
  standalone package.
- No database, relay service, or framework runtime dependency; only the MCP SDK
  and Zod are required.
- Published to npm and the official MCP Registry, with documented OAuth,
  token refresh, retries, caching, HTTP hardening, and Inspector verification.

The table above is the historical August 30 snapshot, so its 14-tool count is intentional.
Version 0.7.0 adds two tools; its scope and evidence are in the
[September feature scan](docs/ideas/sota-feature-scan-2026-09-10.md).

**Evidence and reproducibility:** package names, versions, publish dates,
dependency counts, descriptions, and `mcpName` values come from the npm Registry
search and package manifests. Feature notes were checked against each package's
published metadata/README where available. Re-run the scan with:

```bash
curl -s 'https://registry.npmjs.org/-/v1/search?text=whoop%20mcp&size=20'
```

## 🎥 Video Walkthrough

Watch a detailed walkthrough of setting up and using whoop-ai-mcp with Claude Desktop:

[![Watch the video](https://img.youtube.com/vi/2vwxEjctcWs/maxresdefault.jpg)](https://youtu.be/2vwxEjctcWs?si=ncIr0fmXT0MUarYL)

> Covers: creating a WHOOP Developer App, configuring Claude Desktop, OAuth authentication, and querying your health data through natural conversation.

## Prerequisites

1. A [WHOOP](https://www.whoop.com/) account with an active membership
2. A WHOOP Developer App — create one at [developer.whoop.com](https://developer.whoop.com)
   - Set the redirect URI to `http://localhost:3000/callback`
3. [Node.js](https://nodejs.org/) 22.12+, 24 or >=26 (matching the package engine and supported test runner).

## Get a WHOOP

Don't have a WHOOP yet? Here's how to get started:

- 🛒 **Buy a WHOOP on Amazon** — [WHOOP peak on Amazon](https://amzn.to/4st9B2r)
- 🔗 **Join WHOOP directly** — [whoop.com/membership](https://join.whoop.com/63E6C805)

## Quickstart (MCP Registry)

This server is published on the official [MCP Registry](https://registry.modelcontextprotocol.io/). MCP clients that support the registry can discover and install it automatically:

```
Server name: io.github.shashankswe2020-ux/whoop
```

You can also browse it via the registry API:

```bash
curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.shashankswe2020-ux/whoop"
```

## Quickstart (Claude Desktop)

Add this to your Claude Desktop configuration file:

**macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
**Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "whoop": {
      "command": "npx",
      "args": ["whoop-ai-mcp"],
      "env": {
        "WHOOP_CLIENT_ID": "your_client_id",
        "WHOOP_CLIENT_SECRET": "your_client_secret"
      }
    }
  }
}
```

Replace `your_client_id` and `your_client_secret` with the credentials from your [WHOOP Developer App](https://developer.whoop.com).

On first launch, a browser window will open for you to authorize access to your WHOOP data. After authorizing, tokens are cached locally and refresh automatically.

Then ask Claude something like:

> *"How am I doing today?"*
>
> *"Show me my sleep data from the last 3 days"*
>
> *"What workouts did I do this month?"*
>
> *"Is my HRV trending up or down?"*
>
> *"Give me a weekly health summary"*
>
> *"Show me my recovery calendar for last 2 weeks"*

**whoop-mcp connected in Claude Desktop:**

![whoop-mcp connected in Claude Desktop](images/whoop-mcp-connected.png)

**Chatting with WHOOP data through Claude:**

![Claude chat with whoop-mcp integrated](images/Claude-chat-with-whoop-mcp-integrated.png)

**Weekly Health Report demo (Claude Desktop):**

![Weekly health report — asking Claude](images/Screenshot%202026-05-30%20at%201.36.39%E2%80%AFPM.png)

![Recommendations and breakdowns](images/Screenshot%202026-05-30%20at%201.37.06%E2%80%AFPM.png)

![summary and connector view](images/Screenshot%202026-05-30%20at%201.37.39%E2%80%AFPM.png)

## Installation

### Via npx (recommended)

No installation needed — Claude Desktop runs it automatically with the config above.

### Global install

```bash
npm install -g whoop-ai-mcp
```

### From source

```bash
git clone https://github.com/shashankswe2020-ux/whoop-mcp.git
cd whoop-mcp
npm install
npm run build
```

### Setup wizard (`whoop-ai-mcp setup`)

For a guided installation that writes the Claude Desktop config (or prints the
registration command for Claude Code, Codex, or GitHub Copilot) and verifies
your WHOOP credentials in one go:

```bash
npx whoop-ai-mcp setup
```

Flags:

- `--client=claude-desktop` (default) writes/merges `claude_desktop_config.json`
  with an automatic `.bak` backup.
- `--client=claude-code` prints the equivalent `claude mcp add` command.
- `--client=codex` prints the equivalent `codex mcp add` command (registers the
  server in `~/.codex/config.toml`).
- `--client=copilot` prints the equivalent `code --add-mcp` command for GitHub
  Copilot in VS Code.
- `--verify` runs the OAuth flow end-to-end and fetches your profile to confirm
  everything is wired correctly before exiting.
- `--client-id` / `--client-secret` skip the interactive prompts (useful for
  scripts; secrets entered interactively are masked).

If `WHOOP_CLIENT_ID` and `WHOOP_CLIENT_SECRET` are already exported in your
shell, the wizard uses them automatically — no prompts. Combine with
`--verify` to do a one-shot config-correctness check:

```bash
WHOOP_CLIENT_ID=... WHOOP_CLIENT_SECRET=... npx whoop-ai-mcp setup --verify
```

If the Claude Desktop config file already contains a `whoop` MCP entry from
a previous setup, the wizard short-circuits — it reads the existing
credentials, prints `Existing whoop entry found in <path>`, and either
verifies them (with `--verify`) or exits without rewriting the file. To
overwrite an existing entry, pass explicit `--client-id` / `--client-secret`
flags.

Precedence: `--client-id` / `--client-secret` flags > existing claude-desktop
config > `WHOOP_CLIENT_ID` / `WHOOP_CLIENT_SECRET` env vars > interactive
prompts.

Example session:

```text
shashankmishra@Shashanks-MacBook-Pro ~ % npx whoop-ai-mcp setup --client=claude-desktop
WHOOP MCP — Setup Wizard
------------------------

WHOOP Client ID (from https://developer.whoop.com): xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
WHOOP Client Secret (input hidden): ****************************************************************

Claude Desktop config written: /Users/shashankmishra/Library/Application Support/Claude/claude_desktop_config.json
Previous config backed up to: /Users/shashankmishra/Library/Application Support/Claude/claude_desktop_config.json.bak
Restart Claude Desktop to load the new server.
```

Re-running against an already-configured Claude Desktop install (existing
`whoop` entry in `claude_desktop_config.json`) short-circuits to a
verification-only flow — no prompts, no rewrite:

```text
shashankmishra@Shashanks-MacBook-Pro ~ % whoop-ai-mcp setup --verify
WHOOP MCP — Setup Wizard
------------------------

Target client (claude-desktop / claude-code) [claude-desktop]:
Existing whoop entry found in /Users/shashankmishra/Library/Application Support/Claude/claude_desktop_config.json.

Verifying credentials with WHOOP...
Cached tokens expired, attempting refresh...
Token refresh successful.
OAuth flow complete. Fetching profile...
Profile OK: {"user_id":35253045,"email":"shashank.swe.2020@gmail.com","first_name":"Shashank","last_name":"Mishra"}

Existing config verified — no changes made.
```

## Configuration

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `WHOOP_CLIENT_ID` | Yes | Your WHOOP Developer App client ID |
| `WHOOP_CLIENT_SECRET` | Yes | Your WHOOP Developer App client secret |

Set these in your Claude Desktop config (see [Quickstart](#quickstart-claude-desktop)) or as shell environment variables:

```bash
export WHOOP_CLIENT_ID=your_client_id
export WHOOP_CLIENT_SECRET=your_client_secret
```

### Creating a WHOOP Developer App

1. Go to [developer.whoop.com](https://developer.whoop.com)
2. Create a new application
3. Set the **Redirect URI** to `http://localhost:3000/callback`
4. Set the **Privacy Policy URL** (required by WHOOP) — you can use `https://github.com/shashankswe2020-ux/whoop-mcp` or your own URL
5. Enable the following scopes:
   - `read:profile`
   - `read:recovery`
   - `read:sleep`
   - `read:workout`
   - `read:cycles`
   - `read:body_measurement`
6. Copy the **Client ID** and **Client Secret**

## Tools

### `get_profile`

Get the authenticated user's basic profile — name and email.

**Parameters:** None

---

### `get_body_measurement`

Get the user's body measurements — height, weight, and max heart rate.

**Parameters:** None

---

### `get_recovery_collection`

Get recovery scores for a date range. Returns HRV, resting heart rate, SpO2, and skin temp for each day.
The records of a page stand by their nights, the newest first. When WHOOP does not return the sleep of a
record, `warnings` says how many nights are unknown; those records stand last.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `start` | string | No | ISO 8601 or relative expression ("today", "last 7 days", "this week"). |
| `end` | string | No | ISO 8601 or relative expression. Defaults to now. |
| `limit` | number | No | Max records to return (1–25). Defaults to 10. |
| `nextToken` | string | No | Pagination token from a previous response. |

---

### `get_sleep_collection`

Get sleep records for a date range. Returns sleep stages, duration, respiratory rate, and performance scores.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `start` | string | No | ISO 8601 or relative expression ("today", "last 7 days", "this week"). |
| `end` | string | No | ISO 8601 or relative expression. Defaults to now. |
| `limit` | number | No | Max records to return (1–25). Defaults to 10. |
| `nextToken` | string | No | Pagination token from a previous response. |

---

### `get_workout_collection`

Get workout records for a date range. Returns strain, heart rate zones, calories, and sport type.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `start` | string | No | ISO 8601 or relative expression ("today", "last 7 days", "this week"). |
| `end` | string | No | ISO 8601 or relative expression. Defaults to now. |
| `limit` | number | No | Max records to return (1–25). Defaults to 10. |
| `nextToken` | string | No | Pagination token from a previous response. |

---

### `get_cycle_collection`

Get physiological cycles for a date range. Returns strain, calories, and heart rate data per cycle.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `start` | string | No | ISO 8601 or relative expression ("today", "last 7 days", "this week"). |
| `end` | string | No | ISO 8601 or relative expression. Defaults to now. |
| `limit` | number | No | Max records to return (1–25). Defaults to 10. |
| `nextToken` | string | No | Pagination token from a previous response. |

---

### `get_sleep_by_id`

Get a single sleep record by ID. Returns sleep stages, duration, respiratory rate, and performance scores.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string | Yes | The sleep record ID. |

---

### `get_workout_by_id`

Get a single workout record by ID. Returns strain, heart rate zones, calories, and sport type.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string | Yes | The workout record ID. |

---

### `get_cycle_by_id`

Get a single physiological cycle by ID. Returns strain, calories, and heart rate data.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | number | Yes | The cycle record ID. |

---

### Direct cycle and legacy activity lookups

`get_sleep_for_cycle` reads the sleep linked to a cycle; `get_recovery_for_cycle` reads the linked
recovery. Both take an integer cycle `id`, which may be negative. `get_activity_id_mapping` resolves a
historical v1 activity ID, a positive integer, to its v2 UUID without returning the activity itself.
All are read-only and use the existing server authorization. They are unavailable in aggregate mode.

### WHOOP's figures and this server's own

The tools below, and the prompts that use them, mix two kinds of figures.

| From WHOOP, unchanged | Computed by this server |
|-----------------------|-------------------------|
| Recovery, HRV, resting heart rate, SpO2, skin temperature | The local date of a day, and which day is today |
| Sleep stages, sleep need and debt, performance, efficiency, consistency | Hours asleep (light + slow wave + REM) and the sum of nightly deficits |
| Strain, energy and steps of a cycle; strain and energy of a workout | Averages, highest and lowest values, workout counts and energy totals |
| The state of each score: scored, pending or unscorable | 30-day norms, baselines, percentiles, trends, changes and the 5% threshold for recovery and sleep |

WHOOP describes a physiological cycle, from one sleep to the next, and gives it no calendar date. Naming it by the local
day you woke up is this server's choice, and so are the norms: they are not WHOOP's Health Monitor.

Strain is [not on a linear scale](https://developer.whoop.com/docs/whoop-101/): going from 16 to 17 takes more than from
4 to 5. Strains are therefore never added up here, and a change of strain is given in points, not in percent. The load
of a day is the strain WHOOP gives its cycle.

### `get_weekly_summary`

Get a summarized health report for a given week: average recovery, HRV, RHR, sleep duration and quality, workout count with average and highest strain, plus recovery trend direction.

A week is seven local days, each named by the day you woke up, and `week_start` and `week_end` are dates.
`average_duration_hours` is time asleep, with `average_time_in_bed_hours` beside it. The strain of the day
that is not over is left out. An average without data is null; a workout count is null when the workouts could
not be read, and 0 only when there were none. `average_strain`, `max_strain` and `total_calories_kj` rest on the
`scored_count` workouts that have a score: they are null while none has, and `totals_complete` is false while any is
missing. Strains are not added up; the load of a day is `average_daily_strain` and `max_daily_strain`, taken from the
WHOOP cycle. `measured_days` says on how many
days each average rests. `warnings` names each source that is not whole, in aggregate mode too.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `week_start` | string | No | ISO 8601 or relative expression ("last week", "this week"). Defaults to most recent Monday. |

---

### `compare_periods`

Compare health metrics between two time periods: average recovery, time asleep and strain of each, and what changed from the first to the second.

A period is a range of local days, up to 90, both bounds included. A bound given as a time counts for its date as
written, and an end at exactly midnight closes the day before. An average without data is null, and then there
is no change or direction.

Recovery and sleep change in percent, `change_pct`, and a change within 5% reads as `unchanged`; from zero to something
there is a direction but no percentage. Strain is not a linear scale, so it changes in points: `change_points` is the
difference of the two averages, rounded to two decimals, and `direction` is its sign. It describes the difference and
does not judge it. The strain of the day that is not over is left out. `period_a_measured_days` and
`period_b_measured_days` say on how many days each average rests, and `warnings` names each source that is not whole, in aggregate mode too.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `period_a_start` | string | Yes | First day of the first period, ISO 8601. |
| `period_a_end` | string | Yes | Last day of the first period. |
| `period_b_start` | string | Yes | First day of the second period, ISO 8601. |
| `period_b_end` | string | Yes | Last day of the second period. |

---

### `get_trend`

Analyze one health metric over the last local days, today included: direction, variability and anomalies, by linear regression.

Direction is improving or declining for metrics with a better direction, and rising or falling for `strain` and
`skin_temp`. `slope` is the change per day, with missing days counted. `values` and their `dates` run oldest first;
`sleep_duration` is hours asleep; `strain` and `steps` of the day that is not over are left out. With fewer than two
values the answer has `status: "insufficient_data"` and null statistics. `measured_days` is the number of values, in
aggregate mode too.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `metric` | string | Yes | One of: `recovery`, `hrv`, `rhr`, `spo2`, `skin_temp`, `respiratory_rate`, `sleep_duration`, `sleep_performance`, `strain`, `steps`. |
| `days` | number | No | Number of days to analyze (7–90). Default: 30. |

---

### `get_today`

Get today's complete health snapshot in one call: recovery score, last night's sleep, strain and steps of the current cycle, and the latest workout. Made for "how am I doing today?" questions.

**Parameters:** None

**Returns:** Recovery score, sleep breakdown (hours, stages, performance), current strain and steps, last workout (sport + strain), and a human-readable summary.

Today's sleep and recovery are found by the rules of `get_daily_metrics`: the recovery must name a main sleep of
the current cycle, and of a broken night the longer part is shown. When sleeps cannot be read, the recovery is found
by its cycle. A recovery that WHOOP scored before its sleep is shown at once.

`date` is your local day, and `recovery` and `sleep` are of the night that ended on it. While there is none, as after
midnight before you sleep, both are null and `last_recorded_night` holds the latest night with its own `date`,
`recovery_status` and `sleep_status`; the strain stays that of the cycle you are in. A new cycle that opens before
midnight leaves today's night in place. A night that waits for its scores is not replaced by an older one.

While WHOOP has not scored the cycle, `day_strain` is null and the steps still count. A cycle left open for over two days, as
when the band comes off, is `stale` and has no strain. Missing optional sleep percentages are `null`, not zero.
`data_quality` distinguishes missing, pending, stale, unscored, calibrating, invalid and failed sources; cache
status and fetch time remain unknown when the client cannot establish them.

For compatibility, `sleep.total_hours` remains time in bed. Use `time_in_bed_hours`
or `asleep_hours` explicitly; summaries now use scored asleep stages. The latest
workout includes `occurred_at` and recording percentage and may be historical.

---

### `get_baselines`

Returns personal distributions for HRV, resting heart rate, respiratory rate,
asleep hours and recovery score. `baseline_days` is an integer from 14 to 180
(default 30). Each band includes mean, median, standard deviation, percentiles,
sample size and the latest observation's midrank percentile.

A baseline covers the local days before today, the same days and values as `get_daily_metrics`; a day with two WHOOP
cycles counts once, by the longer sleep. So the average rests on the same days as the norm of that table. `latest` is
the newest observation, dated by `latest_date`: usually today's, which is not part of its own baseline. While today has
none it is an earlier day of the baseline, and its percentile is taken among the other days. Calibrating, unscored and invalid
observations are excluded, and so is a recovery that cannot be tied to its night. A metric needs 14 historical points
after exclusions; otherwise its band is null with an insufficient-data status. Constant distributions are labeled
explicitly. `warnings` names each source that is not whole, in aggregate mode too.

### `get_sleep_debt`

Analyzes scored main sleeps of the last `days` local days (3-90, default 14), today included. With `start`
(ISO or a supported relative expression) the period runs forward from that day instead and ends today at the
latest. The first and last day are returned as dates, and a failed source is named in `warnings`.

`total_debt_hours` sums observed nightly deficits. Need excludes WHOOP's accumulated
debt component and preserves the signed nap adjustment; achieved sleep is light +
slow-wave + REM. `standing_debt_hours` is the latest WHOOP debt value, separately
dated, not the deficit sum. Missing nights are not zero-sleep nights; fewer than
three usable nights returns null aggregates. Circular local-clock statistics describe
consistency and heuristic social jetlag, not clinical diagnoses or recovery forecasts.

Analytics paginate up to 500 records per source and report upstream truncation.
Sleep-debt calculations use all selected records but echo at most 30 nights, with
a separate `output_capped` flag. Both tools include a statistical/medical disclaimer.

### `get_calendar`

Get a day-by-day grid of recovery, sleep, strain and steps, for an overview of a week or a month.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `days` | number | No | Number of days to show (1–90). Default: 7. |
| `start` | string | No | First day: ISO 8601 or relative expression ("last 14 days", "this month"). The grid then runs forward, oldest day first, and ends today at the latest. Without it, the grid ends today, newest day first. |

**Returns:** One row per local day with recovery score and zone (green/yellow/red), hours asleep, time in bed,
sleep performance, strain and steps, plus averages. The values are those `get_daily_metrics` gives the same day.
A day without data has nulls. While `cycle_complete` is false, strain and steps are the totals so far and stay
out of the averages. `measured_days` says on how many days each average rests. On a day with two WHOOP cycles the row
shows the one with the longer sleep.

---

### `get_daily_metrics`

Returns up to 90 days of physiological cycles, labeled by local wake date. `days` defaults to 14;
`start` optionally chooses the first date. The result includes sleep coverage gaps and the four
components of WHOOP sleep need, recovery, steps and activity totals, 30-day personal norms, and
`data_quality` describing source failures, invalid records, truncation and observed dates.
A null nap/workout total means incomplete data, not zero activity, and `warnings` names each source
that is not whole. A day whose cycle record could not be read keeps its sleep and recovery, with
`cycle_complete: null`. The norms cover the 30 days before the last day of the period, which is
never part of its own norm; a day with two cycles counts once, by the longer sleep. The current open cycle is
never compared against completed cycles for step count or strain. Missing dates are not replaced
with old records. A recent open cycle outside the default requested range is returned in
`current_cycle`, with its original wake date, separately from `days`; it is not counted twice.
This field is null for historical queries, stale cycles, or when the cycle is already in `days`.
Historical queries include only the selected range plus baseline and boundary padding.
WHOOP v2 cycle IDs may be negative; the three direct cycle lookups accept signed integers.
A null recovery skin temperature preserves the other valid measurements.

For supported feature boundaries and official API references see [WHOOP API coverage](docs/api-coverage-2026-12-25.md).

## Structured Results And Privacy

All tools advertise `outputSchema` and return validated `structuredContent` alongside
equivalent JSON text for older clients. Provider bodies and internal error details
are not returned in tool or resource errors.

Set `WHOOP_MCP_PRIVACY_MODE=aggregate` in the server process environment to expose
only `get_weekly_summary`, `compare_periods`, `get_trend`, `get_baselines`, and
`get_sleep_debt`. Per-record arrays, latest observations, standing debt, identity
fields and exact activity timestamps are omitted. Period bounds are date-only.
The notes on method in `data_quality.limitations` stay: they are the same for everyone.
Raw resources and all five existing prompts are unavailable in this mode because
their workflows require raw tools/resources. Tool arguments cannot override the policy.

The default is `standard`, retaining all 20 tools, four resources and five prompts.
The standard-mode resource and prompt lists later in this README do not apply to
aggregate mode. To enable aggregation in a client configuration, add
`"WHOOP_MCP_PRIVACY_MODE": "aggregate"` to the server's existing `env` object.
Restart and reconnect after changing the process policy. Aggregate mode minimizes
disclosure; it is not anonymization, does not erase previously shared data, and
still sends health aggregates to the assistant provider.

All analytical tools use recorded offsets for local-day attribution. A day is the local day you woke up.
When the sleep of a cycle is unknown, the day is taken twelve hours after the start of the cycle and is approximate.
Today follows the offset of the latest cycle, sleep or workout that was read. An offset is not a timezone database and cannot reconstruct within-sleep DST changes.

## Local Diagnostics

For a local build:

```sh
npm ci --ignore-scripts
npm run build
node dist/index.js doctor --json
```

With 0.7.0 installed, use `whoop-ai-mcp doctor` or
`whoop-ai-mcp doctor --json` directly. The command is not present in 0.6.1.

Checks runtime, configuration presence, privacy/transport settings and token-file
metadata without reading token contents, calling WHOOP, launching OAuth or writing
files. Exit codes: 0 = locally ready, 1 = remediation needed, 2 = invalid arguments.
Token validity and granted scopes remain unknown; `setup --verify` is the explicit
live check. POSIX private permissions are checked; Windows ACL privacy is not verified.

---

## Supported Date Expressions

All collection tools, `week_start` of `get_weekly_summary` and `start` of `get_calendar`, `get_daily_metrics` and
`get_sleep_debt` accept natural language date expressions (case-insensitive). `compare_periods` takes ISO 8601 dates only.
Collection tools read the days below as UTC days, analytical tools as local days, by the offset of your latest
WHOOP record.

| Expression | Example Result |
|------------|----------------|
| `"today"` | Today |
| `"yesterday"` | Yesterday |
| `"last N days"` (1–365) | N days back from today |
| `"last N weeks"` (1–52) | N×7 days back from today |
| `"last N months"` (1–12) | N calendar months back |
| `"this week"` | Monday to today |
| `"last week"` | Previous Monday–Sunday |
| `"this month"` | 1st of month to today |
| `"last month"` | Full previous month |
| `"this quarter"` | Quarter start (Jan/Apr/Jul/Oct) to today |
| `"last quarter"` | Full previous quarter |
| `"last year"` | Jan 1–Dec 31 of previous year |
| `"YYYY-MM"` (e.g., `"2026-05"`) | Full calendar month |
| ISO 8601 | Pass-through (e.g., `"2026-03-15T00:00:00Z"`) |

---

## Resources

MCP Resources provide ambient health context — AI assistants can read your current health state without explicit tool calls.

| Resource URI | Description | Cache TTL |
|--------------|-------------|-----------|
| `whoop://v2/user/recovery/latest` | Most recent recovery score, HRV, RHR | 5 min |
| `whoop://v2/user/sleep/latest` | Most recent sleep record | 5 min |
| `whoop://v2/user/cycle/latest` | Current physiological cycle (strain) | 2 min |
| `whoop://v2/user/profile` | User profile (name, email) | 1 hr |

**Privacy:** Resources expose the same data available through tools — they simply make it accessible as ambient context. No additional WHOOP scopes are required. Data is cached in-memory with short TTLs and invalidated on token refresh.

To disable resources: set `WHOOP_MCP_DISABLE_RESOURCES=1`.

---

## Caching

Read requests can be served from a shared in-memory cache (LRU + TTL) to cut
redundant WHOOP API calls and improve latency. The same cache backs both MCP
resources and tools such as `get_today`, so a warm cache answers repeat queries
without hitting the API.

| Data | TTL |
|------|-----|
| Profile | 1 hr |
| Recovery, Sleep | 5 min |
| Cycle | 2 min |
| Collections (date-range queries) | Uncached |

- Cache keys are normalized by request path with sorted query params; **no tokens are ever part of a cache key**.
- Concurrent identical requests are de-duplicated (single in-flight fetch — stampede prevention).
- The entire cache is cleared on token refresh.

---

## Write Operations

The server is **read-only today** — WHOOP does not currently expose public write
endpoints, so no write tools are registered. The codebase ships a
*future-ready* write-safety pattern (`withPreview()`) so that mutations, if WHOOP
adds them, follow a safe two-phase flow:

1. **Preview** (`confirm: false`) — returns a `WritePreview` describing exactly
   what would change, plus a generated `idempotency_key`. Nothing is written.
2. **Confirm** (`confirm: true`) — executes the write and returns a
   `WriteReceipt` carrying the same `idempotency_key`, so retried confirms never
   create duplicate records.

This gives an AI assistant a built-in "show me before you do it" checkpoint and
makes retries safe by construction. See [src/tools/write-safety.ts](src/tools/write-safety.ts).

---

## Prompts

Pre-built conversation starters that guide you into useful health queries:

| Prompt | Description |
|--------|-------------|
| `weekly_health_review` | Comprehensive review of recovery, sleep, and workouts (accepts optional `days` arg) |
| `sleep_analysis` | Analyze recent sleep patterns and quality |
| `recovery_trend` | How is recovery trending? HRV, RHR, recovery score analysis |
| `workout_recap` | Summarize recent workouts, strain, and training load |
| `health_check` | Quick health status using cached resource data |

## Authentication

`whoop-ai-mcp` uses OAuth2 Authorization Code flow with PKCE:

1. **First run:** A browser window opens for you to authorize with WHOOP
2. **Token caching:** Access and refresh tokens are saved to `~/.whoop-mcp/tokens.json`
3. **Auto-refresh:** When the access token expires, it's automatically refreshed using the stored refresh token
4. **Outages:** While WHOOP is down, the server starts and answers with the reason; it never asks for a new authorization because of an outage
5. **Re-authentication:** Only if WHOOP refuses the refresh token, you'll be prompted to authorize again

Token files are stored with `0600` permissions (user-only read/write).

## Troubleshooting

### "Missing required environment variable: WHOOP_CLIENT_ID"

Your WHOOP credentials aren't set. Add them to your Claude Desktop config or set them as environment variables. See [Configuration](#configuration).

### "Network error: Unable to reach the WHOOP API"

WHOOP may be down or slow: try again in a few minutes. When it stays that way, check the connection
of the machine the server runs on; the WHOOP API must be reachable at `https://api.prod.whoop.com`.

### "WHOOP API returned 429"

You've hit the rate limit. The server retries automatically with exponential backoff (up to 3 attempts). If this persists, reduce the frequency of your requests.

### "WHOOP API returned 401"

Your access token has expired. The server attempts an automatic refresh. If that fails, delete `~/.whoop-mcp/tokens.json` and restart to re-authenticate:

```bash
rm ~/.whoop-mcp/tokens.json
```

### Browser doesn't open during authentication

If the browser doesn't open automatically, check the terminal output for the authorization URL and open it manually.

## Testing with MCP Inspector

You can interactively test the server using the [MCP Inspector](https://github.com/modelcontextprotocol/inspector) — a browser-based tool for exploring and invoking MCP tools.

```bash
WHOOP_CLIENT_ID=your_client_id \
WHOOP_CLIENT_SECRET=your_client_secret \
WHOOP_REDIRECT_URI=http://localhost:3000/callback \
npx @modelcontextprotocol/inspector node dist/index.js
```

Then open `http://localhost:6274` in your browser. The Inspector connects to the server, lists all available tools, and lets you invoke them with custom parameters.

**OAuth grant access screen (first-run authorization):**

![WHOOP OAuth grant access](images/Screenshot%202026-04-12%20at%202.40.55%E2%80%AFAM.png)

**Testing `get_profile` tool in MCP Inspector:**

![MCP Inspector — get_profile tool result](images/Screenshot%202026-04-12%20at%202.43.02%E2%80%AFAM.png)


## Deployment (Docker + Cloud Hosting)

The HTTP transport (`MCP_TRANSPORT=http`) makes this server suitable for remote
hosting so that web/mobile MCP clients (e.g. claude.ai connectors) can connect
to your personal WHOOP data over the network. A production-ready
[Dockerfile](Dockerfile) is included.

> **Security warning.** When running over HTTP you are exposing your WHOOP data
> behind a single bearer token. Use a strong random `MCP_AUTH_TOKEN`
> (`openssl rand -hex 32`), only deploy behind TLS, restrict
> `MCP_ALLOWED_ORIGINS`, and treat the host as a personal-use deployment — not
> a multi-tenant service.

### Image characteristics

- Multi-stage build on `node:22-alpine` (compressed pull size **~58 MB**;
  uncompressed ~258 MB — the floor is set by the Node.js runtime itself).
- Runs as the unprivileged built-in `node` user (UID 1000).
- `tini` as PID 1 for clean signal forwarding (graceful shutdown).
- Health check uses Node's native `fetch` against `/health` — no `curl`/`wget`
  baked into the image.
- All configuration is supplied at runtime via env vars; no secrets are baked
  into image layers.

### Build & run locally

```bash
docker build -t whoop-mcp .

# Smoke test (runs node, prints "ok", exits)
docker run --rm whoop-mcp node -e "console.log('ok')"

# Run the HTTP server
docker run --rm -p 3000:3000 \
  -e MCP_AUTH_TOKEN="$(openssl rand -hex 32)" \
  -e WHOOP_CLIENT_ID="your-client-id" \
  -e WHOOP_CLIENT_SECRET="your-client-secret" \
  -e MCP_ALLOWED_ORIGINS="https://claude.ai" \
  whoop-mcp

# Health check
curl http://localhost:3000/health
```

Required env vars (HTTP mode):

| Variable                | Required | Default      | Notes                                                       |
| ----------------------- | -------- | ------------ | ----------------------------------------------------------- |
| `MCP_TRANSPORT`         | no       | `http`       | Image default; override with `stdio` or `both` if needed.   |
| `MCP_AUTH_TOKEN`        | **yes**  | —            | Bearer token clients must send. Generate ≥32 random bytes.  |
| `WHOOP_CLIENT_ID`       | **yes**  | —            | From your WHOOP developer app.                              |
| `WHOOP_CLIENT_SECRET`   | **yes**  | —            | From your WHOOP developer app.                              |
| `MCP_PORT`              | no       | `3000`       | Listen port. Wins over a platform-injected `PORT`; must match the port your host routes to. |
| `MCP_HOST`              | no       | `0.0.0.0`    | Listen interface.                                           |
| `MCP_ALLOWED_ORIGINS`   | no       | (none)       | Comma-separated web origins, compared exactly. They may call from a browser (CORS) and are accepted at `/mcp`, beside `https://claude.ai`, `https://claude.com`, `https://chatgpt.com` and `PUBLIC_URL`. Any other `Origin` gets 403 there and is logged once; a request without one passes. |
| `MCP_TRUST_PROXY`       | no       | `0`          | Set `1` when behind a reverse proxy (Fly/Railway).          |
| `LOG_LEVEL`             | no       | `info`       | `debug`/`info`/`warn`/`error`.                              |
| `LOG_FORMAT`            | no       | `json`       | `json` for prod, `pretty` for local dev.                    |
| `MCP_CONNECTOR_PASSWORD`| no       | —            | If set (≥12 chars), enables the OAuth 2.1 connector for trusted agents. Requires `PUBLIC_URL` + `ALLOWED_REDIRECT_URIS`. |
| `PUBLIC_URL`            | no       | —            | Public `https://` origin used as OAuth issuer.              |
| `ALLOWED_REDIRECT_URIS` | no       | —            | Comma-separated exact-match list of OAuth redirect URIs.    |
| `MCP_JWT_SECRET`        | no       | (HKDF)       | Override JWT signing key. Defaults to HKDF derivation from `MCP_AUTH_TOKEN`. |
| `MCP_OAUTH_CLIENT_ID`   | no       | `whoop-mcp-connector` | OAuth client identifier advertised by the connector. |
| `MCP_DYNAMIC_CLIENTS` | no | `true` | Set `false` to disable dynamic client registration and device authorization, retaining the configured static connector. |
| `MCP_DEVICE_AUTH` | no | `true` | Set `false` to disable device authorization and revoke device-client access without affecting normal browser OAuth. |
| `MCP_DYNAMIC_REDIRECT_URIS` | no | (none) | Comma-separated exact HTTPS callbacks for additional trusted agents; keeps static Claude allowlist unchanged. |
| `WHOOP_REDIRECT_URI`    | cloud    | `http://localhost:3000/callback` | Must match the redirect URI in your WHOOP app. In the cloud, `https://<your-domain>/callback`. |
| `CALLBACK_HOST`         | cloud    | `127.0.0.1`  | Interface for the first-run OAuth callback. Set `0.0.0.0` behind a proxy, or the callback returns 502. |
| `CALLBACK_TIMEOUT_MS`   | no       | `120000`     | How long first-run authorization waits. Raise it (e.g. `900000`) when you open the URL from deploy logs. |

#### Token persistence and first authorization

WHOOP tokens are written to `~/.whoop-mcp/tokens.json`, which is
`/home/node/.whoop-mcp` in the image. **Mount a persistent volume there**, or
every redeploy discards the tokens and asks for authorization again. The image
entrypoint takes ownership of that directory before dropping to the
unprivileged `node` user, so a root-owned volume works as mounted.

On the very first start there are no tokens, so the server prints a WHOOP
authorization URL to the logs and waits `CALLBACK_TIMEOUT_MS` for the callback
before it starts serving `/mcp` or `/health`. Open the URL, approve access, and
the tokens land on the volume; later starts reuse them with no browser step.

### Fly.io

[Fly.io](https://fly.io) deploys directly from the Dockerfile and gives you a
free TLS-terminated public URL.

```bash
# One-time: install flyctl, sign in, and create the app from this repo's Dockerfile
brew install flyctl
fly auth login
fly launch --no-deploy --copy-config --name whoop-mcp-<your-suffix>

# Set secrets (these are encrypted and injected as env at runtime — never baked in)
fly secrets set \
  MCP_AUTH_TOKEN="$(openssl rand -hex 32)" \
  WHOOP_CLIENT_ID="..." \
  WHOOP_CLIENT_SECRET="..." \
  MCP_TRUST_PROXY=1

# Deploy
fly deploy
fly status
fly logs
```

In your generated `fly.toml`, make sure the HTTP service points at port 3000
and that `force_https = true` is set under `[[http_service]]`. Fly handles
TLS termination, so `MCP_TRUST_PROXY=1` is required for accurate client IPs
in logs and rate-limit decisions.

### Railway

[Railway](https://railway.app) auto-detects the Dockerfile.

1. Create a new project from this GitHub repo (or `railway up` from a clone).
2. Under **Settings → Networking**, generate a public domain. Railway
   terminates TLS for you. Set your WHOOP app's redirect URI to
   `https://<that-domain>/callback`.
3. Attach a volume mounted at `/home/node/.whoop-mcp` (see
   [Token persistence](#token-persistence-and-first-authorization)).
4. In **Variables**, add `MCP_AUTH_TOKEN`, `WHOOP_CLIENT_ID`,
   `WHOOP_CLIENT_SECRET`, `MCP_TRUST_PROXY=1`,
   `WHOOP_REDIRECT_URI=https://<that-domain>/callback`, `CALLBACK_HOST=0.0.0.0`
   and `CALLBACK_TIMEOUT_MS=900000`.
5. Deploy, then open the authorization URL printed in the deploy logs.
6. Only after the first authorization succeeds, optionally set the health
   check path to `/health`. Set it earlier and the first start deadlocks:
   Railway withholds traffic until the check passes, and the server does not
   serve `/health` until it has received its own OAuth callback.

### Other platforms

The image is a stock OCI artifact and runs anywhere Docker does — Render, Cloud
Run, Kubernetes, Hetzner, etc. The only platform-specific knob is
`MCP_TRUST_PROXY=1` whenever you sit behind a TLS-terminating proxy.

### Connecting agents (OAuth 2.1 connector)

Claude Desktop and Claude Code can use the static `MCP_AUTH_TOKEN` bearer
directly. The **claude.ai web/mobile** clients expect an OAuth 2.1 connector
with PKCE — set the three env vars below and the server mounts the connector
automatically on the same port as `/mcp`:

```bash
fly secrets set \
  MCP_CONNECTOR_PASSWORD="$(openssl rand -base64 24)" \
  PUBLIC_URL="https://whoop-mcp-<your-suffix>.fly.dev" \
  ALLOWED_REDIRECT_URIS="https://claude.ai/api/mcp/auth_callback"
```

- `MCP_CONNECTOR_PASSWORD` (≥12 chars) — the human-facing password you'll type
  into the claude.ai connector dialog. Treat it like any other shared secret.
- `PUBLIC_URL` — the public `https://` origin claude.ai will reach. Used as
  the OAuth issuer (e.g. `https://example.com` → metadata at
  `/.well-known/oauth-authorization-server`).
- `ALLOWED_REDIRECT_URIS` — comma-separated **exact-match** allowlist. For
  claude.ai the value is `https://claude.ai/api/mcp/auth_callback`.
- Optional: `MCP_JWT_SECRET` overrides the JWT signing key (defaults to an
  HKDF derivation from `MCP_AUTH_TOKEN`); `MCP_OAUTH_CLIENT_ID` overrides the
  advertised client id (default `whoop-mcp-connector`).

In claude.ai → Settings → Connectors → Add custom connector, point it at
`PUBLIC_URL/mcp` and supply `MCP_CONNECTOR_PASSWORD` when prompted.

### Browser authorization for Codex, ChatGPT and other MCP clients

Use the Streamable HTTP URL `PUBLIC_URL/mcp`. For clients that support OAuth
Dynamic Client Registration (RFC 7591), do not enter a static bearer token: save the
URL, initiate authentication, and enter the existing connector password on the
server's HTTPS consent page. The WHOOP account authorization is separate and
does not need to be repeated. Codex desktop setup alone does not establish access
for a hosted ChatGPT Dot; verify the installed cloud plugin independently.

The server advertises DCR with public PKCE clients and confidential
`client_secret_post` clients. It accepts loopback native callbacks (only the
port may vary after registration), official ChatGPT callback paths, and other
HTTPS redirects listed exactly in `MCP_DYNAMIC_REDIRECT_URIS`. Unrecognized
internet destinations are rejected. Adding a new hosted agent may require its
exact callback URI in this allowlist; never use a wildcard or share the password
with the agent. The existing Claude static client is preserved.

Client registration grants no access. Each new OAuth grant requires the existing
connector password, PKCE S256, the `mcp` scope and the resource binding. Signed
client registration IDs survive a server restart as long as the signing key
remains unchanged; confidential client secrets are derived separately. No new
WHOOP permissions or dependencies are required. Set `MCP_DYNAMIC_CLIENTS=false`
to disable dynamic clients, including existing dynamic OAuth tokens, and restore static-client-only mode.

### Browser approval from a headless client (device authorization)

For a trusted cloud client with no reachable browser callback, use RFC 8628:
send a form-encoded POST to `/device_authorization` with
`client_id=whoop-device`, `scope=mcp` and the MCP resource URL.
Visit the returned HTTPS verification URI, verify the displayed user code and
enter the existing connector password. The device polls `/token`
using grant type `urn:ietf:params:oauth:grant-type:device_code`,
the client ID and the private device code, respecting the returned interval
and slow-down error. No password is passed to the polling client. On approval,
it receives resource-bound read-only access and refresh tokens. Pending code
records expire after ten minutes, are consumed once, and do not survive restart.
An approval counts again if its connection could not be stored.
The static Claude and normal DCR/OAuth grants remain unchanged.
Set `MCP_DEVICE_AUTH=false` to disable this flow and its device-client tokens.

### Seeing and ending connections

Every approval with the connector password opens one connection. It keeps its id
while its tokens are renewed, and an MCP session answers only to the connection
that opened it. Connections are kept in `~/.whoop-mcp/connections.json` (mode
0600), beside the WHOOP tokens and apart from them; the file holds no token, only
the id of the one refresh token that is still good. A refresh token counts once,
also across a restart. A second use means that two parties hold it, so it is
logged and ends that connection (RFC 9700, 4.14.2): its agent signs in again, the
others go on. A client that repeats the same refresh request is cut off as well.

The owner lists and ends connections with `MCP_AUTH_TOKEN`. An agent's own token
does not open these addresses:

```bash
curl -H "Authorization: Bearer $MCP_AUTH_TOKEN" "$PUBLIC_URL/connections"
curl -X DELETE -H "Authorization: Bearer $MCP_AUTH_TOKEN" "$PUBLIC_URL/connections/<id>"
```

Ending a connection refuses its tokens and closes its sessions at once. Other
agents and the WHOOP authorization are not touched. An agent can end its own
connection at `/revoke` (RFC 7009). An agent that authorizes again gets a new
connection; the old one stays in the list until you end it or 30 days pass
without a renewal.

Tokens issued before connections were stored belong to none, so nobody could end
them. They open nothing any more: after the update each agent signs in once with
the connector password. Client registrations, `MCP_AUTH_TOKEN` and the WHOOP
authorization stay as they are.

## Development

### Setup

```bash
git clone https://github.com/shashankswe2020-ux/whoop-mcp.git
cd whoop-mcp
npm install
```

### Commands

| Command | Description |
|---------|-------------|
| `npm run build` | Build TypeScript |
| `npm test` | Run tests (Vitest) |
| `npm run typecheck` | Type check (`tsc --noEmit`) |
| `npm run lint` | Lint (ESLint) |
| `npm run lint:fix` | Lint + auto-fix |
| `npm run format` | Format (Prettier) |
| `npm run dev` | Run in dev mode (tsx) |

### Project Structure

```
src/
├── index.ts              # Entry point — auth, client, server, stdio
├── server.ts             # MCP server + tool/resource/prompt registration
├── auth/
│   ├── oauth.ts          # OAuth2 Authorization Code flow
│   ├── token-store.ts    # Secure token persistence
│   └── callback-server.ts # Local OAuth callback server
├── api/
│   ├── client.ts         # HTTP client with retry + refresh
│   ├── pagination.ts     # Auto-pagination utility (fetchAllPages)
│   ├── types.ts          # WHOOP API response types
│   └── endpoints.ts      # API URL constants
├── resources/
│   └── index.ts          # MCP Resource handlers (4 resources)
├── tools/
│   ├── get-profile.ts
│   ├── get-recovery.ts
│   ├── get-sleep.ts
│   ├── get-workout.ts
│   ├── get-cycle.ts
│   ├── get-body-measurement.ts
│   ├── get-sleep-by-id.ts
│   ├── get-workout-by-id.ts
│   ├── get-cycle-by-id.ts
│   ├── get-weekly-summary.ts   # Analytical: weekly health report
│   ├── compare-periods.ts      # Analytical: period comparison
│   ├── get-trend.ts            # Analytical: trend detection
│   ├── get-today.ts            # Composite: today's snapshot
│   ├── get-calendar.ts         # Grid: multi-day calendar view
│   ├── date-utils.ts           # Relative date expression parser
│   ├── stats-utils.ts          # Statistics (mean, median, regression)
│   └── collection-utils.ts
├── prompts/
│   └── index.ts                # MCP Prompt handlers (5 prompts)
└── resources/
    └── index.ts                # MCP Resource handlers (4 resources)
```

## Releases & npm Package

This project is published on npm as [`whoop-ai-mcp`](https://www.npmjs.com/package/whoop-ai-mcp).

```bash
npm install -g whoop-ai-mcp
```

Or run directly with `npx`:

```bash
npx whoop-ai-mcp
```

### Release Process

1. Update the version in `package.json` and add a new entry in `CHANGELOG.md`
2. Commit the changes: `git commit -am "Release vX.Y.Z"`
3. Tag the release: `git tag vX.Y.Z`
4. Push the commit and tag: `git push origin main vX.Y.Z`
5. The [Release workflow](.github/workflows/release.yml) automatically creates a GitHub Release with notes extracted from the changelog
6. The [npm publish workflow](.github/workflows/npm-publish.yml) automatically publishes the new version to npm

### Changelog

See [CHANGELOG.md](CHANGELOG.md) for a full list of changes in each release.

## Privacy notes for analytical tools

The analytical tools, such as `get_weekly_summary`, `get_trend` and
`compare_periods`, return pre-computed statistical summaries derived from
your underlying recovery / sleep / cycle / workout records. No new health
data is exposed beyond what the per-record collection tools already return
(`get_recovery_collection`, `get_sleep_collection`, etc.), but the
aggregated form is more concentrated and easier to scan over time. In
particular, the `anomalies` array returned by `get_trend` flags days that
stand far from the average of the period. Such days may correlate with
illness, injury, travel, or lifestyle changes.

If you connect this MCP server to a remote AI assistant (rather than a
local one), be aware that those summaries will be sent to that assistant
in the same way any other tool result is. All data continues to flow only
between the WHOOP API, this MCP server running on your machine, and the
assistant you explicitly invoke — there is no third-party telemetry.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development workflow, coding conventions, and the project's Copilot agent/skill configuration.

## License

[MIT](LICENSE)

## Refactor validation

Run `npm run check` for type checking, lint, tests and a production build.
HTTP bearer validation is shared by ordinary requests and SSE revalidation.
OAuth access JWTs and the configured static token are accepted; a token bound
to another resource is rejected. `MCP_PORT` takes precedence over a platform's
injected `PORT`, which is used only when `MCP_PORT` is unset.
Sessions are limited to 128 and idle sessions expire after 30 minutes, with cleanup
on the next MCP request. Token file location and format remain unchanged.
