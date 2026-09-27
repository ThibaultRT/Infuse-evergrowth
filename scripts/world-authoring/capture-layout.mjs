import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { availableDebugPort, closeBrowser } from './browser-lifecycle.mjs';

const repositoryRoot = process.cwd();
const minionsOnly = process.argv.includes('--minions');
const greenhavenOnly = process.argv.includes('--greenhaven');
const highwoodOnly = process.argv.includes('--highwood');
const fallenKeepOnly = process.argv.includes('--fallen-keep');
const area4BridgesOnly = process.argv.includes('--area4-bridges');
const area4ThroneOnly = process.argv.includes('--area4-throne');
const area4TerrainOnly = process.argv.includes('--area4-terrain');
const area4ForestOnly = process.argv.includes('--area4-forest');
const area4BoundariesOnly = process.argv.includes('--area4-boundaries');
const viewerPort = 4174;
const viewerUrl = `http://127.0.0.1:${viewerPort}${minionsOnly ? '/?minions' : greenhavenOnly ? '/?greenhaven' : highwoodOnly ? '/?highwood' : fallenKeepOnly ? '/?fallen-keep' : ''}`;
const capturesRoot = path.join(repositoryRoot, 'authoring', 'generated', 'captures');
const debugRoot = path.join(repositoryRoot, 'authoring', 'generated', 'debug');
const edgeCandidates = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const browserExecutable = edgeCandidates.find(existsSync);
if (!browserExecutable) throw new Error('A local Chromium browser (Edge or Chrome) is required for authoring captures.');

const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'infuse-world-authoring-'));
const downloadRoot = path.join(temporaryRoot, 'downloads');
await Promise.all([mkdir(capturesRoot, { recursive: true }), mkdir(debugRoot, { recursive: true }), mkdir(downloadRoot, { recursive: true })]);

const viteProcess = spawn(process.execPath, [
  path.join(repositoryRoot, 'node_modules', 'vite', 'bin', 'vite.js'),
  '--config', path.join(repositoryRoot, 'tools', 'world-authoring-viewer', 'vite.config.ts'),
  '--host', '127.0.0.1', '--port', String(viewerPort), '--strictPort',
], { cwd: repositoryRoot, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

let browserProcess;
let socket;
let client;

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitForHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await wait(200);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function createBrowserTarget(debugPort) {
  const response = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(viewerUrl)}`, { method: 'PUT' });
  if (!response.ok) throw new Error(`Could not create browser target: ${response.status}`);
  return response.json();
}

class CdpClient {
  nextId = 1;
  pending = new Map();
  exceptions = [];
  requests = new Map();

  constructor(webSocket) {
    this.socket = webSocket;
    webSocket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') this.exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method === 'Network.requestWillBeSent') this.requests.set(message.params.requestId, message.params.request.url);
      if (['Network.loadingFinished', 'Network.loadingFailed'].includes(message.method)) this.requests.delete(message.params.requestId);
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timed out: ${method}`)); }, 60000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function evaluate(client, expression, awaitPromise = false) {
  const result = await client.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? 'Browser evaluation failed.');
  return result.result?.value;
}

async function waitForReady(client) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (await evaluate(client, 'window.__WORLD_AUTHORING_READY__ === true')) return;
    const error = await evaluate(client, 'document.querySelector("#status.error")?.textContent');
    if (error) throw new Error(`World authoring viewer failed: ${error}`);
    await wait(250);
  }
  const status = await evaluate(client, '({ status: document.querySelector("#status")?.textContent, url: location.href, ready: document.readyState })');
  throw new Error(`World authoring viewer did not become ready: ${JSON.stringify(status)} ${client.exceptions.join('\n')} Pending: ${JSON.stringify([...client.requests.values()])}`);
}

async function capture(client, file, preset, width, height) {
  await client.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 430 });
  await wait(150);
  await evaluate(client, `window.__WORLD_AUTHORING_CAMERA__?.(${JSON.stringify(preset)}); document.querySelector('aside').style.display='none';`);
  await wait(700);
  const result = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  await writeFile(file, Buffer.from(result.data, 'base64'));
}

