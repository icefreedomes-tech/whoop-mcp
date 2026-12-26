import test from "node:test";
import assert from "node:assert/strict";
import worker, {connectivityStatus,encryptState,decryptState,safeDeviceResponse,callMcp,validArgs} from "./index.js";
const invoke=async (method,params)=> (await worker.fetch(new Request("https://test.invalid/mcp",{method:"POST",body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}))).json();
test("discovers a supported protocol",async()=>assert.deepEqual((await invoke("server/discover")).result.supportedVersions,["2026-07-28"]));
test("exposes all 20 read-only WHOOP tools plus setup",async()=>{const t=(await invoke("tools/list")).result.tools;assert.equal(t.length,25);assert.equal(t.find(x=>x.name==="get_today").annotations.readOnlyHint,true);assert.equal(t.filter(x=>x.annotations?.readOnlyHint===true).length,21);});
test("checks only the fixed public upstream health endpoint",async()=>{
  let called=0;
  const r=await connectivityStatus(async(url,opts)=>{
    called++;
    assert.equal(url,"https://whoop-mcp.example/health");
    assert.equal(opts.method,"GET");
    assert.equal(opts.redirect,"error");
    assert.equal(opts.headers,undefined);
    return new Response("do not relay", {status:200});
  });
  assert.equal(called,1);
  assert.deepEqual(r,{connected:true,mode:"connectivity_test_only",upstream_status:"reachable",live_whoop_data_available:false});
});
test("fails closed if upstream is unavailable",async()=>{
  const r=await connectivityStatus(async()=>{throw new Error("network failure");});
  assert.equal(r.upstream_status,"unavailable");
  assert.equal(r.live_whoop_data_available,false);
});
test("rejects unrecognized tool and unexpected arguments",async()=>{assert.equal((await invoke("tools/call",{name:"get_today"})).result.isError,true);assert.equal((await invoke("tools/call",{name:"whoop_cloud_connection_test",arguments:{token:"dummy"}})).error.code,-32602);});

test("encrypts secrets and binds to owner",async()=>{const env={BRIDGE_ENCRYPTION_KEY:"ab".repeat(32)},value={refresh_token:"dummy secret"};const e=await encryptState(env,"owner-a",value);assert(!e.includes("dummy"));assert.deepEqual(await decryptState(env,"owner-a",e),value);await assert.rejects(decryptState(env,"owner-b",e));});
test("rejects foreign verification URLs and accepts upstream",()=>{const state={device_code:"abc".repeat(11),user_code:"ABC1-DEF2",verification_uri_complete:"https://evil.invalid/device?user_code=ABC1-DEF2",expires_in:600,interval:5};assert.equal(safeDeviceResponse(state),null);state.verification_uri_complete="https://whoop-mcp.example/device?user_code=ABC1-DEF2";assert.equal(safeDeviceResponse(state).user_code,"ABC1-DEF2");});
test("validate strict argument schemas",()=>{const schema={properties:{days:{type:"integer",minimum:1,maximum:90}},required:["days"]};assert(validArgs(schema,{days:7}));assert(!validArgs(schema,{days:91}));assert(!validArgs(schema,{days:"7"}));assert(!validArgs(schema,{days:7,url:"https://evil.invalid"}));});
test("MCP protocol session handshake, read and cleanup",async()=>{const calls=[];const fetcher=async(url,opts)=>{assert.equal(url,"https://whoop-mcp.example/mcp");assert.equal(opts.headers.Authorization,"Bearer synthetic-access");calls.push(opts.method);if(opts.method==="DELETE"){assert.equal(opts.headers["Mcp-Session-Id"],"synthetic-session");return new Response(null,{status:204});}const b=JSON.parse(opts.body);calls.push(b.method);if(b.method==="initialize")return Response.json({jsonrpc:"2.0",id:1,result:{protocolVersion:"2025-03-26"}},{headers:{"Mcp-Session-Id":"synthetic-session"}});assert.equal(opts.headers["Mcp-Session-Id"],"synthetic-session");if(b.method==="notifications/initialized")return new Response(null,{status:202});assert.equal(b.params.name,"get_today");return new Response('data: '+JSON.stringify({jsonrpc:"2.0",id:2,result:{content:[{type:"text",text:"synthetic measurement"}]}})+"\n\n",{headers:{"Content-Type":"text/event-stream"}});};const r=await callMcp("synthetic-access","get_today",{},fetcher);assert.equal(r.content[0].text,"synthetic measurement");assert.deepEqual(calls,["POST","initialize","POST","notifications/initialized","POST","tools/call","DELETE"]);});
test("owner authorization roundtrip and user isolation with synthetic upstream",async()=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {readFileSync}=await import("node:fs");
  const db=new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../drizzle/0000_oauth.sql",import.meta.url),"utf8"));
  const env={BRIDGE_ENCRYPTION_KEY:"ac".repeat(32),DB:{prepare(sql){const stmt=db.prepare(sql);return {bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)}}}}}}};
  const real=globalThis.fetch;
  globalThis.fetch=async (url,opts)=>{
    const u=new URL(url);
    if(u.pathname==="/device_authorization")return Response.json({device_code:"synthetic-device-code-123456",user_code:"ABC1-DEF2",verification_uri_complete:u.origin+"/device?user_code=ABC1-DEF2",expires_in:600,interval:5});
    if(u.pathname==="/token")return Response.json({access_token:"synthetic-access-token-123456",refresh_token:"synthetic-refresh-token-123456",expires_in:3600,token_type:"Bearer"});
    if(opts.method==="DELETE")return new Response(null,{status:204});
    const b=JSON.parse(opts.body);
    if(b.method==="initialize")return Response.json({jsonrpc:"2.0",id:1,result:{protocolVersion:"2025-03-26"}},{headers:{"Mcp-Session-Id":"synthetic-session"}});
    if(b.method==="notifications/initialized")return new Response(null,{status:202});
    return Response.json({jsonrpc:"2.0",id:2,result:{content:[{type:"text",text:"synthetic reading"}]}});
  };
  const act=async(owner,name,args={})=>{
    const headers=owner?{"oai-authenticated-user-id":owner}:{};
    const r=await worker.fetch(new Request("https://test.invalid/mcp",{method:"POST",headers,body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),env);
    return (await r.json()).result;
  };
  try{
    assert.equal((await act(null,"begin_whoop_connection")).isError,true);
    assert.equal((await act("a","get_today")).isError,true);
    const started=JSON.parse((await act("a","begin_whoop_connection")).content[0].text);
    assert.equal(started.status,"authorization_required");
    assert(!JSON.stringify(started).includes("synthetic-device-code"));
    const pending=db.prepare("SELECT ciphertext FROM oauth_connection WHERE owner='a'").get().ciphertext;
    assert(!pending.includes("synthetic-device-code"));
    const done=JSON.parse((await act("a","finish_whoop_connection")).content[0].text);
    assert.equal(done.status,"authorized");
    assert.equal((await act("a","get_today")).content[0].text,"synthetic reading");
    assert.equal((await act("b","get_today")).isError,true);
    assert.equal((await act("a","forget_whoop_connection")).isError,false);
    assert.equal((await act("a","get_today")).isError,true);
  }finally{globalThis.fetch=real;db.close();}
});

