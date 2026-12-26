import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOrigin, validateManifest, renderWorker, build } from './build.mjs';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const origin = 'https://mcp.synthetic-fixture.example.edu';
test('requires a fixed HTTPS origin and rejects unsafe URL forms', () => {
  assert.equal(validateOrigin(origin), origin);
  for (const bad of ['http://host.domain.edu','https://u:p@host.domain.edu','https://host.domain.edu/mcp','https://host.domain.edu/?x=1','https://host.domain.edu/#x','https://whoop-mcp.example','https://localhost','https://127.0.0.1']) assert.throws(() => validateOrigin(bad));
});
test('requires the owner to provision their own project identity and storage', () => {
  assert.throws(() => validateManifest({ d1: 'DB', capabilities: ['mcp'] }));
  const m = { project_id:'appgprj_synthetic_fixture', d1:'DB', capabilities:['mcp'] };
  assert.equal(validateManifest(m), m);
  assert.throws(()=>validateManifest({...m,d1:'wrong'}));
});
test('materializes the configured origin everywhere, not a personal endpoint', async () => {
  const worker = await readFile(new URL('../worker/index.js', import.meta.url), 'utf8');
  const rendered = renderWorker(worker, origin);
  assert(!rendered.includes('https://whoop-mcp.example'));
  assert(rendered.includes(origin));
  assert.throws(() => renderWorker('no marker', origin));
  const mod = await import('data:text/javascript;base64,' + Buffer.from(rendered).toString('base64'));
  await mod.connectivityStatus(async (url) => { assert.equal(url, origin + '/health'); return new Response(null, {status:200}); });
  const fixture = {device_code:'synthetic-device-code-123456',user_code:'ABC1-DEF2',verification_uri_complete:origin+'/device?user_code=ABC1-DEF2',expires_in:600,interval:5};
  assert.equal(mod.safeDeviceResponse(fixture).user_code, 'ABC1-DEF2');
  assert.equal(mod.safeDeviceResponse({...fixture,verification_uri_complete:'https://whoop-mcp.example/device?user_code=ABC1-DEF2'}),null);
  const key={BRIDGE_ENCRYPTION_KEY:'aa'.repeat(32)}, owner='synthetic-owner';
  const encrypted = await mod.encryptState(key,owner,{refresh_token:'synthetic'});
  const other=await import('data:text/javascript;base64,'+Buffer.from(renderWorker(worker,'https://different.synthetic-fixture.example.edu')).toString('base64'));
  await assert.rejects(other.decryptState(key,owner,encrypted));
});
test('builds a self-contained worker and generated manifest with synthetic settings', async () => {
  const root = await mkdtemp(join(tmpdir(),'whoop-bridge-test-'));
  try {
    for (const d of ['.openai','worker','drizzle']) await mkdir(join(root,d));
    const manifest={project_id:'appgprj_synthetic_fixture',d1:'DB',capabilities:['mcp']};
    await writeFile(join(root,'.openai/hosting.json'),JSON.stringify(manifest));
    await writeFile(join(root,'worker/index.js'),await readFile(new URL('../worker/index.js',import.meta.url)));
    await writeFile(join(root,'drizzle/0000_oauth.sql'),await readFile(new URL('../drizzle/0000_oauth.sql',import.meta.url)));
    await build(root,origin);
    assert.deepEqual(JSON.parse(await readFile(join(root,'dist/.openai/hosting.json'),'utf8')),manifest);
    assert((await readFile(join(root,'dist/server/index.js'),'utf8')).includes(origin));
    assert((await readFile(join(root,'dist/drizzle/0000_oauth.sql'),'utf8')).includes('oauth_connection'));
  } finally { await rm(root,{recursive:true,force:true}); }
});