async function waitForDownload() {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const files = await readdir(downloadRoot);
    const finished = files.find((file) => file.endsWith('.glb'));
    if (finished) return path.join(downloadRoot, finished);
    await wait(500);
  }
  throw new Error('Timed out waiting for assembled debug GLB export.');
}

function inspectDebugGlb(buffer) {
  if (buffer.readUInt32LE(0) !== 0x46546c67 || buffer.readUInt32LE(4) !== 2) throw new Error('Debug export is not a valid glTF 2.0 GLB.');
  const jsonLength = buffer.readUInt32LE(12);
  const document = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8').trim());
  const names = new Set((document.nodes ?? []).map((node) => node.name).filter(Boolean));
  const required = [
    'area_A01', 'area_A02', 'area_A03', 'area_A04',
    'transition_A01-A02', 'transition_A01-A03', 'transition_A02-A03',
    'transition_A01-A04', 'transition_A03-A04', 'A04_Ancient_Throne', 'A01_A04_Bridge', 'A03_A04_Bridge',
    'A04_AshAndCharcoalGround', 'A01_A04_NorthBank_Depth', 'A03_A04_SouthBank_Depth', 'A04_Lava_West',
    'A03_Corner_NW', 'A03_Corner_NE', 'A03_Corner_SE', 'A03_Corner_SW',
    'A03_WestGate', 'A03_NorthGate', 'A03_SouthGate',
  ];
  const missing = required.filter((name) => !names.has(name));
  if (missing.length > 0) throw new Error(`Debug GLB is missing stable nodes: ${missing.join(', ')}`);
  if (![...names].some((name) => name.startsWith('COLLIDER_'))) throw new Error('Debug GLB contains no named collision helpers.');
  return { nodes: names.size, colliders: [...names].filter((name) => name.startsWith('COLLIDER_')).length };
}

