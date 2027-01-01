<div align="center">

# WHOOP MCP

**Your recovery, sleep and activity. In the AI assistant you already use.**

[![CI](https://github.com/icefreedomes-tech/whoop-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/icefreedomes-tech/whoop-mcp/actions/workflows/ci.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-20c77a?style=flat-square&labelColor=111719)](LICENSE)
[![Read only](https://img.shields.io/badge/WHOOP%20API-read--only-20c77a?style=flat-square&labelColor=111719)](#privacy-and-security)
[![MCP](https://img.shields.io/badge/MCP-stdio%20%2B%20HTTPS-20c77a?style=flat-square&labelColor=111719)](https://modelcontextprotocol.io/)

<a href="https://mcprush.com/icefreedomes-tech/whoop-mcp"><img width="380" height="200" src="https://mcprush.com/badge/icefreedomes-tech-whoop-mcp/card.svg" alt="WHOOP MCP on MCPRush" /></a>

[Why MCP](#why-whoop-mcp) · [Quick start](#quick-start) · [What you can ask](#what-you-can-ask) · [Tools](#all-20-tools) · [Cloud deployment](#cloud-deployment) · [Privacy](#privacy-and-security)

![Illustrative health dashboard using synthetic test fixtures, not a real member account](images/readme-demo.svg)

<sub>Illustrative dashboard using invented test data from this repository. Not a real member's health record.</sub>

</div>

WHOOP MCP is an independent, open-source, read-only [Model Context Protocol](https://modelcontextprotocol.io/) server for the WHOOP Developer API. Run it locally or on your own HTTPS server. Connect an MCP-compatible assistant and ask about your own recovery, sleep, workouts, steps and personal trends in natural language.

This is a maintained fork of [the original WHOOP MCP project](https://github.com/shashankswe2020-ux/whoop-mcp). It is not an official WHOOP product and does not imply WHOOP endorsement. Install from this repository to use its changes. The upstream npm package and registry listing belong to the upstream project and may not contain this fork's code.

## Why WHOOP MCP?

The [official WHOOP API](https://developer.whoop.com/api/) is the source of the measurements. If you are building a single application and only need a few raw readings, using the API directly may be all you need. WHOOP MCP is for people who want to work with those readings across compatible AI assistants, without building and maintaining the same data and authorization logic in each one.

```text
Your WHOOP account
        |
   WHOOP API v2
        |
  Your WHOOP MCP server
   /         |         \
Local      Remote     Optional private
assistant  MCP client  cloud adapter
```

| What you need | Direct WHOOP API | WHOOP MCP |
|---|---|---|
| Read your data | Implement REST calls and OAuth in your application | 12 direct read and lookup tools |
| Understand your day | Join sleep, recovery, physiological cycles and workouts yourself | 8 analytical tools for daily metrics, trends, comparisons, baselines and sleep debt |
| Compare periods | Handle date boundaries, pagination, missing records and calculation rules in your code | Shared analytics, documented assumptions, sample sizes and data-quality indicators |
| Connect multiple assistants | Build or configure access separately for each application | One owner-controlled server, individual revocable OAuth grants for remote clients |
| Limit exposure | Design the data and access policy yourself | Read-only WHOOP access; optional aggregate mode exposes five analytical tools and no raw-record tools or resources |

**What this means in practice (synthetic examples, not real member data):**

- **Missing is not zero.** If the latest sleep has no score yet, a missing recovery measurement is not a recovery of 0%.
- **A day is not necessarily a calendar day.** If a completed physiological cycle has strain 11.4 and the current open cycle has strain 6.2, the current value can be shown as provisional without treating it as a final daily total.
- **Sleep deficit and sleep debt are different.** Compare a night's measured sleep with its need separately from WHOOP's reported accumulated debt.
- **One definition across assistants.** Use server-side calculations for the same period rather than having each assistant independently interpret the raw records.

The connector does not unlock private WHOOP endpoints, create new sensor measurements, or replace the WHOOP app. It adds reusable tools and analytical interpretation on top of the authorized API. The assistant still interprets the results; the project does not provide medical advice.

Personal baselines are calculated from your own records. An unfinished cycle can contain scored sleep and recovery, but its strain and steps are not treated as final totals in averages. Strain scores are nonlinear and are never summed or reported as percentage changes in effort.

## What you can ask

- "How did I sleep last night, compared with my usual sleep?"
- "Show my recovery and HRV over the last 30 days."
- "Compare my completed daily strain and sleep across two weeks."
- "How much sleep debt do I have, and how much did I miss this week?"
- "Show daily metrics for the last seven days, including missing values."
- "Summarize my workouts without adding their strain scores."

Choose a tool or ask in natural language. The assistant receives structured data and a text representation, with methodological limitations on analytical responses.

## Quick start

### 1. Create your own WHOOP Developer App

You need a WHOOP membership, your own developer application and permission to use the API under the [WHOOP API Terms](https://developer.whoop.com/api-terms-of-use/). Review the provider's rules and any necessary authorizations before integrating it with an AI service or redistributing it.

1. Open [WHOOP for Developers](https://developer.whoop.com/) and create an application.
2. For local setup, register the redirect URI exactly as `http://localhost:3000/callback`. To use another local port, put the same address into `WHOOP_REDIRECT_URI`; the path stays `/callback`. For a hosted service, register its own HTTPS callback URL instead.
3. Enable the read scopes: `read:profile`, `read:recovery`, `read:sleep`, `read:workout`, `read:cycles` and `read:body_measurement`. The server also requests the `offline` scope for token renewal.
4. Provide any privacy-policy or provider approval information required by the Developer Portal. Keep your client ID and client secret private.

### 2. Install this fork from source

Use Node.js 22.12+, Node.js 24 or a supported newer version matching the [package engine](package.json). CI tests Node.js 22 and 24. On Node.js 22.12 the root tests enable experimental SQLite for the bridge integration. Use Node.js 22.13+ or 24 for the separate adapter package.

```bash
git clone https://github.com/icefreedomes-tech/whoop-mcp.git
cd whoop-mcp
npm ci
npm run build
```

Copy the example configuration:

```bash
cp .env.example .env.local
chmod 600 .env.local
```

PowerShell:

```powershell
Copy-Item .env.example .env.local
```

Edit your own ignored `.env.local` file:

```dotenv
WHOOP_CLIENT_ID=<your-client-id>
WHOOP_CLIENT_SECRET=<your-client-secret>
WHOOP_REDIRECT_URI=http://localhost:3000/callback
```

Replace the placeholder values locally. Do not send secrets in a conversation, commit them, or copy them from another person's account. Restrict access to the file in your operating system.

Check configuration locally, without calling WHOOP:

```bash
node --env-file=.env.local dist/index.js doctor
```

It names each group of settings and says `pass` or `needs attention`. `private_token_file` needs attention until the first sign-in, and always on Windows, where file modes cannot show that the file is private.

### 3. Connect a local assistant

MCP local stdio runs on your computer. The `setup` command connects a client to the server you have just built:

```bash
node --env-file=.env.local dist/index.js setup
```

It asks for the client. For Claude Desktop it adds the server to the existing configuration, keeps the other servers and leaves the previous file beside it as `.bak`. For Claude Code, Codex and GitHub Copilot in VS Code it prints the command to run. The configuration, its backup and the command contain your client ID and secret, so keep them private. Only you may read the two files on macOS and Linux; on Windows they have the permissions of the folder they are in. After moving the folder write its new path into the entry: `setup` does not touch one that starts a program at another place.

`setup` hands `WHOOP_MCP_PRIVACY_MODE`, `WHOOP_MCP_DISABLE_RESOURCES` and the redirect and callback settings of this shell on to the client and says what the client will be able to read. It never loosens an existing entry of Claude Desktop: the stricter of the two privacy settings stays. It reads the env files that the entry names. When it cannot tell what an entry restricts, since that starts another program or its env file cannot be read, it changes nothing and says why. The other three clients keep their own configuration, which `setup` does not read, so run it with the restrictions you want.

To keep the secrets in `.env.local` only, add the entry for Claude Desktop by hand, with absolute paths and without replacing other servers:

```json
{
  "mcpServers": {
    "whoop": {
      "command": "node",
      "args": [
        "--env-file=/absolute/path/to/whoop-mcp/.env.local",
        "/absolute/path/to/whoop-mcp/dist/index.js"
      ]
    }
  }
}
```

On Windows use absolute paths with escaped backslashes in JSON, or forward slashes. The default configuration filename is `claude_desktop_config.json`. Restart the client, sign in through the browser when the WHOOP consent page appears, and ask for today's recovery. The server saves user-owned OAuth tokens for later runs.

Compatible clients can use the same local stdio command. Alternatively, inspect the server with the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npx @modelcontextprotocol/inspector node --env-file=.env.local dist/index.js
```

MCP Inspector installation and UI are separate from this project.

## All 20 tools

<details open>
<summary><b>Daily and analytical tools (8)</b></summary>

| Tool | Purpose |
|---|---|
| `get_today` | Today's recovery, sleep, current cycle and latest workout |
| `get_daily_metrics` | Recovery, sleep, activity and steps, one row per WHOOP cycle, the main ones judged against personal norms |
| `get_calendar` | Local-day calendar for up to 90 days, one row per day |
| `get_weekly_summary` | Weekly sensor summaries with sample counts |
| `compare_periods` | Compare two date ranges, both bounds included, though an end given as exactly midnight closes the day before; a started period may extend past today and averages use only observed days; strain changes in points |
| `get_trend` | Describe a selected metric over 7 to 90 days: statistics from two measured days on, a trend from four |
| `get_baselines` | Personal distributions over 14 to 180 days |
| `get_sleep_debt` | Nightly deficits, standing debt and sleep clock consistency |

</details>

<details>
<summary><b>Direct WHOOP reads and lookups (12)</b></summary>

| Tool | Purpose |
|---|---|
| `get_profile` | Profile of the authenticated member |
| `get_body_measurement` | Height, weight and maximum heart rate |
| `get_recovery_collection` | Recovery collection, with pagination |
| `get_sleep_collection` | Sleep collection, with pagination |
| `get_workout_collection` | Workout collection, with pagination |
| `get_cycle_collection` | Physiological cycles, strain, energy and steps when provided |
| `get_sleep_by_id` | One sleep record |
| `get_workout_by_id` | One workout record |
| `get_cycle_by_id` | One cycle (signed numeric ID) |
| `get_sleep_for_cycle` | Sleep linked to a cycle |
| `get_recovery_for_cycle` | Recovery linked to a cycle |
| `get_activity_id_mapping` | Supported v1-to-v2 activity ID mapping |

</details>

Date collections accept supported relative expressions (such as "last 7 days") or ISO 8601. Include the relevant local offset for precise date ranges. A date or an expression as `end` takes in its whole last day; a time is used as given, and WHOOP leaves out that very moment. When both bounds are supplied, the exclusive end must be later than the start. Pages contain up to 25 records. Pass the response field `next_token` as `nextToken` with the same filters to read the next page. Collection tools reject unknown arguments. Analytical tools explain incomplete data and do not silently make up missing measurements. `records_used` in their `data_quality` counts scored records only: steps, naps and the length of workouts can come from a record that still waits for its score. A night whose day is only an estimate, because its sleep cannot be read, is marked `date_estimated`, and `get_today` never gives it as today's.

Standard mode also offers four read-only resources and five prompts. Set `WHOOP_MCP_DISABLE_RESOURCES=1` to disable ambient resources; a value other than `1`, `true`, `0` or `false` stops the server. Alternatively use `WHOOP_MCP_PRIVACY_MODE=aggregate` to expose only the five aggregate analytical tools (weekly summary, comparison, trend, baselines, sleep debt), without raw record tools, raw resources or incompatible prompts. Figures based on fewer than four measured days, nights or scored workouts are null. Counts remain visible. A week with no workouts has zero workout energy. A week with only unscored workouts has unknown energy. Aggregate mode does not guarantee anonymity. Extremes can reveal a single measurement and overlapping periods can reveal more.

The three `latest` resources return the first record that passes the record schema in WHOOP order. They follow cursors past empty pages and invalid items, up to 20 pages. A repeated cursor, a failed read or only invalid items without a usable result means the resource is unavailable. An empty collection with no further cursor means no data.

If more versions of the current cycle or latest completed workout might follow on an unread page, `get_today` withholds the uncertain figures and reports incomplete history. A record marked `SCORED` with a missing score payload counts as invalid.

Tools use the most recent usable recorded offset to determine the local day. If a separate read for this offset fails, check `warnings` and `data_quality` before relying on the dates. Equivalent ISO instants and zero offsets agree. Trends and summaries use the same recovery fallback if a disputed sleep has no agreed wake day.

### WHOOP request limits

[WHOOP's default limits](https://developer.whoop.com/docs/developing/rate-limiting/) are 100 requests per minute and 10,000 per 24 hours per app. Configure the local rolling limits and warning percentage in [request-limits.json](src/api/request-limits.json) before building. The server and setup count every outgoing GET attempt, including retries and failed requests. As a precaution they also count token exchanges. WHOOP does not specify whether those share the same quota. Cache hits and callers waiting for the same in-flight read consume no extra attempts. Redirects are never followed.

The server logs a warning at 80% by default, at most once per window. At the limit it refuses further requests before sending. Tools report `request_limit` in `_meta.reason`. A damaged or inaccessible ledger also stops requests. Keep the private `whoop-usage-*.json` files in the server data directory across restarts. Each file uses a hash of the app ID in its name and stores only attempt and warning times. Processes sharing this directory coordinate locally. Separate machines or volumes do not share counters, so other clients can still cause WHOOP to return 429.

## Cloud deployment

This is a single-member personal server, not a hosted multi-tenant WHOOP service. Other users must deploy their own server and authorize their own WHOOP account. Use HTTPS for clients outside your own computer.

### Docker / Railway

The included [Dockerfile](Dockerfile) provides the HTTP transport and runs as the unprivileged node user after initialization. For an owner-controlled cloud deployment:

1. Deploy this source repository using your hosting platform's Docker integration.
2. Configure a public HTTPS origin that you control, such as `https://your-mcp.example`. Register the exact WHOOP redirect URI `https://your-mcp.example/callback` in your own WHOOP developer application.
3. Mount persistent storage at `/home/node/.whoop-mcp`. Keep that volume private and never replace it casually during upgrades. Run one instance on it: the connections of your agents are kept by one process.
4. Configure the following secrets and settings through the host's protected environment controls. Use real values only in secret storage; never commit them.
5. On first startup, open the WHOOP consent URL from your deployment logs and complete your WHOOP authorization. The callback arrives on the port of the HTTP server (`MCP_PORT`, else the `PORT` of the platform, else 3000), so one public route serves both. For Railway, do not set a blocking health-check path before the first consent succeeds. Set the health check to `/health` after the first authorization.
6. Confirm the deployment returns HTTP 200 on `/health` before connecting your agents. Enable the platform's CI-before-deploy setting where supported.

| Setting | Value / purpose |
|---|---|
| `WHOOP_CLIENT_ID` | Your application ID |
| `WHOOP_CLIENT_SECRET` | Your application secret |
| `WHOOP_REDIRECT_URI` | `https://your-mcp.example/callback` |
| `MCP_TRANSPORT` | `http` |
| `MCP_AUTH_TOKEN` | Strong owner/admin bearer secret (at least 32 random bytes recommended; the log warns of one shorter than 32 characters, without showing it); **do not share with ordinary agents** |
| `MCP_CONNECTOR_PASSWORD` | Separate strong password for the human's agent consent page (at least 12 characters) |
| `PUBLIC_URL` | `https://your-mcp.example` |
| `ALLOWED_REDIRECT_URIS` | Exact static redirect allowlist; for Claude web: `https://claude.ai/api/mcp/auth_callback` |
| `MCP_TRUST_PROXY` | `1` only behind a trusted reverse proxy; default `0` |
| `CALLBACK_HOST` | `0.0.0.0` for the first-run WHOOP callback on a host or in a container |
| `CALLBACK_TIMEOUT_MS` | Optional first-run authorization timeout in whole milliseconds; e.g. `900000`. Another form, such as `5m`, stops the server |
| `MCP_PORT` | HTTP serving port, also for the first-run callback; default is the platform-provided `PORT`, then `3000` |
| `MCP_HOST` | Address the HTTP server listens on; default `0.0.0.0` |
| `MCP_ALLOWED_ORIGINS` | Optional exact origins for additional trusted clients, never a wildcard |
| `MCP_DYNAMIC_REDIRECT_URIS` | Optional exact trusted hosted OAuth callback URIs |
| `MCP_DYNAMIC_CLIENTS` / `MCP_DEVICE_AUTH` | On by default with the connector; `0` turns one off. Without dynamic clients there is no device authorization either |
| `MCP_OAUTH_CLIENT_ID` | Optional name of the static client; default `whoop-mcp-connector` |
| `MCP_JWT_SECRET` | Optional separate strong signing key of at least 32 characters; persist across deployments |
| `LOG_LEVEL` / `LOG_FORMAT` | `debug`, `info` (default), `warn` or `error` / `json` (default) or `pretty` |

Every remote agent uses the URL `https://your-mcp.example/mcp`. Grant each client its own OAuth connection, rather than distributing the owner/admin bearer secret.

A switch (`MCP_TRUST_PROXY`, `MCP_DYNAMIC_CLIENTS`, `MCP_DEVICE_AUTH`, `WHOOP_MCP_DISABLE_RESOURCES`) takes `1` or `true`, `0` or `false`; any other word stops the server at its start.

### Connect supported remote clients

**Claude web/mobile:** add a custom connector, use the HTTPS MCP URL, choose your own OAuth client where required, use the registered client ID (default `whoop-mcp-connector`), no client secret for the configured public static client, and enter the connector password only on your own server's HTTPS consent page. Client configuration varies by host.

**Codex:** add the Streamable HTTP URL in the MCP settings and complete OAuth when prompted. The CLI's remote configuration syntax is:

```bash
codex mcp add whoop --url https://your-mcp.example/mcp
codex mcp list
```

See the [official Codex MCP example](https://developers.openai.com/learn/docs-mcp). Native loopback callbacks and supported dynamic public PKCE clients are handled by the connector. Do not grant the MCP owner/admin token to Codex.

**ChatGPT:** eligible account/workspace plans can add a custom remote MCP server through Plugins. Follow [OpenAI's official connection guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). The account plan, workspace policy and authorization flow must support the connection. Connecting in desktop Codex does not automatically connect the cloud assistant.

### ChatGPT Dot / private cloud adapters (optional)

The connector has been tested with a separate owner-private ChatGPT Sites-hosted adapter. The optional [Dot Bridge source template](adapters/dot-bridge/README.md) is included in this repository, with setup instructions and synthetic tests; no hosted instance or personal configuration is included. This is not a native Dot installation, a public shared service, or a feature automatically available on every ChatGPT account. If your account supports building and installing private hosted apps with tools, you can deploy your own copy as follows:

1. Deploy your own WHOOP MCP server with HTTPS and complete its WHOOP authorization first. Confirm the `/health` endpoint responds.
2. Create an owner-only hosted adapter with server-side tools. Configure your own HTTPS MCP endpoint as its upstream; permit only that endpoint, not arbitrary supplied URLs. Never use another person's server or the global owner/admin key.
3. Implement independent device authorization using the flow below. Expose a start-connection tool and a finish-connection tool; the owner opens the verification link and enters the connector password directly on their server. Keep device codes and tokens server-side.
4. Discover tools with MCP `initialize` and `tools/list`, and offer and call only the documented read-only tools that your server has; in the aggregate privacy mode it has five. A call that fails in the tool names its kind in `_meta.reason`; arguments that do not fit the input schema are refused before the tool runs, with error `-32602` in the text and no `_meta.reason`. Propagate the original tool arguments and structured responses rather than inventing measurements.
5. Store each grant encrypted and bound to the authenticated owner; serialize refresh across concurrent requests. Never replay a refresh token after an uncertain result. Require reconnection when the grant is revoked or refresh cannot be confirmed. Do not retain health responses, log tokens, or expose a public route to the tools.
6. Install the owner-private adapter in the supported client, authorize it, and test two sequential read calls, followed by another call after the access token naturally expires. Test with synthetic data before connecting a real account.

This path requires configuring the included template, deploying it privately, and verifying your own instance; it is not a one-click install. If your ChatGPT account cannot create or install such a private app, use a supported native MCP client instead. Do not bypass account or workspace restrictions. The device flow is also available to other trusted headless MCP clients.

### Device authorization for a callback-free client

1. The client sends form-encoded POST to `/device_authorization` with `client_id=whoop-device`, `scope=mcp` and the exact resource `https://your-mcp.example/mcp`.
2. The owner opens the returned HTTPS verification URL, checks the displayed user code and enters the connector password on the owner's server.
3. The client polls `/token` with the device-code grant type `urn:ietf:params:oauth:grant-type:device_code`, client ID, private device code and resource, respecting the returned interval and slow-down responses.
4. After approval, the client receives its own resource-bound connector access and refresh tokens. Store them securely, keep them out of source/logs, serialize refresh and never replay a used refresh token.

Each pending device approval expires after ten minutes. It is not a request for new WHOOP permission; it authorizes the specific agent as a client of your existing server.

## Privacy and security

- **Two distinct authorizations.** The server receives your WHOOP authorization. Each remote client obtains its own connector OAuth grant. Clients never need the global owner/admin key.
- **Your single-member deployment remains yours.** Keep your private configuration, token volume and agents separate from the public source. Do not expose a server shared among unrelated members.
- **Read-only.** No write tools for WHOOP journal, alarm, workouts, nutrition, device controls or other mutations are registered. Availability is limited to the public API.
- **Token state.** OAuth token and connection files live in the private `.whoop-mcp` directory. The server sets restrictive permissions where the file system has them. Retain the same authorized storage and key across deployments.
- **Separate and revocable agent connections.** Every OAuth approval creates an independent connection. Sessions belong to that connection. A refresh token is single-use; replay ends the affected grant, not the other agents.
- **Transport.** Use HTTPS for remote access. The server rejects an unaccepted present Origin with 403; missing Origin is supported for non-browser clients. Only explicitly trusted exact additional origins should be configured.
- **Data.** The server uses short-lived in-memory caching for certain reads. It does not need a permanent database of health records. AI clients and hosts may handle responses according to their own privacy policies, settings and terms. Read-only access is not permission to share someone else's data.
- **Measurement limitations.** Missing, pending, partial or failed records are not zeros. This project is not a medical device or medical advice.

### Manage a remote connection

Use the owner/admin credential only from an authorized administrative client and keep it out of terminal logs, published examples and other agents' configurations.

- `GET /connections`: list the owner's authorized connector connections.
- `DELETE /connections/{id}`: end one exact connection; other grants and the WHOOP authorization remain.
- `/revoke`: a connector client can revoke its own grant.

Before intentionally revoking or rotating any credential, identify which connection and downstream agents will be affected. Older grants from before persistent connection support require one new agent sign-in after upgrade. The underlying WHOOP authorization remains separate.

## Troubleshooting

| Symptom | What to check |
|---|---|
| Missing WHOOP credentials | Check your ignored env file and local client command using the doctor tool. |
| First hosted authorization cannot finish | Confirm exact redirect URI, callback reachability and no premature blocking health check. |
| A client receives 401 after an upgrade | Reauthorize that agent with its own OAuth grant; do not copy another client's tokens. |
| 403 Origin rejection | Check the actual refused origin in server logs; add only its exact trusted value if appropriate. |
| WHOOP timeout or 5xx when data is read | Try later. Provider outages are not proof that the authorization expired. |
| A new WHOOP sign-in is asked for after a lost connection or an outage | WHOOP takes a refresh token once. When its answer to one is lost, or is a 5xx, nobody can tell whether it was used, and the server does not send it again. Sign in once more. |
| `tokens.lock` cannot be made or is held | Nothing was sent to WHOOP. The message names the reason or the process that holds the lock. Free space or correct the rights in the data directory. End that process if it is a WHOOP server; if it is another program, the lock was left behind, so delete `tokens.lock`. The same goes for `tokens.lock.takeover`, which exists for a moment while a left lock is replaced; after you delete it, restart the client that reported it. |
| An error that is gone from the log | The server writes its log to the process output and keeps no copy. How long it lives is up to the host: Railway, for example, deletes it after a few days, depending on the plan. Copy what you need in time, or send it to storage of your own. |
| 429 or 503 | Respect the rate limit and Retry-After; avoid parallel bursts. |
| Missing current sleep or recovery | Read the status and local record date. Do not substitute prior-day data or a zero score. |

The local `doctor` diagnostic reads the settings as the server does, the connector, the redirect URI and the callback timeout included, and calls nobody. A ready result means that the server accepts them; it does not prove that the developer credentials are right or that the public address and the callback can be reached. `setup --verify` connects to WHOOP. It uses the settings that the client gets and shows nothing of your profile. When a saved sign-in answers, it says that the client ID and secret were not checked, and when they will be. Do not delete the WHOOP token file just because the provider is temporarily unavailable.

## Develop and verify

```bash
npm ci
npm run check
npm run format:check
npm --prefix adapters/dot-bridge test
```

These commands run typecheck, lint, test, build, format validation and the optional Dot Bridge tests. The CI matrix includes Windows/Linux and Node.js 22/24. Tests use synthetic WHOOP accounts and fixture responses, not real member data. Regenerate golden responses only for intentional, reviewed contract changes; see [Contributing](CONTRIBUTING.md).

| Area | Source |
|---|---|
| WHOOP API and OAuth | `src/api/`, `src/auth/` |
| MCP tool registration and analytical methods | `src/server.ts`, `src/tools/` |
| Transport, authorization and connections | `src/transport/` |
| Golden responses and regression tests | `tests/golden/`, `tests/` |

See [changelog](CHANGELOG.md), [security reporting](SECURITY.md) and [contributing](CONTRIBUTING.md).

## License and attribution

[MIT License](LICENSE). Based on the [original whoop-mcp project](https://github.com/shashankswe2020-ux/whoop-mcp), with its original copyright and attribution preserved.

WHOOP is a trademark of its respective owner. This independent project is not sponsored, endorsed or maintained by WHOOP. Review the [WHOOP Developer API terms](https://developer.whoop.com/api-terms-of-use/) and obtain any required permission before using or distributing an integration.
