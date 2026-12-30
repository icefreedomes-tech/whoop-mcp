# WHOOP Dot Bridge (optional)

A separate, owner-private ChatGPT Sites adapter for WHOOP MCP. It exposes the connector's 20 read-only WHOOP tools and five bridge tools for setup, status, disconnect and connectivity. Before a connection it lists all of them; once connected it offers only the WHOOP tools which your server has confirmed, so five summaries in the aggregate privacy mode. The adapter is included as portable source; a hosted instance is **not** included. It is not an official WHOOP or OpenAI integration.

## Protocol compatibility

The client-facing worker advertises MCP `2026-07-28`. Discovery and tool lists have private scope and zero cache lifetime because the visible tools can change after authorization. The worker separately negotiates a session with the upstream WHOOP MCP server. Use a client pinned to the advertised revision to verify discovery, tool listing and a synthetic call against the built worker. The artifact validator checks module loading only.

## Requirements

- Your own WHOOP MCP instance, configured for HTTPS with device authorization enabled (`MCP_DEVICE_AUTH`), and your own WHOOP authorization already completed.
- A ChatGPT account that supports creating an owner-private, server-backed Site, D1 storage, MCP tools and installing the resulting private app in your client. This functionality is account/workspace dependent, not guaranteed by a subscription.
- Node.js 22.13+ or 24 for local tests and packaging.
- Authorization to access the WHOOP account and use data with your selected AI host. Check the applicable WHOOP and AI host terms.

**Security boundary:** this adapter runs exclusively behind ChatGPT Sites' authenticated request dispatch on an owner-private Site. It relies on the platform-injected `oai-authenticated-user-id` header, not a self-asserted browser identity. Never deploy this Worker directly to an ordinary public Worker endpoint, change it to public, or provide other people access to your Site. The underlying WHOOP server is single-owner, not a multi-tenant health platform. Use a separate Site and WHOOP MCP instance for each owner.

## 1. Set up your private Site

Make a separate working copy of this template outside the public repository. In a ChatGPT Work session with the Sites capability, ask the assistant to create a **new owner-private server-backed Site** for this template with D1 binding `DB` and capability `mcp`. Register the Site using the supported Sites workflow and verify that the audience is owner-only before deployment. Do not register or publish a public Site. If your account does not support the workflow, use a supported native MCP client instead.

Copy `.openai/hosting.example.json` to `.openai/hosting.json` and insert the actual Site project ID returned by registration. If the Sites setup helper generates the manifest, preserve its registered `project_id` and ensure it contains `"d1": "DB"` and `"capabilities": ["mcp"]`. This identity belongs only to your private Site. The example is identity-free; do not commit your own manifest to the public WHOOP MCP repository.

Copy `bridge.config.example.json` to `bridge.config.local.json`, then replace the example origin with the HTTPS **origin** of your own server (no `/mcp`, username, password, query or fragment). Alternatively set `WHOOP_MCP_ORIGIN` for the build. The build fixes every upstream request to the configured origin. Changing the upstream requires a new owner authorization and fresh private credential storage; do not repoint an existing Site at another server.

Create a strong private encryption key locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Configure the generated value as the Site runtime secret `BRIDGE_ENCRYPTION_KEY` using its supported secret management interface. Do not put it in chat, source code, the manifest or documentation. Preserve the same key across normal redeployments. With another key the saved connection cannot be read: `whoop_connection_status` says `unreadable`, and nothing is deleted. Put the former key back, or ask the assistant explicitly to call `forget_whoop_connection`, then connect again and end the old connection on your server. The `.env.example` contains only the variable name.

## 2. Test and build

```sh
npm test
npm run build
npm run validate
```

Tests use only synthetic responses and a temporary SQLite database; they do not call WHOOP. The build requires a configured origin and your registered private project ID. It creates `dist/server/index.js`, `dist/.openai/hosting.json` and the D1 migration at `dist/drizzle/0000_oauth.sql`.

Use the supported Sites source sync and deployment workflow for your new owner-private Site, with the **built artifact** and D1 migration. Ensure the `DB` binding is provisioned and the runtime secret configured before trying authorization. Verify private audience, database migration, and MCP discovery after deployment. Platform setup/deployment is separate from this source package and may need confirmation or additional capability.

## 3. Connect the assistant

Install the MCP-enabled Site as your private app using the supported client interface. Ask the assistant to invoke `begin_whoop_connection`.

1. Open the returned verification URL on **your own** WHOOP MCP server, confirm the displayed code and enter only your connector password on that server. Do not share the password with the assistant.
2. Ask the assistant to call `finish_whoop_connection` after approval. If the server requires waiting, wait before retrying. The short-lived device approval only authorizes this client, not your WHOOP account itself.
3. Call `whoop_connection_status`, then `get_today` twice sequentially, or `get_weekly_summary` when your server runs in the aggregate privacy mode, which has no `get_today`. Check that the values match the source, without exposing them outside your own private assistant.
4. Verify another call after the access token naturally expires. A revoked grant or uncertain refresh requires new device authorization.

The `whoop_cloud_connection_test` tool checks reachability only. It does not retrieve health data or prove that the grant is valid. `whoop_connection_status` tells of the saved connection and names the tools that your server confirmed last; that the server has ended the connection since then shows at the next read. When the list is empty, the server has not said yet what it has: the bridge then offers its own five tools only. Ask for the status again, and let your client read the list of tools anew. The same is needed once after an update from a bridge that did not keep the list. `forget_whoop_connection` deletes local credentials only, also those that can no longer be read; use the upstream connector's administrative revocation mechanism if you need to invalidate that server-side grant. Neither operation revokes WHOOP itself.

## Architecture and safeguards

- The upstream URL is selected at build time, not by an agent or caller. Redirects are rejected. Device verification URLs must match the configured origin and path.
- Each owner-approved grant is encrypted with AES-GCM; its additional authenticated data binds credentials to the Site user identity and upstream origin.
- A database lease serializes requests per owner, including refresh. Old refresh credentials are cleared before renewal, and never retried following an uncertain response. A lost or rejected grant fails closed until reauthorized.
- The bridge forwards only the explicit read-only tool allowlist and validated arguments. New upstream tools or changed input schemas require updating this template; the list is a versioned snapshot, not unlimited dynamic discovery. After connecting, at every renewal and when a tool is missing the bridge asks the server for its tools and offers only those on both lists, described as in the privacy mode of the server. When that question fails, the last confirmed list stays; a connection without one, or one that cannot be read, gets no WHOOP tool.
- Of a failed read only the kind is passed on, such as wrong dates or WHOOP being down, in fixed sentences of the bridge. The words of the server and of the caller are not repeated.
- WHOOP values are fetched on demand; the adapter persists no measurements or profile records. The AI host may process or retain responses according to its own terms and settings. This is not medical advice.
- The source contains no owner identity, live URL, actual token, or encryption key. Do not send your private `.openai/hosting.json`, config, secret files, generated artifact, or database back to the public repository.

The original private adapter was tested with an owner-authorized live deployment. This generalized template is validated using synthetic tests; deployment and authentication must be verified in each owner's own supported environment. See the parent repository for source license, issue reporting, and upstream acknowledgement.
