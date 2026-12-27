# WHOOP public API coverage (2026-12-25)

Reviewed the complete [official OpenAPI JSON](https://api.prod.whoop.com/developer/doc/openapi.json), [API reference](https://developer.whoop.com/api/), [changelog](https://developer.whoop.com/docs/api-changelog/), and guides for [cycle](https://developer.whoop.com/docs/developing/user-data/cycle/), [sleep](https://developer.whoop.com/docs/developing/user-data/sleep/), [recovery](https://developer.whoop.com/docs/developing/user-data/recovery/), [workout](https://developer.whoop.com/docs/developing/user-data/workout/), [user](https://developer.whoop.com/docs/developing/user-data/user/), [OAuth](https://developer.whoop.com/docs/developing/oauth/), [pagination](https://developer.whoop.com/docs/developing/pagination/), [rate limits](https://developer.whoop.com/docs/developing/rate-limiting/) and [webhooks](https://developer.whoop.com/docs/developing/webhooks/).

## Personal API, read-only

| Official GET | MCP tool |
| --- | --- |
| /v2/user/profile/basic | get_profile |
| /v2/user/measurement/body | get_body_measurement |
| /v2/cycle | get_cycle_collection |
| /v2/cycle/{cycleId} | get_cycle_by_id |
| /v2/cycle/{cycleId}/sleep | get_sleep_for_cycle |
| /v2/cycle/{cycleId}/recovery | get_recovery_for_cycle |
| /v2/recovery | get_recovery_collection |
| /v2/activity/sleep | get_sleep_collection |
| /v2/activity/sleep/{sleepId} | get_sleep_by_id |
| /v2/activity/workout | get_workout_collection |
| /v2/activity/workout/{workoutId} | get_workout_by_id |
| /v1/activity-mapping/{activityV1Id} | get_activity_id_mapping |

All 12 documented non-partner GET operations are represented, plus eight existing analytical tools. No mutations are exposed. The personal API's DELETE /v2/user/access revokes authorization and is intentionally not an MCP tool. Trusted Partner lab/healthcare operations require separate credentials and purpose; they are outside this personal connector. Webhooks are optional notifications about updates, not additional wearable metrics; v2 IDs are used. No new scopes, real health records or credentials were used for this implementation.

## Data availability and interpretation

- Cycle step count was added on 2026-09-23 and is already supported. Cycles are physiological, not midnight-to-midnight. Open cycles have partial totals and must not be compared to complete cycles. Local offset may be Z or signed hh:mm.
- Recovery provides recovery score, HRV, resting HR, oxygen saturation and skin temperature where available. Sleep provides stages, data gaps, sleep-need components, efficiency, consistency and respiratory rate. Workout records include HR zones, strain, energy, heart rate, and optional distance/altitude. Preserve extra provider fields without inventing their meaning.
- Live workout coverage was observed as 0-1; the published schema describes 0-100. Raw responses accept both. get_today interprets values <=1 as the historical fraction convention, >1 as percent; exactly 1 is ambiguous. Do not silently reinterpret the raw input.
- App features such as ECG waveforms, blood-pressure insights, WHOOP Age, Stress Monitor time series, Journal responses and Advanced Labs are not present in the documented personal GET surface. The healthcare partner endpoints do not give a personal app general access to lab results. Do not invent endpoints or substitute unsupported values.
- [WHOOP default limits](https://developer.whoop.com/docs/developing/rate-limiting/) are 100 requests per minute and 10,000 per 24 hours per app. This server enforces rolling windows in the shared local data directory. Use X-RateLimit-Reset from 429 responses and avoid retries for long resets. The daily report bounds collection windows and marks failed, invalid or incomplete data.
- A daily norm is a statistical reference, not a medical normal range or diagnosis. Missing counts remain null. Open cycles are excluded from step and strain norm fitting. Data quality includes baseline padding and observed coverage.

### Live provider observations (December 25)

- WHOOP v2 returns signed cycle IDs. Direct cycle, sleep-for-cycle and recovery-for-cycle inputs must accept negative safe integers. Legacy activity ID mapping retains its positive-ID validation.
- Recovery skin temperature may be explicitly null; preserve the scored recovery and report that field as unavailable.
- Since physiological cycles cross midnight, the default daily table may have no observation for the new calendar day. Return a recent open cycle separately if its original wake date is outside the requested range. Never move the previous sleep into today or count the cycle twice.

## MCP connection

The existing Railway Streamable HTTP endpoint can support multiple authenticated MCP sessions. Use a separate authorization for each client where supported; never expose or copy WHOOP provider tokens into chat. Before adding a new client, verify the client interface supports remote HTTP auth, and document exact redirect URI if OAuth configuration must change. Do not replace Claude's working connector or share its provider refresh token. Verify actual tool discovery and isolated read-only access before relying on data. No production authorization or deployment was changed during this update.
