# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.4] - 2027-01-01

### Fixed
- Confirm shown cycle recoveries via `/v2/cycle/{cycleId}/recovery` whenever `/v2/recovery` is truncated across mixed-sign cycle IDs; withhold unconfirmed page-1 recovery records when direct lookup fails or returns invalid data, and report unread recovery history.
- Preserve workout count, scored count, `totals_complete: false` and sport breakdown in `get_weekly_summary` when the sole workout of a week is marked `SCORED` with a null score payload, matching `get_daily_metrics`.
- Reject unknown arguments (`additionalProperties: false`) across all 20 standard tools and all 5 aggregate tools for full input-schema parity between stdio, HTTP and Dot Bridge.
- Map `_meta.reason = "request_limit"` to a dedicated local request-limit message in Dot Bridge, mark `whoop_cloud_connection_test` with `readOnlyHint: true`, and document pending device authorization storage in `begin_whoop_connection`.
- Document that `compare_periods` allows a started period to extend past today using only observed days, and add an explicit `data_quality.limitations` note when it does.
- Exclude `worklog/` from Docker build contexts via `.dockerignore`.
- Pin `actions/checkout` and `actions/setup-node` in `.github/workflows/ci.yml` to the exact commit SHAs used in `.github/workflows/release.yml`.
- Remove em and en dashes from MCP tool, resource and prompt text and active project documentation.

## [0.7.3] - 2026-12-30

### Fixed
- Keep current-cycle and latest-workout snapshots consistent across page boundaries; omit uncertain values when a required page cannot be read.
- Preserve independent measurements when a scored record is missing its score payload.
- Validate collection arguments and range boundaries consistently, including literal ISO years below 100.
- Make Dot Bridge discovery and tool listings compatible with its advertised MCP protocol.
- Enable root test compatibility on the minimum supported Node.js version (22.12).

### Documentation
- Clarify collection pagination, protocol compatibility and the MCPRush listing.

## [0.7.2] - 2026-12-29

### Added
- Downloadable release archive with build provenance attestation, verified before publication.
- A persistent per-app request budget covers data reads, retries and token exchanges in the same data directory.
- Analytical tools agree on disputed cycle dates and equivalent ISO offsets, and report failures of the local date source. Latest resources follow cursors past empty pages and invalid items.
- New README for this fork, with a synthetic illustration instead of screenshots, and a `SECURITY.md` that describes the remote connector. A test compares the settings, tools and links they name with the code.
- Optional Dot Bridge in `adapters/dot-bridge/`: source, setup guide and synthetic tests of an owner-private ChatGPT Sites adapter that connects through the device authorization. No hosted instance and no address, key or project ID is included.
- Every approved agent has its own connection, kept in `connections.json` beside the WHOOP tokens and apart from them. The owner lists connections at `GET /connections` and ends one with `DELETE /connections/{id}`; an agent ends its own at `/revoke` (RFC 7009). The other agents and the WHOOP authorization are not touched.
- `get_recovery_collection` says in `warnings` how many nights of a page are unknown, because WHOOP did not return their sleeps.
- RFC 8628 device authorization for headless trusted agents: one-time user code, explicit password approval, bounded grants, rate-limited polling, and read-only resource-bound tokens. Existing browser OAuth remains unchanged.
- Dynamic OAuth client registration for trusted MCP agents, including native loopback and official ChatGPT callbacks. Legacy Claude configuration stays valid, dynamic grants remain resource-bound, and no new WHOOP scopes are requested.
- Direct read-only WHOOP lookups for cycle sleep, cycle recovery and historical activity ID mapping. Standard mode exposes 20 tools; aggregate mode remains unchanged.
- Daily metrics include missing sleep-recording time, individual sleep-need components, cycle completion and per-source quality.
- Scope and current API coverage documented from the official OpenAPI specification on December 25, 2026.
- `WHOOP_REDIRECT_URI` is now honoured, and `CALLBACK_HOST` / `CALLBACK_TIMEOUT_MS` configure the first-run OAuth callback, so authorization can complete behind a cloud proxy.
- A broken output contract names the mismatched fields — paths and type messages only, never values — instead of a bare "did not match" error.
- Warnings are logged for every rejected `/mcp` request from an authenticated client (status, JSON-RPC method, session and protocol-version metadata) and for every tool call that ends in an error (tool name and the kind of failure). Params, results and health values are not logged.
- `get_daily_metrics`: one row per WHOOP cycle, named by the day you woke up, with every daily metric WHOOP exposes (recovery with HRV, resting HR, SpO2 and skin temperature; sleep stages, need, performance, efficiency, consistency and respiratory rate; naps; day strain; energy in kJ and kcal; heart rate; steps; workouts). Nine main metrics are flagged high or low against mean ± 2 SD of your previous 30 days.
- Steps: the cycle's `step_count` (added by WHOOP on 2026-09-23) is validated, shown in `get_today` and `get_calendar`, and available to `get_trend`.
- `get_trend` covers SpO2, skin temperature, respiratory rate and steps.

- A call that fails in the tool names its kind in `_meta.reason`, such as `invalid_dates` or `whoop_unreachable`, for a client that has words of its own for it. Arguments that do not fit the input schema never reach the tool: they are refused with error `-32602` and no reason.
- The Dot Bridge offers only the tools that its server has confirmed, so five in aggregate mode with the descriptions of that mode, and says what kind of failure a read met. A connection whose server has not said what it has gets the commands of the bridge only; `whoop_connection_status` asks again. A saved connection that can no longer be read, after a change of the encryption key, is reported as `unreadable`; only an explicit `forget_whoop_connection` removes it. That command used to fail with all others.
- `doctor` checks the redirect URI and the callback timeout, and `setup --verify` signs in with the settings that the client gets.

