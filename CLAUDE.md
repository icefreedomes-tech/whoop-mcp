# Project: whoop-mcp

An MCP (Model Context Protocol) server that wraps the WHOOP REST API, enabling AI assistants to query health and fitness data through natural conversation.

## Tech Stack

- **Language:** TypeScript ~5.x (strict mode, no `any`)
- **Runtime:** Node.js 22.12+, 24 or >=26 (native `fetch`). CI tests 22 and 24.
- **MCP SDK:** `@modelcontextprotocol/sdk` v1.32.x server dependency (latest v1 patch)
- **Validation:** Zod (for MCP tool input schemas)
- **Test Framework:** Vitest
- **Lint:** ESLint + `@typescript-eslint`
- **Formatter:** Prettier
- **Build:** `tsc` (no bundler)
- **Package Manager:** npm
- **Runtime dependencies:** `@modelcontextprotocol/sdk`, `zod`, `express`, `express-rate-limit` and `jose`. Keep the dependency tree minimal.

## MCP OAuth compatibility

The HTTP connector supports DCR (public PKCE and client_secret_post) without changing
the legacy Claude client. Dynamic registrations are signed, public metadata, and require
password consent, PKCE and a resource-bound mcp grant. Native loopback ports may vary;
ChatGPT callbacks are restricted to official paths. Other hosted callbacks belong in
MCP_DYNAMIC_REDIRECT_URIS, not the static Claude allowlist. Set MCP_DYNAMIC_CLIENTS=0
to disable dynamic registration and device grants. Desktop MCP is not proof of hosted Dot access.
For a callback-free cloud client, RFC 8628 device authorization at /device_authorization
and /device requires the connector password and a one-time grant. MCP_DEVICE_AUTH=0
disables only the device client; keep credentials and device codes out of logs. Every switch is read by
`parseSwitch` in `src/config.ts`: `1` or `true`, `0` or `false`, and any other word stops the server.
Each approval is a connection (`src/transport/connections.ts`), stored in `connections.json` beside
`tokens.json` and never in it. Its id is a claim of both tokens and the holder of the MCP sessions.
A change counts only once it is written. Only MCP_AUTH_TOKEN opens `/connections`.
A refresh token used twice ends its connection, and so does an authorization code that comes again with its verifier. A connector token without a connection opens nothing.
`/mcp` answers 403 to an Origin that `src/transport/origins.ts` does not accept; none is fine.
WHOOP tokens: only `invalid_grant` and an unknown outcome ask for a new sign-in. A refresh token is sent once:
`tokens.sent` holds its digest until the outcome is known, and no 5xx tells it. No lock, no request; a running holder keeps
`tokens.lock`, and a left one is replaced only under `tokens.lock.takeover`.
Every write goes through `src/auth/token-keeper.ts` and never replaces tokens that another process stored meanwhile.

## Commands

```bash
npm install          # Install dependencies
npm run build        # Build TypeScript
npm run dev          # Run in development (tsx)
npm test             # Run tests
npm test -- --coverage  # Tests with coverage
npm run lint         # Lint
npm run lint:fix     # Lint + fix
npm run format       # Format with Prettier
npm run format:check # Check the formatting, as CI does
npm run typecheck    # Type check (no emit)
node dist/index.js   # Run MCP server (production)
```

## Project Structure

- `src/index.ts`: startup, authentication and transport selection.
- `src/config.ts`: how environment variables are read; `doctor` asks the same functions, so a rule is never copied there.
- `src/server.ts`: 20 tool registrations, five prompts and four resources; privacy policy.
- `src/auth/`: WHOOP OAuth, token store, token keeper (holds tokens that could not be written yet; its `renew` is the one rule for a renewal), token lock (one process at a time renews), token refresh (for the client of the server and of `setup`), private files and local callback.
- `src/transport/`: stdio, HTTP, call queue, MCP sessions, bearer auth, OAuth connector, connections, DCR, device grants and JWT helpers.
- `src/api/` contains the client, errors, endpoints, types, record schemas, pagination and request budget. Both server and setup use `src/api/request-limits.json`. Reserve each WHOOP GET and token exchange before sending, including retries. Share one persistent data directory per app. Independent hosts cannot coordinate through local files.
- `src/tools/`: 12 direct read tools (see API Reference below), eight analytical tools: `get_today`, `get_weekly_summary`, `compare_periods`, `get_trend`, `get_calendar`, `get_baselines`, `get_sleep_debt`, and `get_daily_metrics`. Shared analytics, date, statistics and output-contract helpers. The rules of a day live in one place: `daily-rows` joins records into days, `day-values` turns a day into figures, `day-history` loads and chooses days. A tool about days asks them and never dates a record itself; its output schema stands in its own file.
- `src/cache/`, `src/cli/`, `src/logging/`, `src/prompts/`, `src/resources/` and `src/privacy.ts`: support modules.
- `tests/`: mirrors implementation, plus MCP integration and regression tests.
- `adapters/dot-bridge/`: optional, separately deployed ChatGPT Sites adapter in plain JavaScript, with its own tests (`npm --prefix adapters/dot-bridge test`). It holds a copy of the tool names, descriptions and input schemas; `tests/adapters/dot-bridge.test.ts` fails when they differ from the server and runs a connection against the real connector. Never commit its `.openai/hosting.json`, `bridge.config.local.json` or `dist/`.