try {
  await waitForHttp(viewerUrl, 30000);
  const debugPort = await availableDebugPort();
  browserProcess = spawn(browserExecutable, [
    '--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(temporaryRoot, 'browser-profile')}`,
    '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', '--disable-background-networking', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 30000);
  const target = await createBrowserTarget(debugPort);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  client = new CdpClient(socket);
  await Promise.all([client.send('Page.enable'), client.send('Runtime.enable')]);
  await waitForReady(client);

  if (fallenKeepOnly) {
    const assert = (await import('node:assert/strict')).default;
    await evaluate(client, 'window.__WORLD_AUTHORING_GATES__(true)');
    await capture(client, path.join(capturesRoot, 'area3-dressing-overview.png'), 'fallen-keep', 1280, 1100);
    const overview = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    assert.equal(overview.fallbacks, 0, 'All Fallen Keep assets must load.');
    for (const preset of ['portrait', 'smithy', 'barracks', 'east-pocket']) await capture(client, path.join(capturesRoot, `iphone-12-fallen-keep-${preset}.png`), `fallen-keep:${preset}`, 390, 844);
    const portrait = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__(0.7)');
    await capture(client, path.join(capturesRoot, 'iphone-12-fallen-keep-reduced.png'), 'fallen-keep:smithy', 390, 844);
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', { urls: ['*fallen-keep-ballista.glb*', '*fallen-keep-barrel-stack.glb*', '*fallen-keep-crate*.glb*', '*fallen-keep-lumber.glb*', '*fallen-keep-wheelbarrow.glb*', '*fallen-keep-barrel.glb*'] });
    await client.send('Page.reload', { ignoreCache: true });
    await wait(1000);
    await waitForReady(client);
    const fallback = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    assert.ok(fallback.fallbacks >= 2, 'Missing new props must retain visible fallbacks.');
    assert.deepEqual(client.exceptions, [], 'Fallen Keep captures must not throw.');
    await writeFile(path.join(capturesRoot, 'fallen-keep-dressing-stats.json'), JSON.stringify({ overview, portrait, fallback }, null, 2) + '\n');
    console.log('Fallen Keep overview, four portraits, Reduced and missing-prop fallback passed.');
  } else if (highwoodOnly) {
    const assert = (await import('node:assert/strict')).default;
    await evaluate(client, 'window.__WORLD_AUTHORING_GATES__(true)');
    await capture(client, path.join(capturesRoot, 'area2-dressing-overview.png'), 'highwood', 1600, 1000);
    const overview = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    assert.equal(overview.fallbacks, 0, 'All Highwood assets must load.');
    assert.equal(overview.batches, 4, 'The four small foliage assets should share four instance batches.');
    for (const preset of ['portrait', 'shore', 'east-shore']) await capture(client, path.join(capturesRoot, `iphone-12-highwood-${preset}.png`), `highwood:${preset}`, 390, 844);
    const portrait = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__(0.7)');
    await capture(client, path.join(capturesRoot, 'iphone-12-highwood-shore-reduced.png'), 'highwood:shore', 390, 844);
    await writeFile(path.join(capturesRoot, 'highwood-dressing-stats.json'), JSON.stringify({ overview, portrait }, null, 2) + '\n');
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', { urls: ['*highwood-landscape.glb*', '*greenhaven-grass-patch.glb*', '*greenhaven-shrub-*.glb*', '*greenhaven-mushrooms.glb*', '*area4-charred-log.glb*', '*area4-charred-stump.glb*'] });
    // Failure injection targets A02; neighbouring bridge assets were verified above.
    await client.send('Page.navigate', { url: `${viewerUrl}&area-only` });
    await wait(1000);
    await waitForReady(client);
    const fallback = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    assert.ok(fallback.fallbacks >= overview.instances, 'Missing dressing must retain its fallback roots.');
    await writeFile(path.join(capturesRoot, 'highwood-dressing-stats.json'), JSON.stringify({ overview, portrait, fallback }, null, 2) + '\n');
    console.log(`Highwood: ${overview.instances} foliage placements in ${overview.batches} batches; overview, portrait banks, Reduced and missing-asset fallback passed.`);
  } else if (greenhavenOnly) {
    const assert = (await import('node:assert/strict')).default;
    await capture(client, path.join(capturesRoot, 'area1-dressing-overview.png'), 'greenhaven', 1280, 1100);
    const overview = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    assert.equal(overview.fallbacks, 0, 'All production assets must load for the accepted capture.');
    assert.equal(overview.batches, 4, 'Grass, two shrubs and mushrooms should use four shared batches.');
    assert.ok(overview.instances >= 380);
    await capture(client, path.join(capturesRoot, 'iphone-12-greenhaven-grove.png'), 'greenhaven:grove', 390, 844);
    const portrait = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    await capture(client, path.join(capturesRoot, 'iphone-12-greenhaven-village.png'), 'greenhaven:village', 390, 844);
    await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__(0.7)');
    await capture(client, path.join(capturesRoot, 'iphone-12-greenhaven-reduced.png'), 'greenhaven:grove', 390, 844);
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', { urls: ['*greenhaven-grass-patch.glb*', '*greenhaven-shrub-*.glb*', '*greenhaven-mushrooms.glb*', '*greenhaven-fallen-log.glb*', '*greenhaven-stump.glb*'] });
    await client.send('Page.reload', { ignoreCache: true });
    await wait(1000);
    await waitForReady(client);
    const fallback = await evaluate(client, 'window.__WORLD_AUTHORING_DIAGNOSTICS__()');
    assert.ok(fallback.fallbacks >= overview.instances, 'Missing foliage should keep the chunk playable with fallback roots.');
    await writeFile(path.join(capturesRoot, 'greenhaven-dressing-stats.json'), JSON.stringify({ overview, portrait, fallback }, null, 2) + '\n');
    console.log(`Greenhaven: ${overview.instances} foliage placements in ${overview.batches} batches; overview/Full/Reduced captures and missing-asset fallback passed.`);
  } else if (minionsOnly) {
    const assert = (await import('node:assert/strict')).default;
    const state = (mode) => evaluate(client, `window.__MINIONS_PREVIEW__(${JSON.stringify(mode)})`);
    assert.deepEqual(await state('locked'), { pit: false, minions: 0, buttonHidden: true });
    const resources = await evaluate(client, 'performance.getEntriesByType("resource").map(entry => entry.name)');
    assert.ok(!resources.some((url) => /\/(imp|summoning-pit)[-.]/.test(url)), 'Locked preview must not request minion assets');
    assert.deepEqual(await state('alive'), { pit: true, minions: 3, buttonHidden: false });
    await wait(1800);
    await capture(client, path.join(capturesRoot, 'minions-placement.png'), 'minions', 1100, 900);
    await capture(client, path.join(capturesRoot, 'iphone-12-minions-full.png'), 'minions', 390, 844);
    await state('reduced');
    await capture(client, path.join(capturesRoot, 'iphone-12-minions-reduced.png'), 'minions', 390, 844);
    assert.deepEqual(await state('remote'), { pit: false, minions: 0, buttonHidden: true });
    assert.deepEqual(await state('dead'), { pit: true, minions: 0, buttonHidden: false });
    assert.deepEqual(await state('alive'), { pit: true, minions: 3, buttonHidden: false });
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', { urls: ['*imp.glb*', '*imp-variant*', '*summoning-pit.glb*'] });
    await client.send('Page.reload', { ignoreCache: true });
    await wait(1000);
    await waitForReady(client);
    assert.deepEqual(await state('alive'), { pit: true, minions: 3, buttonHidden: false });
    await capture(client, path.join(capturesRoot, 'iphone-12-minions-fallback.png'), 'minions', 390, 844);
    console.log('Minion static residency, death/re-entry, locked lazy loading and portrait captures passed.');
  } else if (area4BoundariesOnly) {
    await evaluate(client, 'window.__WORLD_AUTHORING_GATES__(true)');
    await capture(client, path.join(capturesRoot, 'area4-boundaries.png'), 'area4:boundaries', 1600, 1000);
    await capture(client, path.join(capturesRoot, 'area4-east-gate.png'), 'area4:east-gate', 1200, 900);
    await capture(client, path.join(capturesRoot, 'iphone-12-area4-east-gate.png'), 'area4:east-gate', 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-area4-south-lake.png'), 'area4:south-lake', 390, 844);
    console.log('Captured A04 boundaries, eastern gate and full-width southern lava shore, including 390 × 844 portrait views.');
  } else if (area4ForestOnly) {
    await evaluate(client, 'window.__WORLD_AUTHORING_GATES__(true)');
    await capture(client, path.join(capturesRoot, 'area4-forest.png'), 'area4', 1600, 1000);
    await capture(client, path.join(capturesRoot, 'iphone-12-area4-forest.png'), 'area4:forest', 390, 844);
    for (const side of ['west', 'east']) await capture(client, path.join(capturesRoot, `iphone-12-area4-grove-${side}.png`), `area4:grove-${side}`, 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-area4-throne.png'), 'area4:throne', 390, 844);
    console.log('Captured burned forest overview, both dense groves, portrait dressing and throne approach; no live gameplay.');
  } else if (area4TerrainOnly) {
    await evaluate(client, 'window.__WORLD_AUTHORING_GATES__(true)');
    await capture(client, path.join(capturesRoot, 'area4-terrain.png'), 'area4', 1600, 1000);
    await capture(client, path.join(capturesRoot, 'area4-rift-banks.png'), 'area4:rift', 1600, 1000);
    await capture(client, path.join(capturesRoot, 'iphone-12-area4-rift-depth.png'), 'area4:rift-depth', 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-area4-lava.png'), 'area4:lava', 390, 844);
    for (const [id, name] of [['A01-A04', 's2'], ['A03-A04', 'w2']]) {
      await capture(client, path.join(capturesRoot, `iphone-12-area4-${name}-terrain.png`), `bridge:${id}`, 390, 844);
    }
    console.log('Captured Area 4 terrain, continuous rift banks, dark depth, lava and both portrait bridge landings.');
  } else if (area4ThroneOnly) {
    await capture(client, path.join(capturesRoot, 'area4-throne.png'), 'area4:throne', 1100, 900);
    await capture(client, path.join(capturesRoot, 'iphone-12-area4-throne.png'), 'area4:throne', 390, 844);
    console.log('Captured the supplied throne in-world and at the iPhone 12 portrait viewport.');
  } else if (area4BridgesOnly) {
    for (const [id, name] of [['A01-A04', 's2'], ['A03-A04', 'w2']]) {
      await evaluate(client, 'window.__WORLD_AUTHORING_GATES__(false)');
      await capture(client, path.join(capturesRoot, `area4-${name}-gate-closed.png`), `gate:${id}`, 1100, 900);
      await evaluate(client, 'window.__WORLD_AUTHORING_GATES__(true)');
      await capture(client, path.join(capturesRoot, `area4-${name}-gate-open.png`), `gate:${id}`, 1100, 900);
      await capture(client, path.join(capturesRoot, `iphone-12-area4-${name}-bridge.png`), `bridge:${id}`, 390, 844);
    }
    console.log('Captured S2/W2 closed/open gates and two portrait bridge views.');
  } else {
    await capture(client, path.join(capturesRoot, 'general-layout.png'), 'world', 1440, 900);
    await capture(client, path.join(capturesRoot, 'world-layout-area4-hires.png'), 'world', 3840, 3200);
    await capture(client, path.join(capturesRoot, 'area1-target-layout.png'), 'greenhaven', 1280, 1100);
    await capture(client, path.join(capturesRoot, 'area2-target-layout.png'), 'highwood', 1600, 1000);
    await capture(client, path.join(capturesRoot, 'area3-target-layout.png'), 'fallen-keep', 1280, 1100);
    await capture(client, path.join(capturesRoot, 'area4-blockout.png'), 'area4', 1600, 1000);
    await capture(client, path.join(capturesRoot, 'iphone-12-area-a04.png'), 'area4:portrait', 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-forged-rift-bridge.png'), 'bridge:A01-A04', 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-timber-rift-bridge.png'), 'bridge:A03-A04', 390, 844);
    await evaluate(client, "document.querySelector('#spawns').checked=true; document.querySelector('#spawns').dispatchEvent(new Event('change'));");
    await capture(client, path.join(capturesRoot, 'area3-encounter-spots.png'), 'fallen-keep', 1280, 1100);
    await evaluate(client, "document.querySelector('#spawns').checked=false; document.querySelector('#spawns').dispatchEvent(new Event('change'));");
    await capture(client, path.join(capturesRoot, 'iphone-12-fallen-keep-court.png'), 'fallen-keep:portrait', 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-highwood-trail.png'), 'highwood:portrait', 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-area-a01.png'), 'area:A01', 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-area-a02.png'), 'area:A02', 390, 844);
    await capture(client, path.join(capturesRoot, 'iphone-12-area-a03.png'), 'area:A03', 390, 844);
    await capture(client, path.join(capturesRoot, 'woodland-bridge.png'), 'bridge:A01-A02', 1000, 900);
    await capture(client, path.join(capturesRoot, 'iphone-12-woodland-bridge.png'), 'bridge:A01-A02', 390, 844);

    await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadRoot, eventsEnabled: true });
    await evaluate(client, "document.querySelector('aside').style.display='block'; document.querySelector('#export').click();");
    const downloaded = await waitForDownload();
    const debugPath = path.join(debugRoot, 'assembled-world-debug.glb');
    await rename(downloaded, debugPath);
    const inspection = inspectDebugGlb(await readFile(debugPath));
    console.log(`Captured eighteen world images and verified debug GLB (${inspection.nodes} named nodes, ${inspection.colliders} collider helpers).`);
  }
} finally {
  await closeBrowser(client, socket, browserProcess, viteProcess);
  await wait(300);
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 12, retryDelay: 500 });
}
