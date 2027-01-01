const WHOOP_TOOLS = [{"name":"get_profile","description":"Get the authenticated user's basic profile: name and email.","inputSchema":{"type":"object","properties":{},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_body_measurement","description":"Get the user's body measurements: height, weight, and max heart rate.","inputSchema":{"type":"object","properties":{},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_recovery_collection","description":"Get recovery scores for a date range. Accepts ISO 8601 or relative dates (\"today\", \"last 7 days\", \"this week\"). Returns HRV, resting heart rate, SpO2, and skin temp for each day. The records of one page stand by the night they belong to, the newest first; warnings says so when a night is unknown. next_token leads to older ones.","inputSchema":{"type":"object","properties":{"start":{"description":"Return records after this time (inclusive). ISO 8601 format or relative expression (e.g. \"today\", \"last 7 days\", \"this week\"). A date or time without an offset is UTC; include an offset (e.g. \"2026-09-13T00:00+02:00\") for local time.","type":"string"},"end":{"description":"Return records before this time (exclusive). ISO 8601 format or relative expression. A date or an expression takes in its whole last day; a time is used as given. Defaults to now.","type":"string"},"limit":{"description":"Max records to return (1-25). Defaults to 10.","type":"integer","minimum":1,"maximum":25},"nextToken":{"description":"Pass the previous page's next_token as nextToken and keep the other filters unchanged.","type":"string"}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_sleep_collection","description":"Get sleep records for a date range. Accepts ISO 8601 or relative dates (\"today\", \"last 7 days\", \"this week\"). Returns sleep stages, duration, respiratory rate, and performance scores.","inputSchema":{"type":"object","properties":{"start":{"description":"Return records after this time (inclusive). ISO 8601 format or relative expression (e.g. \"today\", \"last 7 days\", \"this week\"). A date or time without an offset is UTC; include an offset (e.g. \"2026-09-13T00:00+02:00\") for local time.","type":"string"},"end":{"description":"Return records before this time (exclusive). ISO 8601 format or relative expression. A date or an expression takes in its whole last day; a time is used as given. Defaults to now.","type":"string"},"limit":{"description":"Max records to return (1-25). Defaults to 10.","type":"integer","minimum":1,"maximum":25},"nextToken":{"description":"Pass the previous page's next_token as nextToken and keep the other filters unchanged.","type":"string"}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_workout_collection","description":"Get workout records for a date range. Accepts ISO 8601 or relative dates (\"today\", \"last 7 days\", \"this week\"). Returns strain, heart rate zones, calories, and sport type. score.percent_recorded is raw: the live API has used 0-1 fractions, while WHOOP OpenAPI documents 0-100 percentages.","inputSchema":{"type":"object","properties":{"start":{"description":"Return records after this time (inclusive). ISO 8601 format or relative expression (e.g. \"today\", \"last 7 days\", \"this week\"). A date or time without an offset is UTC; include an offset (e.g. \"2026-09-13T00:00+02:00\") for local time.","type":"string"},"end":{"description":"Return records before this time (exclusive). ISO 8601 format or relative expression. A date or an expression takes in its whole last day; a time is used as given. Defaults to now.","type":"string"},"limit":{"description":"Max records to return (1-25). Defaults to 10.","type":"integer","minimum":1,"maximum":25},"nextToken":{"description":"Pass the previous page's next_token as nextToken and keep the other filters unchanged.","type":"string"}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_cycle_collection","description":"Get physiological cycles for a date range. Accepts ISO 8601 or relative dates (\"today\", \"last 7 days\", \"this week\"). Returns strain, calories, and heart rate data per cycle.","inputSchema":{"type":"object","properties":{"start":{"description":"Return records after this time (inclusive). ISO 8601 format or relative expression (e.g. \"today\", \"last 7 days\", \"this week\"). A date or time without an offset is UTC; include an offset (e.g. \"2026-09-13T00:00+02:00\") for local time.","type":"string"},"end":{"description":"Return records before this time (exclusive). ISO 8601 format or relative expression. A date or an expression takes in its whole last day; a time is used as given. Defaults to now.","type":"string"},"limit":{"description":"Max records to return (1-25). Defaults to 10.","type":"integer","minimum":1,"maximum":25},"nextToken":{"description":"Pass the previous page's next_token as nextToken and keep the other filters unchanged.","type":"string"}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_sleep_by_id","description":"Get a single sleep record by its ID. Returns sleep stages, duration, respiratory rate, and performance scores.","inputSchema":{"type":"object","properties":{"id":{"type":"string","pattern":"^[a-zA-Z0-9_-]+$","description":"The record ID to look up."}},"required":["id"],"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_workout_by_id","description":"Get a single workout record by its ID. Returns strain, heart rate zones, calories, and sport type. score.percent_recorded is raw: the live API has used 0-1 fractions, while WHOOP OpenAPI documents 0-100 percentages.","inputSchema":{"type":"object","properties":{"id":{"type":"string","pattern":"^[a-zA-Z0-9_-]+$","description":"The record ID to look up."}},"required":["id"],"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_cycle_by_id","description":"Get a single physiological cycle by its ID. Returns strain, calories, and heart rate data.","inputSchema":{"type":"object","properties":{"id":{"type":"integer","minimum":-9007199254740991,"maximum":9007199254740991,"description":"The signed numeric WHOOP cycle ID."}},"required":["id"],"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_sleep_for_cycle","description":"Read the sleep associated with a physiological cycle ID directly from WHOOP API v2.","inputSchema":{"type":"object","properties":{"id":{"type":"integer","minimum":-9007199254740991,"maximum":9007199254740991,"description":"The signed numeric WHOOP cycle ID."}},"required":["id"],"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_recovery_for_cycle","description":"Read the recovery associated with a physiological cycle ID directly from WHOOP API v2.","inputSchema":{"type":"object","properties":{"id":{"type":"integer","minimum":-9007199254740991,"maximum":9007199254740991,"description":"The signed numeric WHOOP cycle ID."}},"required":["id"],"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_activity_id_mapping","description":"Resolve a historical v1 numeric sleep or workout activity ID to its v2 UUID. Does not read activity data.","inputSchema":{"type":"object","properties":{"id":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991,"description":"The record ID to look up."}},"required":["id"],"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_weekly_summary","description":"Get a summarized health report for one week: average recovery, HRV, RHR, sleep duration (time asleep) and quality, workout count with average and highest strain, plus recovery trend direction (null with fewer than four measured days, by this server's rule). Strain is not a linear scale: never add strains up; the load of a day is its own day strain. The week is seven local days, each named by the day you woke up. A value without data is null. Workout figures rest on the workouts that have a score; totals_complete is false while any has none. The strain of the day that is not over is left out. warnings names any WHOOP source that could not be read in full.","inputSchema":{"type":"object","properties":{"week_start":{"description":"First of the seven days. Accepts ISO 8601 or relative expressions like \"last week\", \"this week\". Defaults to most recent Monday.","type":"string"}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"compare_periods","description":"Compare health metrics between two time periods: average recovery, sleep (time asleep) and strain of each, and what changed from the first to the second. A period is a range of local days of up to 90 days, both bounds included; a day is named by when you woke up. A time given for a bound counts for its date as written, but an end at exactly midnight closes the day before. A period that has already started may extend past today; averages use only measured days up to today. Averages without data are null, not zero, and then there is no change or direction. Recovery and sleep change in percent (change_pct); strain, which is not a linear scale, changes in points (change_points): never turn it into a percentage. The strain of the day that is not over is left out. warnings names any WHOOP source that could not be read in full.","inputSchema":{"type":"object","properties":{"period_a_start":{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?(Z|[+-]\\d{2}:\\d{2})?)?$","description":"First day of the first period, YYYY-MM-DD."},"period_a_end":{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?(Z|[+-]\\d{2}:\\d{2})?)?$","description":"Last day of the first period, included."},"period_b_start":{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?(Z|[+-]\\d{2}:\\d{2})?)?$","description":"First day of the second period, YYYY-MM-DD."},"period_b_end":{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?(Z|[+-]\\d{2}:\\d{2})?)?$","description":"Last day of the second period, included."}},"required":["period_a_start","period_a_end","period_b_start","period_b_end"],"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_trend","description":"Analyze one health metric over the last local days, today included: direction, variability and anomalies by linear regression. Direction is improving/declining for metrics with a better direction (lower is better for resting heart rate and respiratory rate) and rising/falling for strain and skin temperature; stable when there is no confident trend. The slope is the change per day. Values and their dates run oldest first; sleep_duration is hours asleep; strain and steps of the day that is not over are left out. With fewer than four measured days status is insufficient_data and trend is null, while the values stay, and from two measured days on their statistics; the limit of four is this server's rule, not a WHOOP standard. warnings names any WHOOP source that could not be read in full.","inputSchema":{"type":"object","properties":{"metric":{"type":"string","enum":["recovery","hrv","rhr","spo2","skin_temp","respiratory_rate","sleep_duration","sleep_performance","strain","steps"],"description":"The health metric to analyze."},"days":{"description":"Number of days to analyze (7-90). Default: 30.","type":"integer","minimum":7,"maximum":90}},"required":["metric"],"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_today","description":"Get today's complete health snapshot in one call: recovery score, last night's sleep, strain and steps of the current cycle, and the latest workout. recovery and sleep are only of a night known to have ended on the local day in date. When the latest night is another one, last_recorded_night holds it with its own date and must not be told as today's: after midnight before the next sleep, after a journey across the date line, or while the sleep cannot be read, when date_estimated is true. Sections without data are null, and the summary names each source that is missing, pending, stale or failed. While WHOOP has not scored the cycle, day_strain is null and steps still count.","inputSchema":{"type":"object","properties":{},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_calendar","description":"Get a day-by-day grid of recovery, sleep, strain and steps. Days are local days, named by the day you woke up; sleep_hours is time asleep. While cycle_complete is false, strain and steps are the totals so far and stay out of the averages. warnings names any WHOOP source that could not be read in full. For every daily metric with personal norms, use get_daily_metrics.","inputSchema":{"type":"object","properties":{"days":{"description":"Number of days to show. Default: 7. Max: 90.","type":"integer","minimum":1,"maximum":90},"start":{"description":"First day to show: a date (YYYY-MM-DD) or an expression such as \"last week\". The grid then runs forward for `days` days, but not past today.","type":"string"}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_baselines","description":"Personal distributions for HRV, resting heart rate, respiratory rate, sleep and recovery over the local days before today, and where the latest value lies in them. latest_date dates that value, which can be older than today. warnings names any WHOOP source that could not be read in full. Not medical advice.","inputSchema":{"type":"object","properties":{"baseline_days":{"type":"integer","minimum":14,"maximum":180}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_sleep_debt","description":"Observed nightly sleep deficits, standing debt and local clock consistency over whole local days, today included. Deficit sum is not outstanding debt or a recovery prediction. warnings names any WHOOP source that could not be read in full.","inputSchema":{"type":"object","properties":{"days":{"type":"integer","minimum":3,"maximum":90},"start":{"type":"string","maxLength":100}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}},{"name":"get_daily_metrics","description":"Every daily WHOOP metric in one table, one row per WHOOP cycle, labelled with the local day you woke up: recovery (score, HRV, resting HR, SpO2, skin temperature), sleep (stages, need, performance, efficiency, consistency, respiratory rate, cycles, disturbances), naps, day strain, energy in kJ and kcal, heart rate, steps and workouts. A day on which two cycles end has two rows (get_calendar gives it one), so period.days counts rows, not calendar days. out_of_norm flags these metrics as high or low against your own previous 30 days: recovery_score, hrv_rmssd_milli, resting_heart_rate, spo2_pct, skin_temp_celsius, respiratory_rate, asleep_hours, day_strain, steps. A recent open cycle outside the default calendar range is returned separately as current_cycle, never relabelled. Use it for any per-day question, comparison, chart or export.","inputSchema":{"type":"object","properties":{"days":{"description":"Number of days to return. Default: 14. Max: 90.","type":"integer","minimum":1,"maximum":90},"start":{"description":"First day to return (ISO date or expression such as \"last month\"). Without it, the table ends today.","type":"string","maxLength":100}},"$schema":"http://json-schema.org/draft-07/schema#","additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}}];
const AGGREGATE_DESCRIPTIONS = {"get_weekly_summary":"Get a summarized health report for one week: average recovery, HRV, RHR, sleep duration (time asleep) and quality, workout count with average and highest strain, plus recovery trend direction (null with fewer than four measured days, by this server's rule). Strain is not a linear scale: never add strains up; the load of a day is its own day strain. The week is seven local days, each named by the day you woke up. A value without data is null. Workout figures rest on the workouts that have a score; totals_complete is false while any has none. The strain of the day that is not over is left out. warnings names any WHOOP source that could not be read in full. Aggregate mode omits individual daily entries. Figures based on fewer than 4 measured days, nights or scored workouts are null. Counts remain visible. A week with no workouts has zero workout energy. Unscored workouts alone give null energy. This provides data reduction, not anonymity. Extremes can reveal a single measurement and overlapping periods can reveal more.","compare_periods":"Compare health metrics between two time periods: average recovery, sleep (time asleep) and strain of each, and what changed from the first to the second. A period is a range of local days of up to 90 days, both bounds included; a day is named by when you woke up. A time given for a bound counts for its date as written, but an end at exactly midnight closes the day before. A period that has already started may extend past today; averages use only measured days up to today. Averages without data are null, not zero, and then there is no change or direction. Recovery and sleep change in percent (change_pct); strain, which is not a linear scale, changes in points (change_points): never turn it into a percentage. The strain of the day that is not over is left out. warnings names any WHOOP source that could not be read in full. Aggregate mode omits individual daily entries. Figures based on fewer than 4 measured days, nights or scored workouts are null. Counts remain visible. A week with no workouts has zero workout energy. Unscored workouts alone give null energy. This provides data reduction, not anonymity. Extremes can reveal a single measurement and overlapping periods can reveal more.","get_trend":"Analyze one health metric over the last local days, today included: direction and variability by linear regression. Direction is improving/declining for metrics with a better direction (lower is better for resting heart rate and respiratory rate) and rising/falling for strain and skin temperature; stable when there is no confident trend. The slope is the change per day. sleep_duration is hours asleep; strain and steps of the day that is not over are left out. With fewer than four measured days status is insufficient_data and trend is null; the limit of four is this server's rule, not a WHOOP standard. warnings names any WHOOP source that could not be read in full. Aggregate mode omits individual daily entries. Figures based on fewer than 4 measured days, nights or scored workouts are null. Counts remain visible. A week with no workouts has zero workout energy. Unscored workouts alone give null energy. This provides data reduction, not anonymity. Extremes can reveal a single measurement and overlapping periods can reveal more.","get_baselines":"Personal distributions for HRV, resting heart rate, respiratory rate, sleep and recovery over the local days before today. warnings names any WHOOP source that could not be read in full. Not medical advice. Aggregate mode omits individual daily entries. Figures based on fewer than 4 measured days, nights or scored workouts are null. Counts remain visible. A week with no workouts has zero workout energy. Unscored workouts alone give null energy. This provides data reduction, not anonymity. Extremes can reveal a single measurement and overlapping periods can reveal more.","get_sleep_debt":"Observed sleep deficit, total and nightly average, and local clock consistency over whole local days, today included. Deficit sum is not outstanding debt or a recovery prediction. warnings names any WHOOP source that could not be read in full. Aggregate mode omits individual daily entries. Figures based on fewer than 4 measured days, nights or scored workouts are null. Counts remain visible. A week with no workouts has zero workout energy. Unscored workouts alone give null energy. This provides data reduction, not anonymity. Extremes can reveal a single measurement and overlapping periods can reveal more."};
const ORIGIN = "https://whoop-mcp.example";
const RESOURCE = ORIGIN + "/mcp";
const DEVICE_ID = "whoop-device";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const SETUP_TOOLS = [
  {name:"begin_whoop_connection",description:"Start a private read-only WHOOP connection for the signed-in owner. Saves the pending device authorization for this owner until approval completes or expires. Returns a short-lived URL and user code; enter the connector password only on the WHOOP MCP server.",inputSchema:{type:"object",properties:{},additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false}},
  {name:"finish_whoop_connection",description:"Complete the owner's previously initiated WHOOP OAuth authorization after they have approved it on the server. Stores encrypted grant credentials, not health records.",inputSchema:{type:"object",properties:{},additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false}},
  {name:"whoop_connection_status",description:"Check whether this signed-in owner's read-only connection is saved here and which WHOOP tools the server last confirmed. It does not ask the server again while it knows them, so a connection that was ended there shows only at the next read. Does not read health records.",inputSchema:{type:"object",properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"forget_whoop_connection",description:"Remove this owner's saved WHOOP connector credentials locally, also when they can no longer be read. Only at the explicit request of the owner. Requires a new authorization for future access.",inputSchema:{type:"object",properties:{},additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:true}}
];
const errorResult = message => ({isError:true,content:[{type:"text",text:message}]});
const KEY_MISSING = "The bridge has no valid BRIDGE_ENCRYPTION_KEY. Nothing was deleted. The owner of the Site has to set the key again.";
const UNREADABLE = "The saved connection cannot be read: the encryption key of this bridge has changed, or the record is damaged. Nothing was deleted. The owner can put the former key back. Only if the owner explicitly asks for it, remove the record with forget_whoop_connection and connect again.";
const NOT_OFFERED = "Your WHOOP MCP server does not offer this tool. In its aggregate privacy mode it has only summaries. Use one of the available_tools that whoop_connection_status names.";
const UNCONFIRMED = "The WHOOP MCP server did not say which tools it has, so none of them is offered yet. Ask for whoop_connection_status again in a minute.";
const FAILED = "WHOOP MCP reported an error while reading this data.";
const FAILURES = new Map([
  ["invalid_dates","The dates were not accepted. Give them as YYYY-MM-DD, or a period such as \"last 7 days\", that does not start in the future."],
  ["invalid_input","The request was not accepted. Check its parameters and the range of dates."],
  ["request_limit","The WHOOP MCP server reached its local WHOOP request limit. Wait briefly before retrying."],
  ["whoop_unreachable","WHOOP cannot be reached right now. Try again in a few minutes."],
  ["whoop_authorization","The WHOOP MCP server cannot use its own WHOOP sign-in right now. Try again in a few minutes; if it stays so, the owner has to sign in to WHOOP again on that server. This connection is not affected."],
  ["contract","WHOOP sent this data in a form that the WHOOP MCP server does not know. Trying again does not help; tell the owner of the server."],
]);
/** What the server says of a failure, in the words of the bridge: only its kind is passed on. */
function failureText(meta) {
  if(meta?.reason!=="whoop_error")return FAILURES.get(meta?.reason)??FAILED;
  return [400,404,422].includes(meta.status)
    ? "WHOOP has no such record or refused the parameters. Check the IDs and dates rather than trying again."
    : "WHOOP refused the request or failed. Try again later.";
}
const okResult = value => ({isError:false,content:[{type:"text",text:JSON.stringify(value)}]});
const chars = s => new TextEncoder().encode(s);
const b64 = v => btoa(String.fromCharCode(...new Uint8Array(v)));
const unb64 = s => Uint8Array.from(atob(s),x=>x.charCodeAt(0));
async function getKey(env) {
  if(typeof env.BRIDGE_ENCRYPTION_KEY!=="string"||!/^[a-f0-9]{64}$/.test(env.BRIDGE_ENCRYPTION_KEY))throw new Error("Missing encryption configuration");
  const raw=Uint8Array.from(env.BRIDGE_ENCRYPTION_KEY.match(/../g),h=>parseInt(h,16));
  return crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]);
}
export async function encryptState(env,owner,value) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const result=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:chars(JSON.stringify([ORIGIN,owner]))},await getKey(env),chars(JSON.stringify(value)));
  return b64(iv)+"."+b64(result);
}
export async function decryptState(env,owner,value) {
  const parts=value.split(".");
  if(parts.length!==2)throw new Error("Invalid encrypted state");
  const result=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(parts[0]),additionalData:chars(JSON.stringify([ORIGIN,owner]))},await getKey(env),unb64(parts[1]));
  return JSON.parse(new TextDecoder().decode(result));
}
async function withLease(env,owner,fn) {
  if(!env.DB)throw new Error("Database unavailable");
  const stamp=Date.now(), lease=crypto.randomUUID();
  await env.DB.prepare("INSERT INTO oauth_connection (owner) VALUES (?) ON CONFLICT(owner) DO NOTHING").bind(owner).run();
  const lock=await env.DB.prepare("UPDATE oauth_connection SET lease=?,locked_until=? WHERE owner=? AND locked_until<?").bind(lease,stamp+120000,owner,stamp).run();
  if(lock.meta?.changes!==1)return errorResult("Connection is busy; retry after the current read or authorization finishes.");
  try {
    const row=await env.DB.prepare("SELECT kind,ciphertext FROM oauth_connection WHERE owner=? AND lease=?").bind(owner,lease).first();
    if(!row)throw new Error("Connection state unavailable");
    let state=null,unreadable=false;
    if(row.ciphertext)try{state=await decryptState(env,owner,row.ciphertext);}catch{unreadable=true;}
    const save=async(kind,value)=>{
      const ciphertext=value ? await encryptState(env,owner,value) : null;
      const update=await env.DB.prepare("UPDATE oauth_connection SET kind=?,ciphertext=? WHERE owner=? AND lease=?").bind(kind,ciphertext,owner,lease).run();
      if(update.meta?.changes!==1)throw new Error("Connection update failed");
    };
    return await fn(row.kind,state,save,unreadable);
  } finally {
    await env.DB.prepare("UPDATE oauth_connection SET lease=NULL,locked_until=0 WHERE owner=? AND lease=?").bind(owner,lease).run();
  }
}
async function tokenRequest(path,params,fetcher=fetch) {
  const response=await fetcher(ORIGIN+path,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","Accept":"application/json"},body:new URLSearchParams(params),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});
  let body;
  try {body=await response.json();} catch {throw new Error("Invalid authorization response");}
  return {ok:response.ok,body};
}
function validTokenResponse(body) {
  return typeof body?.access_token==="string"&&body.access_token.length>20&&body.access_token.length<10000&&typeof body.refresh_token==="string"&&body.refresh_token.length>20&&body.refresh_token.length<10000&&Number.isFinite(body.expires_in)&&body.expires_in>0&&String(body.token_type).toLowerCase()==="bearer";
}
const toToken = b => ({access_token:b.access_token,refresh_token:b.refresh_token,expires_at:Date.now()+b.expires_in*1000});
export function safeDeviceResponse(body) {
  if(typeof body?.device_code!=="string"||body.device_code.length<20||body.device_code.length>256||typeof body.user_code!=="string"||!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(body.user_code)||!Number.isFinite(body.expires_in)||body.expires_in<=0||body.expires_in>900)return null;
  let url;
  try {url=new URL(body.verification_uri_complete);} catch {return null;}
  if(url.origin!==ORIGIN||url.pathname!=="/device"||url.searchParams.get("user_code")!==body.user_code||url.username||url.password||url.hash||Array.from(url.searchParams.keys()).some(k=>k!=="user_code"))return null;
  return {device_code:body.device_code,user_code:body.user_code,verification_url:url.href,expires_at:Date.now()+body.expires_in*1000,interval:Math.max(5,Math.min(30,Number(body.interval)||5)),next_poll_at:0};
}
const viewPending=state=>okResult({status:"authorization_required",url:state.verification_url,user_code:state.user_code,expires_at:new Date(state.expires_at).toISOString(),instruction:"Open the URL, verify the code, enter your connector password on your own WHOOP MCP server, then tell Dot authorization is complete."});
function validArgs(schema,args) {
  if(!args||typeof args!=="object"||Array.isArray(args))return false;
  const props=schema.properties??{};
  if(Object.keys(args).some(k=>!Object.hasOwn(props,k)))return false;
  if((schema.required??[]).some(k=>!Object.hasOwn(args,k)))return false;
  for(const [k,v] of Object.entries(args)) {
    const spec=props[k];
    if(spec.type==="integer"&&(!Number.isSafeInteger(v)||(spec.minimum!==undefined&&v<spec.minimum)||(spec.maximum!==undefined&&v>spec.maximum)||(spec.exclusiveMinimum!==undefined&&v<=spec.exclusiveMinimum)))return false;
    if(spec.type==="string"&&(typeof v!=="string"||v.length>(spec.maxLength??4096)||(spec.enum&&!spec.enum.includes(v))||(spec.pattern&&!new RegExp(spec.pattern).test(v))))return false;
  }
  return true;
}
export {validArgs};
async function readRPC(response,id) {
  if(!response.ok)throw Object.assign(new Error("Upstream request failed"),{status:response.status});
  if(response.headers.get("content-type")?.includes("application/json")){
    const payload=await response.json();
    if(payload.id!==id||payload.jsonrpc!=="2.0")throw new Error("Invalid upstream response");
    return payload;
  }
  if(!response.headers.get("content-type")?.includes("text/event-stream")||!response.body)throw new Error("Invalid upstream response");
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let buffer="", bytes=0;
  try {
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      bytes+=value.length;
      if(bytes>4*1024*1024)throw new Error("Upstream response too large");
      buffer+=decoder.decode(value,{stream:true});
      const parts=buffer.split(/\r?\n\r?\n/);buffer=parts.pop()??"";
      for(const event of parts) {
        const data=event.split(/\r?\n/).filter(line=>line.startsWith("data:")).map(line=>line.slice(5).trimStart()).join("\n");
        if(!data)continue;
        let msg;try{msg=JSON.parse(data);}catch{continue;}
        if(msg.id===id&&msg.jsonrpc==="2.0")return msg;
      }
    }
  } finally {await reader.cancel().catch(()=>{});}
  throw new Error("No matching upstream response");
}
async function withSession(access,fetcher,work) {
  let session, version="2025-03-26";
  const send=async(method,params,id)=>{
    const headers={"Authorization":"Bearer "+access,"Accept":"application/json, text/event-stream","Content-Type":"application/json"};
    if(session)headers["Mcp-Session-Id"]=session;
    if(method!=="initialize")headers["MCP-Protocol-Version"]=version;
    const response=await fetcher(RESOURCE,{method:"POST",headers,body:JSON.stringify({jsonrpc:"2.0",...(id!==null?{id}:{}),method,params}),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(method==="tools/call"?45000:10000)});
    if(method==="initialize")session=response.headers.get("mcp-session-id");
    if(id===null){if(!response.ok)throw Object.assign(new Error("Notification failed"),{status:response.status});if(response.body)await response.body.cancel();return null;}
    return readRPC(response,id);
  };
  try{
    const init=await send("initialize",{protocolVersion:version,capabilities:{},clientInfo:{name:"private-chatgpt-bridge",version:"0.2.0"}},1);
    if(init.error||!init.result?.protocolVersion)throw new Error("MCP initialization failed");
    version=init.result.protocolVersion;
    await send("notifications/initialized",{},null);
    return await work(send);
  }finally{
    if(session) {
      try{const response=await fetcher(RESOURCE,{method:"DELETE",headers:{Authorization:"Bearer "+access,"Mcp-Session-Id":session,"MCP-Protocol-Version":version},redirect:"error",signal:AbortSignal.timeout(5000)});if(response.body)await response.body.cancel();}catch{}
    }
  }
}
/** The tools of this bridge that the server has as well; its privacy mode decides. */
async function availableTools(send) {
  const answer=await send("tools/list",{},3);
  if(!Array.isArray(answer.result?.tools))throw new Error("Tool discovery failed");
  const names=new Set(answer.result.tools.map(t=>t?.name));
  return WHOOP_TOOLS.map(t=>t.name).filter(name=>names.has(name));
}
/**
 * One read. `discover` asks first which tools the server has, and `learn` gets
 * the answer. A failure of unknown kind may be a tool that is no longer there.
 */
export async function callMcp(access,name,args,fetcher=fetch,{discover=false,learn=async()=>{}}={}) {
  return withSession(access,fetcher,async send=>{
    const isMissing=async()=>{
      try{const names=await availableTools(send);await learn(names);return !names.includes(name);}
      catch{return false;}
    };
    if(discover&&await isMissing())return errorResult(NOT_OFFERED);
    const {result}=await send("tools/call",{name,arguments:args},2);
    if(!result||result.isError)return errorResult(!result?._meta?.reason&&await isMissing()?NOT_OFFERED:failureText(result?._meta));
    const read={isError:false,content:Array.isArray(result.content)?result.content.filter(v=>v.type==="text"&&typeof v.text==="string").map(v=>({type:"text",text:v.text})):[]};
    if(result.structuredContent!==undefined)read.structuredContent=result.structuredContent;
    return read;
  });
}
/** Ask the server which tools it has and keep the answer with the connection. */
async function confirmTools(state,save) {
  return withSession(state.access_token,fetch,async send=>{
    const tools=await availableTools(send);
    await save("connected",{...state,tools});
    return tools;
  });
}
/** A connection is worth no more than what its server has confirmed. */
const authorized=(tools,more={})=>okResult({status:"authorized",available_tools:tools??[],...(!tools?.length&&{advice:UNCONFIRMED}),...more,live_data_stored:false});
/**
 * What tools/list offers this owner: everything the bridge can do while there is
 * no connection, and with one only what its server has confirmed to have. While
 * nobody knows what that is, no WHOOP tool is offered.
 */
async function offeredTools(request,env) {
  const owner=request.headers.get("oai-authenticated-user-id");
  if(!owner||!env?.DB)return WHOOP_TOOLS;
  try{
    const row=await env.DB.prepare("SELECT kind,ciphertext FROM oauth_connection WHERE owner=?").bind(owner).first();
    if(row?.kind!=="connected")return WHOOP_TOOLS;
    const {tools}=await decryptState(env,owner,row.ciphertext);
    const offered=WHOOP_TOOLS.filter(t=>tools.includes(t.name));
    // Only the aggregate mode has no profile
    return tools.includes("get_profile")?offered:offered.map(t=>({...t,description:AGGREGATE_DESCRIPTIONS[t.name]??t.description}));
  }catch{return [];}
}
async function connectionAction(name,args,request,env) {
  const owner=request.headers.get("oai-authenticated-user-id");
  if(!owner)return errorResult("Authenticated owner identity is required.");
  const schema=[...SETUP_TOOLS,...WHOOP_TOOLS].find(t=>t.name===name);
  if(!schema||!validArgs(schema.inputSchema,args))return errorResult("Invalid or unrecognized tool arguments.");
  return withLease(env,owner,async(kind,state,save,unreadable)=>{
    const now=Date.now();
    // First of all: the owner must be able to give up what nobody can read any more.
    if(name==="forget_whoop_connection"){await save("none",null);return okResult({status:"local_credentials_removed"});}
    try{await getKey(env);}catch{return errorResult(KEY_MISSING);}
    if(unreadable)return name==="whoop_connection_status"?okResult({status:"unreadable",advice:UNREADABLE,live_data_stored:false}):errorResult(UNREADABLE);
    const asksStatus=name==="whoop_connection_status";
    if(asksStatus&&kind!=="connected")return okResult({status:kind==="pending"&&state?.expires_at>now?"authorization_required":"not_connected",live_data_stored:false});
    if(asksStatus&&state?.tools?.length)return authorized(state.tools);
    if(name==="begin_whoop_connection"){
      if(kind==="connected")return okResult({status:"already_authorized"});
      if(kind==="pending"&&state?.expires_at>now)return viewPending(state);
      const response=await tokenRequest("/device_authorization",{client_id:DEVICE_ID,scope:"mcp",resource:RESOURCE});
      if(!response.ok)return errorResult("Device authorization is not available on the current WHOOP MCP server.");
      const device=safeDeviceResponse(response.body);
      if(!device)return errorResult("Server returned an unexpected authorization destination.");
      await save("pending",device);
      return viewPending(device);
    }
    if(name==="finish_whoop_connection"){
      if(kind==="connected")return okResult({status:"already_authorized"});
      if(kind!=="pending"||!state||state.expires_at<=now){await save("none",null);return errorResult("Authorization expired. Start a new connection.");}
      if(state.next_poll_at>now)return errorResult("Please wait briefly before checking authorization again.");
      state.next_poll_at=now+state.interval*1000;
      await save("pending",state);
      const response=await tokenRequest("/token",{grant_type:DEVICE_GRANT,client_id:DEVICE_ID,device_code:state.device_code,resource:RESOURCE});
      if(!response.ok){
        if(response.body?.error==="slow_down"){state.interval=Math.min(60,state.interval+5);state.next_poll_at=now+state.interval*1000;await save("pending",state);}
        if(["invalid_grant","expired_token"].includes(response.body?.error))await save("none",null);
        return errorResult(response.body?.error==="authorization_pending"?"Waiting for owner approval on the server.":"Authorization not completed. Check the approval page or start a new connection.");
      }
      if(!validTokenResponse(response.body)){await save("none",null);return errorResult("Authorization response is incomplete. Start a new connection.");}
      const token=toToken(response.body);
      await save("connected",token);
      return authorized(await confirmTools(token,save).catch(()=>undefined),{read_only:true});
    }
    if(kind!=="connected"||!state)return errorResult("WHOOP is not connected. Start and complete owner authorization first.");
    let discover=!state.tools?.includes(name);
    if(state.expires_at<=now+60000){
      const old=state.refresh_token;
      // Do not retry a potentially consumed refresh token after a crash or network uncertainty.
      await save("none",null);
      const response=await tokenRequest("/token",{grant_type:"refresh_token",client_id:DEVICE_ID,refresh_token:old,scope:"mcp",resource:RESOURCE}).catch(()=>null);
      if(!response)return errorResult("The renewal of the authorization got no certain answer, so it was ended. Please reconnect.");
      if(!response.ok||!validTokenResponse(response.body))return errorResult("WHOOP authorization expired. Please reconnect.");
      state={...toToken(response.body),tools:state.tools};await save("connected",state);
      discover=true;
    }
    const learn=tools=>save("connected",{...state,tools});
    try{return asksStatus?authorized(await confirmTools(state,save)):await callMcp(state.access_token,name,args,fetch,{discover,learn});}
    catch(e){if(e.status===401){await save("none",null);return errorResult("WHOOP authorization is no longer valid. Reconnect.");}return asksStatus?authorized():errorResult("WHOOP MCP is temporarily unavailable; no measurements were retrieved.");}
  });
}

const VERSION = "2026-07-28";
const tool = {
  name: "whoop_cloud_connection_test",
  description: "Test whether ChatGPT can reach this private cloud plugin. Checks the cloud plugin and the existing WHOOP MCP server public service status. No WHOOP account access or health measurements.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true }
};
const UPSTREAM_HEALTH = "https://whoop-mcp.example/health";
export async function connectivityStatus(fetcher = fetch) {
  let upstream_status = "unavailable";
  try {
    const response = await fetcher(UPSTREAM_HEALTH, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5000)
    });
    upstream_status = response.ok ? "reachable" : "unavailable";
    if (response.body) await response.body.cancel();
  } catch {
    // No upstream details, credentials, or payloads are exposed.
  }
  return { connected: true, mode: "connectivity_test_only", upstream_status, live_whoop_data_available: false };
}
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WHOOP Cloud Bridge</title><style>body{font:16px/1.6 system-ui;background:#10171e;color:#eff4f7;margin:0}main{max-width:640px;margin:auto;padding:6rem 1.5rem}h1{font-size:2rem;line-height:1.15}aside{background:#1b2832;padding:1.5rem;border-radius:16px;border:1px solid #354650}strong{color:#86e2bd}</style><main><h1>WHOOP Cloud Bridge</h1><p>Private read-only WHOOP adapter for your ChatGPT assistant.</p><aside><strong>Owner-private connection</strong><p>This plugin uses a separate owner-approved OAuth grant for live, read-only requests. Health readings are retrieved only when requested and are not stored by the bridge. Grant credentials are encrypted.</p><p>Authorize a separate, read-only connection from ChatGPT to enable live data.</p></aside><p>Ask ChatGPT to start WHOOP authorization. Approve only the connection you initiated.</p></main></html>`;
function rpc(id, result) {
  return Response.json({jsonrpc:"2.0",id,result:{...result,resultType:"complete"}},{headers:{"Cache-Control":"no-store"}});
}
// Tool visibility depends on the owner's grant and the upstream privacy mode.
function catalog(id, result) {
  return rpc(id,{...result,ttlMs:0,cacheScope:"private"});
}
function error(id, code, message) { return Response.json({jsonrpc:"2.0",id,error:{code,message}},{headers:{"Cache-Control":"no-store"}}); }
export default {
  async fetch(request,env) {
    const {pathname}=new URL(request.url);
    if (pathname === "/" && request.method==="GET") return new Response(page,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}});
    if (pathname !== "/mcp") return new Response("Not found",{status:404});
    if (request.method !== "POST") return new Response("Method not allowed",{status:405,headers:{Allow:"POST"}});
    let body;
    try{body=await request.json();}catch{return error(null,-32700,"Parse error");}
    if (!body || typeof body !== "object" || Array.isArray(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") return error(null,-32600,"Invalid request");
    const id=body.id??null;
    if(body.method.startsWith("notifications/") && body.id===undefined) return new Response(null,{status:202});
    switch(body.method){
      case "server/discover":return catalog(id,{supportedVersions:[VERSION],capabilities:{tools:{}},serverInfo:{name:"whoop-dot-bridge",version:"0.1.0"}});
      case "initialize":return rpc(id,{protocolVersion:body.params?.protocolVersion??VERSION,capabilities:{tools:{}},serverInfo:{name:"whoop-dot-bridge",version:"0.1.0"}});
      case "ping":return rpc(id,{});
      case "tools/list":return catalog(id,{tools:[tool,...SETUP_TOOLS,...await offeredTools(request,env)]});
      case "tools/call":
        if(body.params?.name!==tool.name) {
          try {return rpc(id,await connectionAction(body.params?.name,body.params?.arguments??{},request,env??{}));}
          catch {return rpc(id,errorResult("Connection unavailable. No personal data were retrieved."));}
        }
        if(body.params.arguments!==undefined && (!body.params.arguments || typeof body.params.arguments!=="object" || Array.isArray(body.params.arguments) || Object.keys(body.params.arguments).length!==0))return error(id,-32602,"Expected no arguments");
        return rpc(id,{content:[{type:"text",text:JSON.stringify(await connectivityStatus())}],isError:false});
      default:return error(id,-32601,"Method not found");
    }
  }
};