### Changed
- An authorization code that comes a second time, from the same client and with its verifier, ends the connection made with it, as RFC 6749 (4.1.2) advises. It was only refused.
- The log and `doctor` warn of an `MCP_AUTH_TOKEN` or `MCP_JWT_SECRET` shorter than 32 characters, without showing it. The server starts with it as before. Tokens that `/mcp` refuses leave one line a minute at most, with their number.
- CI builds the Docker image and starts it once, and may only read the repository. Releases are created with GitHub's own command instead of an action of somebody else.
- **Breaking:** a trend needs four measured days. With fewer, the direction is null in `get_trend` and `get_weekly_summary`; `get_trend` keeps the values, and from two measured days on their statistics. This is a rule of this server, not a WHOOP standard.
- **Breaking:** in aggregate mode a figure that rests on fewer than four measured days, nights or scored workouts is null. The average of one day is the value of that day. README says why this is still not anonymity.
- **Breaking:** a `CALLBACK_TIMEOUT_MS`, `WHOOP_MCP_DISABLE_RESOURCES` or `WHOOP_REDIRECT_URI` that cannot be understood stops the server, `setup` and `doctor`. `CALLBACK_TIMEOUT_MS=5m` was read as 5 ms.
- **Breaking:** "last 7 days" means seven dates with today as the last, as in the analytical tools; it covered eight. The analytical tools refuse a period that begins after today in the same words.
- The image leaves `MCP_PORT` unset, so the `PORT` of a platform counts. Its health check asks at the port at which the server listens.
- Package links, the MCP name, issue templates and release notes point to this repository. The package is marked private, because the npm name belongs to the original project; its npm workflow, registry manifest, website and release agent are removed. The GitHub Actions run on their current major versions.
- `setup` connects clients to the server of its own folder. It used to write configurations that start the npm package of the original project. An existing Claude Desktop entry that runs the npm package of the original project is changed over with its settings kept and the previous file saved, and `WHOOP_REDIRECT_URI` is passed on.
- **Breaking:** connector tokens issued before connections were stored are refused, because nobody could end them. Each agent signs in once with the connector password. Client registrations, `MCP_AUTH_TOKEN` and the WHOOP authorization stay as they are.
- **Breaking:** `/mcp` answers 403 to an `Origin` that is not accepted, as the MCP specification requires. Accepted are `https://claude.ai`, `https://claude.com`, `https://chatgpt.com`, the server's own address and `MCP_ALLOWED_ORIGINS`; a request without `Origin` passes. Each refused origin is logged once.
- Upgrade existing production and development dependencies to security-fixed versions without `--force`. Vitest 5 requires Node 22.12+ or 24, so the Node 20 CI leg and package support are retired; current Railway Node 22 image is retained.
- `get_daily_metrics` reports a day whose cycle record is missing or invalid from its sleep and recovery, with `cycle_complete: null`; one broken cycle used to remove the whole day. When the sleep source fails, recovery is found by its cycle, and `warnings` says in plain words what is missing.
- `get_daily_metrics` norms cover the 30 days before the last day of the period. That day was part of the norm it was shown against, so the norms disagreed with the flags in the rows.
- `get_calendar` shows the same values as `get_daily_metrics`: days are local days named by the end of the main sleep, also in the grid itself; `sleep_hours` is time asleep, with `time_in_bed_hours` beside it; `cycle_complete` marks the day that is not over, whose strain and steps stay out of the averages. A failed source leaves nulls and a warning instead of no answer, and `data_quality` says what the grid rests on.
- `get_weekly_summary` counts seven local days named by the end of the main sleep, where a UTC week could take in an eighth night. `average_duration_hours` is time asleep, with `average_time_in_bed_hours` beside it; the strain of the day that is not over is left out; averages without data are null instead of 0; workout figures are null while no workout has a score, and `scored_count` and `totals_complete` say when they are partial; the trend respects missing days. `week_start` and `week_end` are dates. Warnings use plain words and appear in aggregate mode as well, together with `data_quality`.
- `compare_periods` compares local days named by the end of the main sleep. Periods are dates with a whole number of days (it used to say 6.999999988), sleep is time asleep, and the strain of the day that is not over is left out. A period without data has null averages and no change, where it used to read as a fall to zero. All nights of a 90-day period count; it used to stop at 100 records without saying so. `warnings` and `data_quality` say what each period rests on, in aggregate mode too.
- `get_trend` returns exactly the days asked for, as local days with their `dates` (14 days used to give 15 values). `sleep_duration` is time asleep, strain and steps of the day that is not over are left out, the slope is a change per day with missing days counted, and all nights of 90 days are read; it used to stop at 100 records without saying so. Too little data gives `status: "insufficient_data"` instead of "An unexpected error occurred". `warnings` and `data_quality` are present in aggregate mode too.
- `get_today` picks the sleep and recovery of the current cycle by the rules of `get_daily_metrics`. When the sleep or the cycle source fails, a recovery that can still be tied to today is shown; it used to disappear. The longer part of a broken night is shown, with its recovery. A cycle left open for over two days is `stale`, where it used to be reported as today's strain. Steps are shown while the cycle waits for its score, so `day_strain` and `energy_burned_kj` can be null. `date` names the local day. After midnight, before the next sleep, `last_recorded_night` keeps the latest night with its own date and the states of its scores, and a cycle that opens before midnight no longer hides today's night. A recovery scored before its sleep is shown.
- `get_sleep_debt` covers whole local days, today included. With `start` it used UTC days, which far from Greenwich lost the first night and took in one after the last; without it, a night from the day before the period could slip in. `period` holds dates, and `warnings` names a source that is not whole.
- `get_baselines` rests on the days and values of `get_daily_metrics`: 30 days are the 30 local days before today, where a rolling window gave 29, and stay so while today has no value yet. `latest_date` dates the latest value. When cycles cannot be read, recoveries are tied to their sleeps instead of being dropped. `period` holds dates, and `warnings` names a source that is not whole.
- **Breaking:** `workouts.total_strain` of `get_weekly_summary` is replaced by `average_strain` and `max_strain`. WHOOP strain is not a linear scale, so a sum of strains means nothing. The `workout_recap` prompt no longer asks for total strain.
- **Breaking:** `strain.change_pct` of `compare_periods` is replaced by `strain.change_points`, the difference in points, for the same reason. `direction` is the sign of that difference, without a threshold.
- The notes in `data_quality` and the README say which figures are WHOOP's and which are this server's own statistics. Aggregate mode keeps these notes, where it used to drop them.
- `get_weekly_summary`, `get_calendar`, `compare_periods` and `get_trend` say with `measured_days` on how many days each average rests.
- Today is told by the offset of the latest cycle, sleep or workout that was read; the offset of an open cycle begun before a flight used to win. A day taken twelve hours after the start of a cycle, when its sleep is unknown, is called approximate.
- A day with two WHOOP cycles counts once in the norms of `get_daily_metrics` and in `get_baselines`, by its main sleep, as in the other averages.
- Descriptions and notes promise what the tools do. `get_daily_metrics` has one row per cycle, so `period.days` counts rows, and names the metrics it judges against a norm; `get_trend` has statistics from two measured days on; `compare_periods` says what a time as a bound means; a note tells that `records_used` counts scored records only. The values and the fields of the answers are the same.
- **Breaking (library use):** `createHttpServer` requires a `createMcpServer` factory, and `HttpServerResult.transport` is replaced by `sessionCount()`.

