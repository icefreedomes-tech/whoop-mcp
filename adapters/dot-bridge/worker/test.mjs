import test from "node:test";
import assert from "node:assert/strict";
import worker, {connectivityStatus,encryptState,decryptState,safeDeviceResponse,callMcp,validArgs} from "./index.js";
const invoke=async (method,params)=> (await worker.fetch(new Request("https://test.invalid/mcp",{method:"POST",body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}))).json();
test("discovers a supported protocol",async()=>assert.deepEqual((await invoke("server/discover")).result.supportedVersions,["2026-07-28"]));
test("exposes all 20 read-only WHOOP tools plus setup",async()=>{const t=(await invoke("tools/list")).result.tools;assert.equal(t.length,25);assert.equal(t.find(x=>x.name==="get_today").annotations.readOnlyHint,true);assert.equal(t.find(x=>x.name==="whoop_cloud_connection_test").annotations.readOnlyHint,true);assert.match(t.find(x=>x.name==="begin_whoop_connection").description,/saves the pending device authorization/i);assert.equal(t.filter(x=>x.annotations?.readOnlyHint===true).length,22);});
test("modern responses identify completion and keep discovery and tool lists private",async()=>{
  for(const method of ["server/discover","tools/list"]) {
    const {result}=await invoke(method);
    assert.equal(result.resultType,"complete");
    assert.equal(result.ttlMs,0);
    assert.equal(result.cacheScope,"private");
  }
  for(const method of ["ping","initialize"]) {
    const {result}=await invoke(method);
    assert.equal(result.resultType,"complete");
    assert.equal(result.ttlMs,undefined);
  }
  const {result}=await invoke("tools/call",{name:"get_today",arguments:{}});
  assert.equal(result.resultType,"complete");
  assert.equal(result.isError,true);
});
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

