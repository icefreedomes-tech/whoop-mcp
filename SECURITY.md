# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `main` of this repository | ✅ Yes    |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

If you discover a security vulnerability in `whoop-mcp`, please report it privately:

Open a private report under **[Security Advisories](https://github.com/icefreedomes-tech/whoop-mcp/security/advisories/new)**. If the same problem is in the [original project](https://github.com/shashankswe2020-ux/whoop-mcp), please tell its maintainer as well.

Please include:
- A description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof-of-concept
- Any suggested mitigations, if known

This is a personal open-source project. Reports are read and answered as soon as possible, without a promised time.

## Security Design

### OAuth Tokens

- Tokens are stored at `~/.whoop-mcp/tokens.json` with `0600` permissions (user-only read/write). Windows has no such permissions: there the files are as private as your user folder.
- The token directory is made with `0700` permissions. One that was there before gets them with the next write, and in the container at the start, unless the file system refuses: then it keeps its own, and the files in it are still made with `0600`.
- Tokens are not logged, printed to stdout, or included in error messages.
- The log names the tool, the endpoint and the kind of failure, never arguments, dates, record IDs or measurements. It masks tokens, passwords, codes and e-mail addresses in their usual forms; a secret in a text without a name cannot be recognised.
- Connections of remote agents are kept in `connections.json` beside the WHOOP tokens, without any token in it.
- Access tokens are renewed at the start when less than 60 seconds are left, and whenever WHOOP refuses one. Processes that share the sign-in, such as the servers of several clients on one computer, do it one at a time, behind `tokens.lock` in the same directory; it holds no token. A process that runs keeps its lock, one that has ended loses it to a single other, and without a lock nothing is sent. The processes of another computer or container cannot be asked whether they run: their lock counts as left after 75 seconds, longer than any renewal takes.
- A refresh token is sent to WHOOP once. `tokens.sent` holds a digest of it from before the request until its outcome is known. When the answer is lost or is a server error (5xx), a new sign-in is needed. The same token is sent again only if the request never left or was refused (4xx) for another reason than the token itself, such as too many requests or a wrong client secret. New tokens never replace those that another process has stored meanwhile.
- Of what WHOOP answers to a sign-in or a renewal only the status and the standard OAuth error name reach a log or an error message, never its free text.

### OAuth Flow

- Uses Authorization Code flow with a `state` parameter for CSRF protection.
- Uses PKCE (`S256`) with per-login `code_verifier` / `code_challenge` values.
- The callback server binds to `127.0.0.1`, or to `::1` when the redirect URI names that address. Only an explicit `CALLBACK_HOST` changes that, for a first sign-in in a container or behind a proxy.
- Only an answer with the `state` of this sign-in ends the wait for the callback: the code or a refusal of WHOOP. Any other request gets 400, and the wait goes on until its timeout. The callback server then shuts down at once.
- All HTML responses in the callback server escape user-controlled parameters to prevent reflected XSS.
- The browser is opened via `spawn` with an argument array and without a shell, on Windows too.

### Remote Access

- The HTTP transport starts only with `MCP_AUTH_TOKEN`, and `/mcp` answers nobody without a valid token.
- Every agent signs in with the connector password and gets its own connection, bound to this server, which the owner can end alone. A refresh token works once; using it twice ends its connection.
- `PUBLIC_URL` must use HTTPS. An `Origin` that is not accepted gets 403.
- Sign-in, device approval and token requests are rate limited.

### API Client

- Each WHOOP data GET times out after 30 seconds. A token exchange gets 60 seconds. These are per-attempt timeouts.
- A GET can retry a 429 up to three times. `X-RateLimit-Reset` takes priority. A reset above 60 seconds stops the retry. Otherwise the fallback is `Retry-After` capped at 60 seconds, then exponential backoff if neither header is usable.
- Each attempt consumes the local app budget before sending. Private `whoop-usage-*.json` files contain attempt and warning times. Keep the data directory private and persistent. A damaged ledger blocks requests.
- All non-2xx responses throw typed errors — raw bodies are never passed to users unmarshalled.

### Credentials

- The server reads `WHOOP_CLIENT_ID` and `WHOOP_CLIENT_SECRET` from environment variables only. It never writes them to disk, logs them or includes them in error output.
- The `setup` command takes them from flags or a hidden prompt too. It writes them into the configuration of Claude Desktop, or prints them as part of the command for another client.
- The `.gitignore` excludes `.env` files, `tokens.json`, and `dist/`.

### Dependency Surface

- Five runtime dependencies: `@modelcontextprotocol/sdk`, `zod`, `express`, `express-rate-limit` and `jose`.
- All other dependencies are development-only (TypeScript tooling, test framework).
- Run `npm audit` to check for known vulnerabilities in the dependency tree.

## Known Limitations

- **Single-member design:** one server holds the WHOOP authorization of one person, on the local filesystem or on a private volume. It is not a service for several people.