test('concurrent reads cannot replay an expired refresh token; uncertain refresh requires reconnect',async()=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {readFileSync}=await import('node:fs');
  const db=new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../drizzle/0000_oauth.sql',import.meta.url),'utf8'));
  const env={BRIDGE_ENCRYPTION_KEY:'ad'.repeat(32),DB:{prepare(sql){const stmt=db.prepare(sql);return {bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)}}}}}}};
  const original=globalThis.fetch;
  let refreshes=0, fail=false, enter, release;
  const started=new Promise(resolve=>{enter=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const owner='synthetic-owner';
  const expired=()=>encryptState(env,owner,{access_token:'synthetic-expired-access',refresh_token:'synthetic-old-refresh',expires_at:Date.now()-1});
  const act=async(name)=>{
    const r=await worker.fetch(new Request('https://test.invalid/mcp',{method:'POST',headers:{'oai-authenticated-user-id':owner},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{}}})}),env);
    return (await r.json()).result;
  };
  db.prepare('INSERT INTO oauth_connection (owner,kind,ciphertext) VALUES (?, ?, ?)').run(owner,'connected',await expired());
  globalThis.fetch=async (url,opts)=>{
    assert.equal(new URL(url).origin,'https://whoop-mcp.example');
    if(new URL(url).pathname==='/token') {
      refreshes++;
      assert.equal(opts.body.get('refresh_token'),'synthetic-old-refresh');
      assert.equal(db.prepare('SELECT kind FROM oauth_connection WHERE owner=?').get(owner).kind,'none');
      if(fail)throw new Error('simulated network uncertainty');
      enter();await gate;
      return Response.json({access_token:'synthetic-rotated-access-123456',refresh_token:'synthetic-rotated-refresh-123456',expires_in:3600,token_type:'Bearer'});
    }
    assert.equal(opts.headers.Authorization,'Bearer synthetic-rotated-access-123456');
    if(opts.method==='DELETE')return new Response(null,{status:204});
    const b=JSON.parse(opts.body);
    if(b.method==='initialize')return Response.json({jsonrpc:'2.0',id:1,result:{protocolVersion:'2025-03-26'}},{headers:{'Mcp-Session-Id':'synthetic-session'}});
    if(b.method==='notifications/initialized')return new Response(null,{status:202});
    return Response.json({jsonrpc:'2.0',id:2,result:{content:[{type:'text',text:'synthetic reading'}]}});
  };
  try {
    const first=act('get_today');
    await started;
    assert.equal((await act('get_today')).isError,true);
    release();
    assert.equal((await first).content[0].text,'synthetic reading');
    assert.equal((await act('get_today')).content[0].text,'synthetic reading');
    assert.equal(refreshes,1);
    const stored=db.prepare('SELECT ciphertext FROM oauth_connection WHERE owner=?').get(owner).ciphertext;
    assert.equal((await decryptState(env,owner,stored)).refresh_token,'synthetic-rotated-refresh-123456');
    db.prepare('UPDATE oauth_connection SET kind=?, ciphertext=? WHERE owner=?').run('connected',await expired(),owner);
    fail=true;
    assert.equal((await act('get_today')).isError,true);
    assert.equal((await act('get_today')).isError,true);
    assert.equal(refreshes,2);
    assert.equal(db.prepare('SELECT kind FROM oauth_connection WHERE owner=?').get(owner).kind,'none');
  } finally {release();globalThis.fetch=original;db.close();}
});