### Fixed
- **Breaking:** `setup` changes nothing and says why when it cannot tell what an existing Claude Desktop entry restricts: one that starts another program or script, has other Node.js options, or names an env file that cannot be read or has no full path. The same holds for a configuration that cannot be read at first: it was taken for a missing one. It wrote a new entry and lost the restrictions. `--env-file path` and `--env-file-if-exists path` are read like the forms with `=`; they were taken for another program.
- `setup --verify` calls the client ID and secret accepted only when WHOOP gave tokens to them in this run, also while the profile is read. It compared access tokens, so a renewal by another process counted too. It ends with an error when new tokens could not be stored; it reported success and lost them.
- `setup` passes `WHOOP_MCP_PRIVACY_MODE` and `WHOOP_MCP_DISABLE_RESOURCES` on to every client and never loosens an existing entry. It dropped them, so a client got all records although the shell asked for aggregates. `setup --verify` prints nothing of the profile.
- Logs hold no arguments, dates or record ids of a call. The text of an error quotes them, and the WHOOP client logged whole addresses.
- On Windows the first sign-in opens the whole WHOOP address. It ended at the first `&`, so WHOOP was asked without a client ID.
- Only an answer with the right `state` ends the wait for the WHOOP callback. Any request at that path ended it.
- Servers that share one token file renew the WHOOP token one at a time, behind `tokens.lock`. Two of them could use the same refresh token, and the second was asked for a new sign-in. A process that runs keeps its lock however old it is, one that has ended loses it at once to exactly one other, and where no lock can be had nothing is sent. An old lock whose process still runs is reported within seconds, with what to do.
- A refresh token is sent to WHOOP once, also after a crash. `tokens.sent` notes it before the request, as a digest. When the connection breaks or the answer is a server error (any 5xx), nobody knows whether it was used: the server asks for a new sign-in and does not send it again. A request that never left, or that was refused (4xx) for another reason than the token, may be repeated.
- A token file or a lock that another program, such as a virus scanner, keeps busy for a moment on Windows is replaced or removed at the next attempt. A lock that stayed kept every other client out.
- A late write never replaces the tokens of a newer sign-in. A process whose disk had failed wrote its older tokens over them.
- Errors and logs name the OAuth error of WHOOP by its standard name only. The free text of the answer was repeated in both.
- A redirect URI at `[::1]` gets its answer. The server that waits for it listened at `127.0.0.1` only.
- The token directory gets `0700` also when it was there before, such as a mounted volume.
- A night whose sleep cannot be read is dated by the time its recovery was written; twelve hours after the start of a cycle could be the next day. While that day is only an estimate, `get_today` gives the recovery in `last_recorded_night` with `date_estimated: true`, not as today's. Rows of `get_calendar` and `get_daily_metrics` carry the same mark.
- Every tool tells today by the same records, counts a record that came in two versions once, and leaves out records and ends of cycles from the future.
- A longer sleep that WHOOP cannot score no longer hides the scored one of that night. One that still waits for its score does: a part must not pass for the night.
- The same holds between two cycles that end on one day. The shorter scored sleep told that day in the calendar, trends, averages, norms and sleep debt until WHOOP had scored the longer one; now the day has no sleep until then. Which of two is longer is measured from falling asleep to waking up in both cases. Of two as long the one that ended later counts, then the lower id; the order in which WHOOP listed them used to decide within one cycle.
- A date, a month or an expression such as "yesterday" as the `end` of a collection takes in all of its last day. It was sent as the last millisecond of that day, and WHOOP leaves out the moment given as `end`. A time that is given is sent as it is.
- `get_today` keeps the last workout when no cycle can be shown.
- `data_quality` of `get_daily_metrics` speaks of the days shown, not of the whole history behind the norms.
- The `health_check` prompt asks `get_today`. It sent the assistant to resources that can be of another day or switched off.
- `setup` puts new files that only their owner may read in place of the Claude Desktop configuration and its backup. An older backup was written over and kept its permissions, although it holds the credentials.
- The command that `setup` prints for Claude Code put the credentials behind `--`, so the server got them as arguments and started without them. On Windows the printed commands now suit PowerShell: quotes, spaces and `--` arrive at the client as they should.
- A connector refresh token counts once across restarts too, and a second use ends its connection, and only that one (RFC 9700, 4.14.2). Used tokens were remembered in memory only, and the newer token went on after a replay.
- An MCP session answers only to the connection that opened it, also after its token was renewed. Any valid token could use any session whose id it knew.
- A connection that ends takes the calls with it that wait in the queue or whose body is still arriving, and the sessions that are being set up. Tokens are checked again right before a call is served.
- An authorization code is used up only by a request that is right in every part and whose connection was stored. A wrong client or redirect address, or a full disk, used to cost the agent its approval; the same goes for a device approval.
- The `resource` of a request is compared for every connector client, at `/authorize` and at `/token`. The static client could name any.
- Logs hide tokens, passwords, authorization codes and e-mail addresses in their usual forms: in the message, in nested fields, in error texts and in what the process prints as it ends. Only a few top-level fields were hidden before. A secret that stands in a text without a name cannot be recognised.
- A refreshed WHOOP token is checked before it replaces the stored one. If it cannot be written to the disk, the server goes on with it in memory and repeats the write, never the refresh: WHOOP accepts a refresh token once. A failed write at startup used to start a new authorization.
- A WHOOP that cannot be reached no longer starts a new authorization. The server starts with the last known token and refreshes it once WHOOP is back. Of the refusals only `invalid_grant` asks for consent; for any other OAuth error the message names the settings to check.
- When WHOOP renews an access token without a new refresh token, the used one is no longer stored as if it were good. The access token is used until it runs out, and the log says at once that a new authorization is needed.
- Refreshing asks for `offline` access, as WHOOP documents, and gives up after 60 seconds. The token file is on the disk before it replaces the old one.
- Errors say what is known: "check your internet connection" is gone, and while WHOOP cannot be reached nobody is sent to reconnect. An answer that breaks off counts as a network error.
- A read that WHOOP answers with a 5xx is repeated once, a second later.
- `get_recovery_collection` orders the records of a page by the night they belong to, newest first. WHOOP orders them by signed cycle id, so once ids turned negative the oldest night of a page could come first. This takes one more request for the sleeps of that page, and at most twelve more for sleeps that are not on it.
- `get_today` asks for a recovery by its cycle when the first page does not hold it.
- Calls sent together no longer fail: five run at a time, twenty more wait for up to 30 seconds, and only then comes a 503 with `Retry-After`. Standing streams have a limit of their own and take no place from calls. A client that hung up while its token was checked kept its place for good.
- A page cursor that WHOOP hands out twice ends the reading and is reported as truncated, and a record served on two pages is counted once.
- `get_today`, `get_baselines`, `get_sleep_debt` and `get_daily_metrics` report WHOOP's own error when nothing can be read. A WHOOP outage used to say "Check your internet connection".
- A request with an unparsable path such as `GET //` is answered with 400. It ended the server process without authentication, and the first-run OAuth callback server the same way. Any other error while handling a request is answered with 500 and logged.
- `get_weekly_summary` orders recoveries by date before fitting the trend, as `get_trend` already does. A week of rising recovery read as declining, and a falling one as improving.
- Null SpO2, respiratory rate and sleep performance, efficiency or consistency are accepted as missing measurements. One null failed the whole collection, dropped the record from `get_today`, `get_daily_metrics` and `get_baselines`, and counted as zero in the `get_weekly_summary` averages. A week without a single performance or efficiency measurement reports null there instead of 0%.
- A connector refresh token is consumed only after the whole request is validated. One request with a wrong scope or resource used up a valid token, and the client had to be authorized again.
- The connector answers an expired, reused or foreign refresh token and a bad authorization code with 400 `invalid_grant`, a scope outside the grant with `invalid_scope` and another resource with `invalid_target`. All of them were 500 `server_error`, so an agent could not tell that it had to sign in again.
- Preserve scored recovery records when WHOOP sends null skin temperature. Accept signed v2 cycle IDs in all direct cycle lookups.
- Keep recent open cycles visible across midnight without changing wake dates or counting rows twice; correct the personal norm notation.
- Show the validated OAuth callback destination and application type on the consent page, without changing token or grant validation.
- Daily metrics distinguish failed, invalid or truncated activity sources from confirmed zero counts; stale records no longer shift the requested period. Historical requests no longer read all newer rows. Open cycles do not affect completed-cycle step or strain comparisons.
- Accept the documented `Z` timezone offset. Honor the WHOOP rate-limit reset header and stop retrying if its reset exceeds the bounded wait.
- The HTTP transport serves concurrent MCP sessions with one transport and server per session id. A single shared transport served one session only, so the claude.ai connector's second client got 400.
- A normal start no longer reads as five errors in the log of a hosting platform: the lines go through the logger with their level, and "started on stdio" is gone, which was also printed over HTTP. A refreshed WHOOP token is logged once instead of twice.
- `doctor` reads the settings by the rules of the server and has checks for logging and for the OAuth connector, and says whether the connector is `on`, `off` or `invalid`. It called a setup ready with ports, log settings, Node versions, connector passwords and public addresses with which the server does not start or is not supported.
- The first WHOOP sign-in comes back to the port it is sent to: the one of a local `WHOOP_REDIRECT_URI`, and behind a proxy or in a container the one of the HTTP server (`MCP_PORT`, then `PORT`). It was port 3000 whatever the settings said. A redirect URI that cannot work is refused before the browser opens, and the first requests after the sign-in no longer get a 404 from the server that waited for it.
- `setup --verify` says whether WHOOP checked the client ID and secret. A saved sign-in that has not run out yet answers whatever was entered, and that was reported as verified credentials. It also signs in at `WHOOP_REDIRECT_URI` instead of always at the default address.
- `setup` says so when new WHOOP tokens could not be written to the disk. It used to end as if they were stored.
- An unknown or expired session id is answered with 404, as the Streamable HTTP spec requires, so clients start a new session after a restart instead of failing until reconnected.
- Protected-resource metadata is served at `/.well-known/oauth-protected-resource/mcp` as well as the root path (RFC 9728).
- The Docker entrypoint takes ownership of the token directory, pins `HOME`, and drops to the `node` user, so a root-owned volume works without running the server as root.
- Collections whose last page carries `next_token: null` are handled: `get_baselines` and `get_sleep_debt` no longer mark every source invalid, the collection tools no longer fail on their last page, and pagination no longer reports false truncation.
- Workouts with null `distance_meter` and altitude fields (e.g. strength training) are no longer rejected.
- Preserve both the live-observed 0–1 and official OpenAPI 0–100 workout recording scales; `get_today` normalizes them, and documents ambiguity at the boundary.
- An unrecognised date argument returns the parser's message listing the accepted forms, instead of "An unexpected error occurred", so the model can correct the call rather than report the API as failing.
- Dates without a timezone offset are resolved before querying WHOOP, which answers 404 to them. A date (`2026-09-13`) means that whole UTC day; a date-time without an offset is UTC, and one given to the minute is completed with seconds. This affected the collection tools, `get_weekly_summary` and `compare_periods` — the last failed on the `YYYY-MM-DD` form its own schema advertises.
- WHOOP 400/404/422 responses tell the caller to check the IDs and dates instead of "Retry later or verify authorization", which made a rejected argument read as an outage.
- Tool-failure log entries keep their reason under `error`; Railway drops a JSON `message` key from log attributes.
- Requests that hit 401 together share one token refresh, and a request whose 401 arrives after another request already refreshed retries with the new token. WHOOP refresh tokens are single use, so `get_today`'s four parallel requests raced four refreshes on the first call after the hourly expiry: the losers came back `fetch_failed`, and a lost race could burn the stored refresh token. Failed refreshes are now logged.
- Undocumented fields inside score objects (recovery, sleep with its stage summary and sleep need, cycle, workout with its zone durations) are passed through instead of silently stripped.
- `get_today` finds the current cycle as the one open now. It required a cycle that started on today's local date, but a cycle opens at bedtime, so with a bedtime before midnight it reported the cycle stale and recovery missing while both were available.
- `get_calendar` puts each cycle's strain on the day you woke up. It keyed cycles by the UTC date they started, so with a bedtime before midnight every day's strain sat one row early, beside the wrong sleep and recovery.
- `get_trend` orders points by date before fitting. WHOOP returns collections newest first, so every slope ran backwards and a confident rise read as declining.
- `get_trend` direction follows each metric's polarity: a rising resting heart rate or respiratory rate is declining, and strain and skin temperature read rising or falling.
- `get_baselines` names the days it was asked for. It named the first and the last measured one, so in aggregate mode a short history gave away the date of a single measurement.
- A sleep, workout or cycle that ends no later than it starts is left out and counted as invalid. A recovery from the future, and a version of a record written in the future, are left out and counted as well.
- A cycle whose sleep cannot be read has one date in every tool. `get_trend` of strain and steps did not read the recovery that dates such a cycle, so after a day of sleep it could stand a day later than in `get_calendar`.
- `get_daily_metrics` counts the workouts of `current_cycle` in `data_quality`. They were shown, and the source was called missing.
- `get_today` gives every night the date that it has in the other tools. After a journey west across the date line it told the night of tomorrow's date as today's, while `get_calendar` showed the one before.
- `get_daily_metrics` compares a day with its norm at the two decimals at which the norm is told. It compared the exact value with rounded bounds, so an HRV of 58.4021 that was the same every day was called high each time, and any value within a rounding step of a bound could be.
- A value that repeats has itself as its mean, no deviation and no slope. The sum of many equal decimals is off by a rounding error, so `get_baselines` said `constant_baseline: false` with a deviation of 0.00000000000001.
- A value exactly at a limit is no longer judged by a rounding error. `get_trend` names no anomaly that lies exactly two deviations from the mean, as the fifth of five measured days with four equal ones always does, and no direction or higher confidence for a fit of exactly 0.4 or 0.7; `compare_periods` calls a change of exactly five percent unchanged, such as sleep of 8 and of 8.4 hours.
- Every tool tells the same today after days without a synchronisation. When the days that were read held no record, today fell back to UTC: far from Greenwich a table or an average ended a day early, and `get_calendar`, `get_weekly_summary` and `compare_periods` refused the local today as a day that has not come. A day that is named and has begun only in some places is now told by the latest record of any kind, workouts included.
- Today follows the newest record also when one of its measurements is broken, in every tool. Its time and offset are known then. `get_today` followed such a cycle or sleep and the other tools did not, so after a journey they could differ by a day; a workout was followed by none. The broken record gives no figure and is counted as invalid, as before.
- The prompts `weekly_health_review`, `sleep_analysis` and `workout_recap` ask every tool for the same local days, workouts included. They read a page of ten records beside a trend of thirty days and a summary of the calendar week. `workout_recap` asks for the recovery it speaks of and describes it, instead of judging whether a load is sustainable.
- A prompt never asks for a list of workouts by "last 14 days", which begins at a midnight in UTC: it held a day too many or lacked one beside the table of local days. `workout_recap` takes number, sports and strain from `get_weekly_summary` for the two weeks of the table, and `weekly_health_review` from the table. The latter refuses a number of `days` other than 1 to 90, and speaks of no trend for fewer than seven days.
- A broken record costs its own day only. One workout with an impossible value, read for the norms of the 30 days before, made the workouts of every day on show unknown, and a broken sleep of any date let in a recovery that has no night of its own.
- A night whose measurements are broken stays the night of its day, without figures. A short rest of the same night was told as the whole night, by `get_today` as well when the state of the record was the broken part.
- A recovery that names a daytime sleep never stands for the night, also when that sleep is broken. The broken sleep made it unknown whether the cycle had a night, and the recovery was let in.
- `data_quality` counts a broken record as invalid only where its day is shown, or where nothing tells its day. A source is called invalid, not missing, when the days shown have only broken records of it.
- Of two versions of a record the latest holds, whether or not it can be used, in every tool and in whatever order WHOOP lists them. A broken version was thrown away before the versions were compared: a broken latest one left the figures of the earlier one standing, while `get_today` said nothing, and a broken earlier one made the workouts of its day and week unknown.
- What a broken latest version of a sleep still tells of itself holds as well: whether it was of the daytime, its cycle, and its times when they are possible. Only the rest is taken from the version before. A sleep corrected to one of the daytime, in a version with a broken time, brought its recovery back.
- Of versions written at the same time the sound one counts, for its figures and for the local time by which today is told. When sound ones differ, nothing says which holds: only what all of them agree on is told, and the record counts once as invalid. Its figures are left out, and a disputed kind of sleep, cycle, time or offset is unknown, together with the day that rests on it. The one that WHOOP listed first was told, or the one whose keys sorted first.
- `get_today` finds the night when versions of a short sleep fill the first page. It reads further pages until it holds all of the newest records and of the nights on show, up to the limit of the other tools, and says when that was not enough or a page failed. On an ordinary account it asks for no more than before.
- An empty or unreadable first page with a cursor to the next one no longer passes for the end of a collection. `get_today` showed a night of yesterday as that of today when the workout that tells the new time zone stood on the second page, and it and the tools over several days took the wrong day for today. When cycles, sleeps, workouts or recoveries cannot be read far enough, `get_today` names each of them.
- Figures of a record that contradict each other are left out by every analytical tool and named in `warnings`: more sleep than time in bed, a need for sleep below zero, an average heart rate above the highest. The direct read tools give the record as WHOOP does.
- A record served twice with its keys in another order counts once against the limit of records.
- The averages of `get_calendar` are rounded once. An average of sleep hours came from hours that were rounded already and could miss by a tenth, and a tie could be rounded down.
- **Breaking:** `MCP_TRUST_PROXY`, `MCP_DYNAMIC_CLIENTS` and `MCP_DEVICE_AUTH` take `1`, `true`, `0` and `false` like `WHOOP_MCP_DISABLE_RESOURCES`, and any other word stops the server. `MCP_TRUST_PROXY=true` did not count, and `MCP_DEVICE_AUTH=0` turned nothing off. `doctor` finds such words.
- A failed read of a resource is reported through the logger. It was a plain line, which hosting platforms show as an error.
- Records are taken for versions of each other only by an id that WHOOP could have given. Two sleeps with an empty id passed for one.
- An empty `start` is refused as an invalid date by `get_calendar`, `get_daily_metrics` and `get_sleep_debt`, as by the other tools. They answered for their default days.
- `setup --verify=false` does not verify. It signed in like `--verify`. Any value other than `true` and `false` is refused, after a space as well.
- The Docker command in the Dockerfile lets the first WHOOP sign-in come back into the container and keeps it on a volume.

