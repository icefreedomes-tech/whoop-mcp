import { mkdir, readFile, writeFile, cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export function validateOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || /\.(example|test|invalid|localhost)$/i.test(url.hostname) || ['localhost', 'example.com', 'example.org', 'example.net'].includes(url.hostname) || !url.hostname.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) {
    throw new Error('Use your dedicated, trusted HTTPS MCP server origin, with no path, credentials, query, or fragment.');
  }
  return url.origin;
}
export function renderWorker(source, origin) {
  const marker = 'https://whoop-mcp.example';
  if (!source.includes(marker)) throw new Error('Source origin marker is missing.');
  return source.replaceAll(marker, validateOrigin(origin));
}
export function validateManifest(manifest) {
  if (typeof manifest.project_id !== 'string' || !/^appgprj_[a-zA-Z0-9_-]+$/.test(manifest.project_id) || manifest.d1 !== 'DB' || !manifest.capabilities?.includes('mcp')) throw new Error('Register your own private Sites project and configure its ID, D1 and MCP capability before building.');
  return manifest;
}
export async function build(root, origin) {
  const manifest = validateManifest(JSON.parse(await readFile(resolve(root, '.openai/hosting.json'), 'utf8')));
  const source = await readFile(resolve(root, 'worker/index.js'), 'utf8');
  const worker = renderWorker(source, origin);
  const dist = resolve(root, 'dist');
  await mkdir(resolve(dist, 'server'), { recursive: true });
  await mkdir(resolve(dist, '.openai'), { recursive: true });
  await writeFile(resolve(dist, 'server/index.js'), worker);
  await writeFile(resolve(dist, '.openai/hosting.json'), JSON.stringify(manifest, null, 2));
  await cp(resolve(root, 'drizzle'), resolve(dist, 'drizzle'), { recursive: true });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  let origin = process.env.WHOOP_MCP_ORIGIN;
  if (!origin) {
    try { origin = JSON.parse(await readFile(resolve(root, 'bridge.config.local.json'), 'utf8')).upstream_origin; }
    catch { throw new Error('Set WHOOP_MCP_ORIGIN or create ignored bridge.config.local.json.'); }
  }
  await build(root, origin);
  console.log('Built private bridge artifact. Confirm owner-only access before deploying.');
}