Aggregate mode exposes only weekly summary, comparison, trend, baselines and sleep debt, and
`src/tools/aggregate-minimum.ts` withholds figures based on fewer than four measured days, nights or scored workouts. Counts remain visible. A week with no workouts has zero workout energy. With only unscored workouts it is null. A trend needs
four too; both are this server's own rules, never to be presented as WHOOP's. A period in an
answer is the one asked for, never the first and last measured day.
Keep recovery fields null when unavailable and preserve other valid measurements. Cycle IDs can be
negative; do not constrain v2 cycle lookups to positive integers. The daily metrics contract keeps
wake dates unchanged and returns a recent open cycle outside a default date range as `current_cycle`.

Keep day selection consistent across trends and summaries even when sleep versions conflict. Equivalent instants and zero offsets agree. Report failures of sources used only to choose the local day. Latest resources follow cursors past empty pages and invalid items within the shared page bound.

## Code Conventions

### Naming
- **Files:** `kebab-case.ts`
- **Types/Interfaces:** `PascalCase` (e.g., `RecoveryRecord`, `SleepCollection`)
- **Functions:** `camelCase` (e.g., `getRecoveryCollection`)
- **Constants:** `SCREAMING_SNAKE_CASE` (e.g., `WHOOP_API_BASE_URL`)
- **MCP tool names:** `snake_case` (MCP convention, e.g., `get_recovery_collection`)

### Patterns
- Explicit return types on all exported functions
- Zod for tool input validation (MCP SDK convention)
- One tool per file; its input schema is registered in `src/server.ts`
- Functional style: no new classes except errors and where the SDK requires one (`OAuthConnectorProvider`, `ConnectorClientsStore`). `MemoryCache`, `DynamicClientsStore`, `DeviceGrantStore` and `AuthCodeStore` are older and stay as they are
- Named exports (no default exports)
- Errors throw typed errors, never return error codes
- Report through the logger, not `console.error`: hosting platforms show a plain line on stderr as an error. Plain lines are for what a person has to act on
- The log of a failed call names the tool, the endpoint and the kind of failure, never the text of its error: it quotes arguments
- A vulnerability is reported in private (`SECURITY.md`), never in an issue, a commit or a public report
- Tests co-located in `tests/` directory mirroring `src/`

### Example: Tool Implementation Pattern

`getRecoveryCollection` in `src/tools/get-recovery.ts` delegates to `buildCollectionQuery`
and the typed WHOOP client, including pagination tokens. The input schema is registered in
`src/server.ts`; shared `recoveryRecordSchema` and output contracts validate provider responses.
Reuse these shared contracts rather than adding duplicate schemas per endpoint.

## Testing

- **TDD:** Write tests before code (Prove-It pattern for bugs)
- **Mock the WHOOP API:** Never hit the real API in tests. Use `vi.fn()` to mock `fetch`.
- **Test hierarchy:** unit > integration > e2e (use the lowest level that captures the behavior)
- **Coverage target:** >80% on `src/auth/` and `src/api/`, >70% overall
- **Golden responses:** `tests/golden-responses.test.ts` compares the exact answer of every tool, asked of invented accounts, with `tests/golden/`. A restructuring must leave these files untouched. After a deliberate change of an answer run `npx vitest run tests/golden-responses.test.ts -u` and review the diff file by file; add a call there for every new tool
- **Run `npm test` after every change**

## WHOOP API Reference