## [0.7.0] - 2026-09-10

**Trustworthy Personal Analytics**

### Added
- `get_baselines`: personal percentile bands with baseline self-exclusion, calibration filtering, minimum sample counts and explicit truncation.
- `get_sleep_debt`: observed nightly deficits, separate WHOOP standing debt, circular local-clock consistency and bounded nightly output.
- Output schemas and equivalent structured/JSON-text results for all 16 tools.
- Process-level aggregate privacy mode with a five-tool allowlist, explicit projections and no raw resources or incompatible prompts.
- Local-only `doctor` command with JSON output and stable exit codes.
- Site release overview covering personal analytics, current-day safeguards,
  aggregate privacy and diagnostics, with installation instructions for 0.7.0.

### Fixed
- `get_today` now matches recovery to the current cycle and primary sleep, checks score states, skips naps, and does not substitute older data for pending or invalid current sleep.
- Accept nullable provider score objects and open-cycle end timestamps.
- Tool/resource errors no longer expose provider bodies or arbitrary internal messages.
- Targeted compatible dependency refresh clears runtime and high/critical audit findings. Three moderate development-only Vitest findings remain; a major test-runner migration is deferred.

### Compatibility
- `get_today.sleep.total_hours` retains time-in-bed semantics; new `time_in_bed_hours` and `asleep_hours` are explicit. Summaries use asleep time; missing optional sleep percentages now return null instead of zero.
- New current-day/analytics metadata labels data quality and recorded-offset day attribution. Calendar/weekly-summary UTC grouping remains unchanged.
- Aggregate mode intentionally reduces capabilities and output detail. Standard remains the default. No new runtime dependency, OAuth scope, WHOOP endpoint or health-data storage was added.