/** The storage of a Site, and the owner's calls to the bridge that uses it. */
async function site(key){
  const {DatabaseSync}=await import("node:sqlite");
  const {readFileSync}=await import("node:fs");
  const db=new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../drizzle/0000_oauth.sql",import.meta.url),"utf8"));
  const prepare=sql=>{
    const statement=db.prepare(sql);
    return {bind:(...args)=>({
      run:async()=>({meta:{changes:Number(statement.run(...args).changes)}}),
      first:async()=>statement.get(...args),
    })};
  };
  const env={BRIDGE_ENCRYPTION_KEY:key,DB:{prepare}};
  const ask=async(owner,method,params)=>{
    const body=JSON.stringify({jsonrpc:"2.0",id:1,method,params});
    const headers={"oai-authenticated-user-id":owner};
    const request=new Request("https://test.invalid/mcp",{method:"POST",headers,body});
    return (await (await worker.fetch(request,env)).json()).result;
  };
  const call=async(owner,name)=>{
    const {isError,content}=await ask(owner,"tools/call",{name,arguments:{}});
    return {isError,text:content[0].text};
  };
  const row=owner=>db.prepare("SELECT kind,ciphertext FROM oauth_connection WHERE owner=?").get(owner);
  const store=async(owner,value)=>db
    .prepare("INSERT INTO oauth_connection (owner,kind,ciphertext) VALUES (?,'connected',?)")
    .run(owner,await encryptState(env,owner,value));
  return {db,env,ask,call,row,store};
}
const synthetic=name=>({access_token:`synthetic-access-${name}`,refresh_token:`synthetic-refresh-${name}`,expires_at:Date.now()+3600000});
const damages={
  "another key":({env})=>{env.BRIDGE_ENCRYPTION_KEY="ef".repeat(32);},
  "a damaged record":({db})=>{db.prepare("UPDATE oauth_connection SET ciphertext='AAAA.BBBB' WHERE owner='a'").run();},
};
for(const [what,damage] of Object.entries(damages))test(`with ${what} nothing is lost until the owner says so`,async t=>{
  const here=await site("ab".repeat(32));
  t.after(()=>here.db.close());
  await here.store("a",synthetic("a"));
  await here.store("b",synthetic("b"));
  const requests=[];
  t.mock.method(globalThis,"fetch",async url=>{
    requests.push(new URL(url).pathname);
    return Response.json({device_code:"synthetic-device-code-123456",user_code:"ABC1-DEF2",verification_uri_complete:"https://whoop-mcp.example/device?user_code=ABC1-DEF2",expires_in:600});
  });
  damage(here);
  const before=here.row("a"),other=here.row("b");

  assert.equal(JSON.parse((await here.call("a","whoop_connection_status")).text).status,"unreadable");
  for(const name of ["begin_whoop_connection","finish_whoop_connection","get_today"]){
    const {isError,text}=await here.call("a",name);
    assert.equal(isError,true);
    assert.match(text,/cannot be read.*Nothing was deleted.*forget_whoop_connection/);
  }
  assert.deepEqual(here.row("a"),before);
  assert.deepEqual(requests,[]);
  // Nobody knows what the server has, so only the commands of the bridge are offered
  assert.equal((await here.ask("a","tools/list")).tools.length,5);

  assert.equal((await here.call("a","forget_whoop_connection")).isError,false);
  assert.equal(here.row("a").ciphertext,null);
  assert.deepEqual(here.row("b"),other);
  assert.equal(JSON.parse((await here.call("a","begin_whoop_connection")).text).status,"authorization_required");
});
test("without a usable key it says so, and only forgetting works",async t=>{
  const here=await site("ab".repeat(32));
  t.after(()=>here.db.close());
  await here.store("a",synthetic("a"));
  t.mock.method(globalThis,"fetch",async()=>assert.fail("no request"));
  here.env.BRIDGE_ENCRYPTION_KEY="too short";
  for(const name of ["whoop_connection_status","begin_whoop_connection","get_today"]){
    const {isError,text}=await here.call("a",name);
    assert.equal(isError,true);
    assert.match(text,/BRIDGE_ENCRYPTION_KEY/);
    assert.doesNotMatch(text,/too short/);
  }
  assert.equal(here.row("a").kind,"connected");
  assert.equal((await here.call("a","forget_whoop_connection")).isError,false);
  assert.equal(here.row("a").kind,"none");
});
test("a renewal without a certain answer asks for a new connection",async t=>{
  const here=await site("ab".repeat(32));
  t.after(()=>here.db.close());
  await here.store("a",{...synthetic("a"),expires_at:0});
  t.mock.method(globalThis,"fetch",async()=>{throw new Error("synthetic secret detail");});
  const {isError,text}=await here.call("a","get_today");
  assert.equal(isError,true);
  assert.match(text,/reconnect/i);
  assert.doesNotMatch(text,/secret/);
});
test("tells by its own words what kind of error the server reports",async()=>{
  const said=async result=>{
    const fetcher=async(_url,opts)=>{
      if(opts.method==="DELETE")return new Response(null,{status:204});
      const {method,id}=JSON.parse(opts.body);
      if(method==="notifications/initialized")return new Response(null,{status:202});
      const results={initialize:{protocolVersion:"2025-03-26"},"tools/list":{tools:[{name:"get_today"}]},"tools/call":result};
      return Response.json({jsonrpc:"2.0",id,result:results[method]});
    };
    const answer=await callMcp("synthetic-access","get_today",{},fetcher);
    assert.equal(answer.isError,true);
    return answer.content[0].text;
  };
  const failed=_meta=>said({isError:true,content:[{type:"text",text:"upstream words"}],_meta});
  const kinds=[
    {reason:"invalid_dates"},{reason:"invalid_input"},{reason:"request_limit"},{reason:"whoop_error",status:404},{reason:"whoop_error",status:503},
    {reason:"whoop_unreachable"},{reason:"whoop_authorization"},{reason:"contract"},{reason:"unexpected"},
  ];
  const texts=await Promise.all(kinds.map(failed));
  assert.equal(new Set(texts).size,kinds.length);
  for(const text of texts)assert.doesNotMatch(text,/upstream words/);
  assert.match(texts[0],/YYYY-MM-DD/);
  assert.match(texts[2],/request limit/i);
  // A server without categories, or one with a name from elsewhere, gets the general sentence
  const general=texts.at(-1);
  assert.deepEqual(await Promise.all([failed(undefined),failed({reason:"constructor"}),failed({reason:7})]),[general,general,general]);
});