- **Base URL:** `https://api.prod.whoop.com/developer`
- **OAuth Auth URL:** `https://api.prod.whoop.com/oauth/oauth2/auth`
- **OAuth Token URL:** `https://api.prod.whoop.com/oauth/oauth2/token`
- **Required Scopes:** `offline read:recovery read:cycles read:workout read:sleep read:profile read:body_measurement`
- **Personal data endpoints use v2.** The legacy ID mapping utility is under v1. Date params use ISO 8601. Collections default `limit=10` (max 25). See [API coverage](docs/api-coverage-2026-12-25.md).

| MCP Tool | Endpoint | Method |
|----------|----------|--------|
| `get_profile` | `/v2/user/profile/basic` | GET |
| `get_recovery_collection` | `/v2/recovery` | GET |
| `get_sleep_collection` | `/v2/activity/sleep` | GET |
| `get_workout_collection` | `/v2/activity/workout` | GET |
| `get_cycle_collection` | `/v2/cycle` | GET |
| `get_body_measurement` | `/v2/user/measurement/body` | GET |
| `get_sleep_by_id` | `/v2/activity/sleep/{sleepId}` | GET |
| `get_workout_by_id` | `/v2/activity/workout/{workoutId}` | GET |
| `get_cycle_by_id` | `/v2/cycle/{cycleId}` | GET |
| `get_sleep_for_cycle` | `/v2/cycle/{cycleId}/sleep` | GET |
| `get_recovery_for_cycle` | `/v2/cycle/{cycleId}/recovery` | GET |
| `get_activity_id_mapping` | `/v1/activity-mapping/{activityV1Id}` | GET |

## Boundaries

### Always
- Run `npm test` before every commit
- Validate all tool input with Zod schemas
- Store tokens in `~/.whoop-mcp/` with `0600` permissions
- Return helpful error messages (Claude needs to understand failures)
- Build in small, verifiable increments: implement → test → verify → commit

### Ask First
- Adding any runtime dependency beyond the five listed above
- Changing the token storage location or format
- Adding further WHOOP API endpoints beyond the current documented read-only surface
- Changing the OAuth flow
- Database schema changes

### Never
- Commit `WHOOP_CLIENT_ID`, `WHOOP_CLIENT_SECRET`, or tokens
- Store tokens in a world-readable location
- Make real WHOOP API calls in automated tests
- Use `any`: strict TypeScript throughout
- Remove or skip failing tests without discussion
- Mix formatting changes with behavior changes

## Implementation Status

> **Current phase:** v0.7.4 release source. The standard server exposes 20 read-only tools. The original 10-task MVP completed in April 2026; its original test count is historical. See the latest test output, rather than a fixed count here.
> ✅ **MCP Inspector tested** (2026-04-12): OAuth grant flow + `get_profile` returning real data.
> ✅ **Claude Desktop tested** (2026-04-12): server connected, OAuth completed, tools accessible from chat.
> **npm:** `whoop-ai-mcp` there belongs to the original project. This repository is private to npm and is installed from source.
> **Plan:** `docs/specs/implementation-plan.md`
> **Spec:** `docs/specs/whoop-mcp-server.md`
> **Code review:** `docs/reviews/code-review-checkpoint-1.md` (Tasks 1-5 approved)

## Implementation Order

1. ✅ Project scaffold (package.json, tsconfig, eslint, vitest)
2. ✅ WHOOP API types (`src/api/types.ts`, `src/api/endpoints.ts`)
3. ✅ Token store (`src/auth/token-store.ts`): 18 tests
4. ✅ API client (`src/api/client.ts`): 16 tests
5. ✅ OAuth flow (`src/auth/oauth.ts`, `src/auth/callback-server.ts`): 41 tests
6. ✅ MCP server shell (`src/server.ts`): 16 tests
7. ✅ Tool implementations (`src/tools/*.ts`): 33 tool tests + 16 server integration tests
8. ✅ Error handling: WhoopNetworkError, 429 retry w/ backoff, 401 token refresh, safeTool wrapper (17 new tests)
9. ✅ Entry point + CLI (`src/index.ts`): env var validation, auth wiring, client w/ token refresh, stdio transport (14 tests)
10. ✅ Docs + publish prep: README, LICENSE, CHANGELOG, CONTRIBUTING, package.json metadata

## Earlier code review issues (resolved)
- Callback server tests use port `0` for ephemeral test listeners.
- Refresh failures are logged and network errors are distinguished from invalid grants.
- `openBrowser` validates HTTP(S) URLs and uses `spawn` with argument arrays.

See `docs/api-coverage-2026-12-25.md` for current compatibility boundaries.