### Verification
- 750 → **797 tests** across 43 files, including real stdio subprocess and authenticated HTTP tests with synthetic WHOOP data.
- Line coverage: **95.61% overall**, **98.84% API**, **99.18% auth**. Lint, typecheck, build and source/test formatting pass.
- Runtime dependency audit: zero findings. Three moderate development-only Vitest entries remain; no major-version migration or risk suppression was applied.
- Manual desktop-client smoke test confirmed passed by the release owner on 2026-09-10; publication authorized. Automated transport tests do not replace client UI verification.

## [0.6.1] - 2026-08-08

### Fixed
- **Token refresh path recovered for non-JSON 401 responses** (#219) — `parseErrorBody()` now reads the response body once and parses JSON from the captured text, preventing undici's `Body is unusable: Body has already been read` failure that previously blocked 401 refresh handling.
- **Refreshed access token now persists across subsequent client calls** (#219) — after a successful 401 refresh, the client stores the new token for future requests to avoid repeated `401 -> refresh -> retry` cycles.

### Test count
- 748 → **750** (+2 regression tests for #219). Full suite, lint, typecheck, and build pass.

## [0.6.0] - 2026-06-13

### Added
- **Setup wizard supports Codex & GitHub Copilot** — `whoop-ai-mcp setup --client=codex` prints a `codex mcp add` command (registers the server in `~/.codex/config.toml`) and `--client=copilot` prints a `code --add-mcp` command for GitHub Copilot in VS Code. Both reuse the same shell-quoting as the Claude Code path; the interactive prompt now offers all four targets.
- **Shared in-memory cache (`MemoryCache`)** — generic LRU + TTL cache (`src/cache/memory-cache.ts`) backing both MCP resources and read tools. Opt-in per request via `client.get(path, { cache: true, ttlMs })`. TTLs: profile 1 hr, recovery/sleep 5 min, cycle 2 min; date-range collections stay uncached. Cache keys are normalized by path with alphabetically-sorted query params (no tokens in keys), concurrent identical requests are de-duplicated (stampede prevention), and the whole cache is cleared on token refresh. `get_today` now serves from the same cache, so a warm cache makes zero API calls.
- **Write-safety preview pattern (`withPreview`)** — future-ready two-phase preview/confirm utility (`src/tools/write-safety.ts`) with `WritePreview<P>`, `WriteReceipt<R>`, and `WriteResult<P, R>` types. `confirm: false` returns a preview with a generated UUID v4 `idempotency_key`; `confirm: true` executes the write and echoes the same key for safe retries. No write tools are registered (WHOOP exposes no public write endpoints yet).

### Changed
- **Removed legacy `ResourceCache`** — resources now delegate caching to the shared `MemoryCache` via the API client. `registerResources` and `createWhoopServer` no longer return a cache handle.

### Test count
- 716 → **748** (+32). MemoryCache 97.75% / write-safety 100% line coverage. Lint, typecheck, build clean.

## [0.5.2] - 2026-06-03

### Security
- **OAuth `openBrowser` URL scheme validation** (#151) — reject non-HTTP(S) URL schemes (`javascript:`, `file:`, `vbscript:`, malformed URLs) BEFORE spawning the child process. Defense-in-depth; the URL is constructed from constants today.
- **OAuth callback `Referrer-Policy: no-referrer`** (#110) — added to all callback HTML responses so the auth code in the callback URL cannot leak via Referer. All four HTML response paths now flow through a single `HTML_RESPONSE_HEADERS` constant.
- **Token refresh error differentiation** (#111) — `refreshAccessToken` now wraps fetch in try/catch and raises `WhoopNetworkError` on transport failures; `authenticate`'s refresh catch block rethrows network errors so callers can retry instead of forcing the user through a full re-auth on transient DNS/connection issues.
- **Windows `cmd /c start` title guard** (#109) — verified the empty `""` title placeholder is in place; added a platform=win32 unit test to lock it in.

### Changed
- **BREAKING: `get_calendar` removes `workout_count` field** (#156) — the field was hard-coded to `0` (no implementation path that wouldn't add a workout API fetch). Removed from `CalendarDay` for honesty over backwards compatibility. No in-repo callers consumed it.
- **`get_calendar.start` is now the grid origin** (#154) — when provided, the grid iterates FORWARD from `start` for `days` days, clamped to today (no future days). Previously `start` only filtered the API query while the displayed grid stayed anchored at today. `period.start` in the response now equals the provided `start`.
- **YYYY-MM date inputs reject years outside 2010–2099** (#158) — typos like `0226-05` previously parsed as year 226 and returned empty WHOOP data. Now throws `InvalidDateExpression` with a clear message.
- **`get_calendar` throttles inter-page delay for large ranges** (#152) — `numDays > 30` now uses `interPageDelayMs=100` across all three paginated streams (recovery/sleep/cycle); `numDays ≤ 30` retains `0` (unchanged hot path). Mitigates 429 risk on 90-day requests.
- **`compare_periods` schema-level ISO 8601 validation** (#153) — all four date params now use a shared `isoDateString` schema with a clear error message instead of bare `z.string()`. Centralized `ISO_8601_REGEX` export from `src/tools/date-utils.ts`.

### Added
- **End-to-end MCP integration test over HTTP transport** (#161) — new `tests/transport/http.integration.test.ts` exercises `initialize` → `tools/list` → `tools/call get_profile` through the real SDK `StreamableHTTPClientTransport` ↔ `StreamableHTTPServerTransport` pair, with WHOOP API mocked at `globalThis.fetch`.
- **HTTP transport regression test** (#159) — verifies `activeConnections` counter cannot drift negative under repeated malformed JSON bodies; the malformed-JSON catch block now has an inline comment locking in the `res.on('close')` ownership invariant.
- **README privacy notes for analytical tools** (#99) — documents that `get_weekly_summary`, `get_trend`, and `compare_periods` return concentrated summaries derived from underlying records, with the `anomalies` array flagging deviations from your personal baseline. No new data exposure vs the per-record collection tools.
- **V3 platform spec audit pass** — `docs/specs/v3-platform-enhancements.md` revised with revision log, WHOOP API rate-limit assumptions section (#149), and tradeoffs / open decisions section (TD-1 webhook vs read-only #128, TD-2 self-issued JWT vs SDK ProxyOAuthServerProvider #150). 24 other spec-review issues verified already encoded.

### Test count
- 691 → **716** (+25 across 35 test files). Lint, typecheck, build clean.

## [0.5.1] - 2026-06-03

### Added
- **Setup wizard credential precedence** — `npx whoop-ai-mcp setup` now resolves WHOOP credentials from (1) `--client-id` / `--client-secret` flags, then (2) an existing `whoop` entry in the target Claude Desktop config (no rewrite, no `.bak`), then (3) `WHOOP_CLIENT_ID` / `WHOOP_CLIENT_SECRET` env vars, then (4) interactive prompts. With `--verify` and an existing config the wizard runs OAuth + profile fetch against the stored creds and prints `Existing config verified — no changes made` without touching the file.

## [0.5.0] - 2026-06-03

### Added
- **HTTP transport** — new `MCP_TRANSPORT=http` (or `both`) mode powered by the SDK's `StreamableHTTPServerTransport`. Bearer-auth via `MCP_AUTH_TOKEN`, `/health` endpoint with optional upstream WHOOP API status (`whoopApi: "ok"|"error"|"unknown"`), CORS via `MCP_ALLOWED_ORIGINS`, per-IP `/mcp` rate limit (default 100 req/60 s), SSE periodic re-validation (default 5 min), `MCP_TRUST_PROXY=1` for `X-Forwarded-For` parsing behind reverse proxies, and graceful SIGTERM/SIGINT shutdown.
- **OAuth 2.1 connector** — claude.ai web/mobile can now connect via PKCE S256. Set `MCP_CONNECTOR_PASSWORD` (≥12 chars) + `PUBLIC_URL` + `ALLOWED_REDIRECT_URIS` and the connector mounts on the same HTTP port. JWT signing key derived via HKDF from `MCP_AUTH_TOKEN` (or override with `MCP_JWT_SECRET`).
- **Docker image** — multi-stage `node:22-alpine` Dockerfile, runs as non-root, tini PID 1, native-fetch healthcheck. **58 MB compressed** (registry pull). Fly.io and Railway deployment guides in README.
- **CLI setup wizard** — `npx whoop-ai-mcp setup` walks through credential entry, writes/merges Claude Desktop config (with atomic `.bak` backup), or prints the equivalent `claude mcp add` command for Claude Code. Optional `--verify` flag runs OAuth + profile fetch end-to-end. Zero new runtime deps.
- **Structured logging** — JSON-lines logger to stderr with `LOG_LEVEL` (`debug`/`info`/`warn`/`error`) and `LOG_FORMAT` (`json`/`pretty`). Request correlation IDs flow through the WHOOP API client; 429s log at `warn` with `retryAfterMs`, timeouts at `error`, token refreshes at `info`, successes at `debug` with `durationMs`.
- **Hardening** — OAuth callback responses now include `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`. `openBrowser` uses `spawn` with arg arrays (no shell injection) and handles async error events gracefully in headless containers.

### Changed
- Test count: 502 → **687** (34 test files; coverage on new code: `src/cli` 90.93%, `src/logging` 100%, `src/transport` 94.63%).
- Node engine bumped to **>=20.0.0** (was >=18) — required for `AbortSignal.timeout` and modern `fetch` semantics.
- `src/index.ts` refactored to dispatch on `MCP_TRANSPORT` (`stdio` | `http` | `both`); the legacy stdio-only path is preserved as the default for backward compatibility.

## [0.4.0] - 2026-05-31

### Added
- **`get_today` composite tool** — single call returns today's recovery, last night's sleep, current strain, and last workout with a human-readable summary. Uses `Promise.allSettled` for parallel-with-partial-failure.
- **`get_calendar` grid tool** — day-by-day view of recovery scores, sleep hours, and strain for 1–90 day ranges. Includes recovery zones (green/yellow/red), averages, and sleep alignment to wake-up day.
- **6 new date expressions** — `"last N weeks"` (1–52), `"last N months"` (1–12), `"this quarter"`, `"last quarter"`, `"last year"`, and `"YYYY-MM"` month literals. All case-insensitive with proper edge case handling (Feb overflow, year wrap).

### Changed
- Tool count: 12 → 14
- Test count: 466 → 502
- All collection tools now accept the extended date expressions

## [0.3.1] - 2026-05-30

### Fixed
- Hardened OAuth callback responses with security headers (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`).
- Hardened Windows browser launch by adding the `start "" <url>` title guard in `openBrowser()`.

## [0.3.0] - 2026-05-29

### Added
- **3 Analytical Tools** — `get_weekly_summary`, `compare_periods`, `get_trend` for pre-computed health insights
- **3 Individual Record Lookup Tools** — `get_sleep_by_id`, `get_workout_by_id`, `get_cycle_by_id`
- **4 MCP Resources** — ambient health context (`whoop://v2/user/recovery/latest`, sleep, cycle, profile) with in-memory cache and TTL
- **5 MCP Prompts** — guided conversation starters (`weekly_health_review`, `sleep_analysis`, `recovery_trend`, `workout_recap`, `health_check`)
- **Auto-pagination utility** — `fetchAllPages` with safety caps (500 records, 20 pages max, inter-page delay)
- **Enhanced date handling** — all collection tools accept relative expressions ("today", "last 7 days", "this week", "last month")
- **Statistics utility** — mean, median, std deviation, linear regression, anomaly detection (pure TypeScript, no deps)

### Changed
- Collection tool descriptions updated to document relative date expression support
- Tool count: 6 → 12
- Resource count: 0 → 4
- Prompt count: 0 → 5
- Test count: 217 → 430+

## [0.2.0] - 2026-04-14

### Fixed
- **OAuth refresh tokens now work** — added `offline` scope to OAuth authorization request, enabling persistent refresh tokens across sessions (thanks [@efdavis](https://github.com/efdavis) — PR #34)
- **Tokens persist across Claude Desktop restarts** — fixed token storage so cached tokens survive server restarts without re-authentication
- **Hardened token validation** — improved shape validation for stored tokens and redacted file paths in log messages to avoid leaking usernames
- **Dropped Node 18.x from CI** — Node 18 reached EOL; CI now tests on Node 20 and 22
- **Fixed IPv6 test failures** — callback server tests now work correctly in IPv6 environments

### Changed
- Formatted all source and test files with Prettier (style-only, no behavior changes)
- 217 tests passing (up from 212)

### Added
- Security audit report #2 (`docs/security-audits/security-audit-2.md`)
- "Get a WHOOP" section in README with referral links

## [0.1.2] - 2026-04-12

### Added
- `SECURITY.md` — vulnerability reporting process, OAuth/token/API security design, known limitations
- `CODE_OF_CONDUCT.md` — Contributor Covenant v2.1
- `.github/workflows/ci.yml` — GitHub Actions CI pipeline (typecheck, lint, test, coverage, build) on Node 18/20/22

## [0.1.1] - 2026-04-12

### Changed
- Added Claude Desktop integration screenshots to README (server connected + live chat)
- Added MCP Inspector testing screenshots to README (OAuth grant flow + `get_profile` result)

## [0.1.0] - 2026-04-12

### Added

- **MCP server** with stdio transport for Claude Desktop and other MCP-compatible clients
- **OAuth2 Authorization Code flow** — browser-based authentication with automatic token refresh
- **Secure token storage** at `~/.whoop-mcp/tokens.json` with `0600` file permissions
- **6 MCP tools** for querying WHOOP health and fitness data:
  - `get_profile` — user's basic profile (name, email)
  - `get_body_measurement` — height, weight, max heart rate
  - `get_recovery_collection` — HRV, resting heart rate, SpO2, skin temp
  - `get_sleep_collection` — sleep stages, duration, respiratory rate
  - `get_workout_collection` — strain, heart rate zones, calories, sport type
  - `get_cycle_collection` — physiological cycles with strain and calorie data
- **Resilient error handling:**
  - Automatic retry with exponential backoff for rate limits (429)
  - Automatic token refresh on auth failures (401)
  - Clear, user-friendly messages for network errors
  - MCP-formatted error responses (tools never crash the server)
- **CLI entry point** — `npx whoop-mcp` with environment variable configuration
- **202 tests** with full coverage of auth, API client, tools, and error handling

[Unreleased]: https://github.com/shashankswe2020-ux/whoop-mcp/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/shashankswe2020-ux/whoop-mcp/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/shashankswe2020-ux/whoop-mcp/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/shashankswe2020-ux/whoop-mcp/compare/v0.5.2...v0.6.0
[0.2.0]: https://github.com/shashankswe2020-ux/whoop-mcp/compare/v0.1.1...v0.2.0
[0.1.2]: https://github.com/shashankswe2020-ux/whoop-mcp/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/shashankswe2020-ux/whoop-mcp/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/shashankswe2020-ux/whoop-mcp/releases/tag/v0.1.0
