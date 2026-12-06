import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DIST_DIR = resolve(__dirname, '..', 'dist')
const CHROME_BIN =
  process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

const BASE_COORD = { lat: 55.0302, lng: 82.9204 }
function offsetMeters(base, dNorthM, dEastM) {
  const dLat = dNorthM / 111_111
  const dLng = dEastM / (111_320 * Math.cos((base.lat * Math.PI) / 180))
  return { lat: base.lat + dLat, lng: base.lng + dLng }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

/* =========================================================
   Static Server for web/dist/
   ========================================================= */
function startStaticServer() {
  return new Promise((resolvePromise, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname
      let filePath = join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath)
      if (!filePath.startsWith(DIST_DIR) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(DIST_DIR, 'index.html')
      }
      const ext = extname(filePath)
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' })
      res.end(readFileSync(filePath))
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${port}` })
    })
  })
}

/* =========================================================
   Minimal Native-WebSocket Chrome DevTools Protocol Client
   ========================================================= */
class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl)
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true })
      this.ws.addEventListener('error', rej, { once: true })
    })
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data)
      if (msg.id) {
        const entry = this.pending.get(msg.id)
        if (entry) {
          this.pending.delete(msg.id)
          if (msg.error) entry.rej(new Error(`CDP ${msg.error.message}`))
          else entry.res(msg.result)
        }
      } else if (msg.method) {
        const cbs = this.listeners.get(msg.method)
        if (cbs) {
          for (const cb of cbs) cb(msg.params)
        }
      }
    })
  }

  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(cb)
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text
      throw new Error(`Page eval error: ${detail}`)
    }
    return res.result?.value
  }

  async waitFor(predicateExpr, { timeoutMs = 6000, pollMs = 50, label = predicateExpr } = {}) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const val = await this.eval(predicateExpr)
      if (val) return val
      await sleep(pollMs)
    }
    throw new Error(`Timeout (${timeoutMs}ms) waiting for: ${label}`)
  }

  close() {
    try {
      this.ws?.close()
    } catch {
      // ignore
    }
  }
}

async function launchChrome() {
  if (!existsSync(CHROME_BIN)) {
    throw new Error(`Chrome binary not found at ${CHROME_BIN}`)
  }
  const userDataDir = mkdtempSync(join(tmpdir(), 'nsk-dispatch-e2e-'))
  const proc = spawn(
    CHROME_BIN,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1440,920',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )

  const wsUrl = await new Promise((resolvePromise, reject) => {
    let stderrBuf = ''
    const timer = setTimeout(() => reject(new Error(`Chrome startup timeout. stderr: ${stderrBuf}`)), 15000)
    proc.stderr.on('data', chunk => {
      stderrBuf += chunk.toString()
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) {
        clearTimeout(timer)
        resolvePromise(m[1])
      }
    })
    proc.on('exit', code => {
      clearTimeout(timer)
      reject(new Error(`Chrome exited early (${code}). stderr: ${stderrBuf}`))
    })
  })

  // Discover page target via /json/list on the same port
  const port = new URL(wsUrl).port
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const pageTarget = targets.find(t => t.type === 'page')
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('Could not find Chrome page target')
  }

  const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl)
  await cdp.connect()

  return {
    cdp,
    cleanup() {
      cdp.close()
      try {
        proc.kill('SIGKILL')
      } catch {
        // ignore
      }
      try {
        rmSync(userDataDir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    },
  }
}

/* =========================================================
   Main E2E Runner
   ========================================================= */
async function run() {
  if (!existsSync(join(DIST_DIR, 'index.html'))) {
    throw new Error('dist/index.html not found — run `npm run build` first')
  }

  const { server, baseUrl } = await startStaticServer()
  const { cdp, cleanup } = await launchChrome()

  const pageErrors = []
  const consoleErrors = []
  const dialogCalls = []
  let apiMockHandler = null

  const cleanFallbackStyle = JSON.stringify({
    version: 8,
    name: 'E2E Local Style',
    sources: {},
    layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#f4f5f4' } }],
  })

  try {
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 920,
      deviceScaleFactor: 1,
      mobile: false,
    })

    cdp.on('Runtime.exceptionThrown', params => {
      const desc =
        params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Unknown exception'
      pageErrors.push(desc)
    })

    cdp.on('Runtime.consoleAPICalled', params => {
      if (params.type === 'error') {
        const text = (params.args || []).map(a => a.value ?? a.description ?? '').join(' ')
        consoleErrors.push(text)
      }
    })

    cdp.on('Page.javascriptDialogOpening', params => {
      dialogCalls.push(params)
      cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
    })

    // Intercept /api/* and external OpenFreeMap style cleanly via CDP Fetch
    await cdp.send('Fetch.enable', {
      patterns: [
        { urlPattern: `${baseUrl}/api/*`, requestStage: 'Request' },
        { urlPattern: 'https://tiles.openfreemap.org/*', requestStage: 'Request' },
      ],
    })

    cdp.on('Fetch.requestPaused', async ev => {
      const { requestId, request } = ev
      try {
        if (request.url.startsWith('https://tiles.openfreemap.org/')) {
          await cdp.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [
              { name: 'Content-Type', value: 'application/json' },
              { name: 'Access-Control-Allow-Origin', value: '*' },
            ],
            body: Buffer.from(cleanFallbackStyle).toString('base64'),
          })
          return
        }

        const u = new URL(request.url)
        const path = u.pathname.replace(/^\/api/, '')
        const query = Object.fromEntries(u.searchParams.entries())
        const postBody = request.postData ? JSON.parse(request.postData) : null

        const mockRes = apiMockHandler
          ? await apiMockHandler({ method: request.method, path, query, body: postBody })
          : { status: 200, body: [] }

        const status = mockRes.status ?? 200
        const headers = [
          { name: 'Content-Type', value: 'application/json; charset=utf-8' },
          ...(mockRes.headers || []),
        ]
        const rawBody = typeof mockRes.body === 'string' ? mockRes.body : JSON.stringify(mockRes.body)
        await cdp.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: status,
          responseHeaders: headers,
          body: Buffer.from(rawBody).toString('base64'),
        })
      } catch (err) {
        try {
          await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' })
        } catch {
          // ignore
        }
      }
    })

    let passed = 0
    const results = []
    async function runScenario(name, fn) {
      const errCountBefore = pageErrors.length + consoleErrors.length
      await fn()
      const newPageErrs = pageErrors.slice(errCountBefore)
      assert.equal(pageErrors.length, 0, `Uncaught page errors in "${name}": ${pageErrors.join(' | ')}`)
      assert.equal(consoleErrors.length, 0, `Console errors in "${name}": ${consoleErrors.join(' | ')}`)
      assert.equal(dialogCalls.length, 0, `Forbidden alert()/confirm() dialog triggered in "${name}"`)
      passed++
      results.push(name)
      console.log(`  ✔ ${name}`)
    }

    async function navigateAndBoot(urlSuffix = '') {
      await cdp.send('Page.navigate', { url: `${baseUrl}/${urlSuffix}` })
      await cdp.waitFor('Boolean(window.__DISPATCH_DEBUG__ && window.__DISPATCH_DEBUG__.getStats().styleReady && window.__DISPATCH_DEBUG__.getStats().routesLoaded === 8)', {
        timeoutMs: 8000,
        label: 'app boot + styleReady + routesLoaded',
      })
    }

    async function triggerRefresh() {
      await cdp.eval(`document.getElementById('fleet-refresh').click()`)
      await cdp.waitFor(`!document.getElementById('fleet-refresh').disabled`, {
        timeoutMs: 4000,
        label: 'refresh complete',
      })
      await sleep(60)
    }

    console.log('\n▶ Running Real Headless Chrome E2E Edge-Case Suite...')

    /* =======================================================
       SUITE 1: Physics, Anti-350° Spin, Anti-Jitter, Anti-Snapback, Anti-Teleport
       ======================================================= */
    await runScenario('1.1 Smooth North-crossing turn (355° -> 5° rotates +10°, never -350°)', async () => {
      const tBase = Date.now() - 9000
      // Step 0 -> Step 1: NNW (~355°), Step 1 -> Step 2: NNE (~5°)
      const p0 = BASE_COORD
      const p1 = offsetMeters(p0, 30, -2.6) // ~355°
      const p2 = offsetMeters(p1, 30, 2.6)  // ~5°

      let nearbyPayload = [
        { vehicle_id: 1, latitude: p0.lat, longitude: p0.lng, distance_km: 0.1, revision: 1, generated_at: new Date(tBase).toISOString() },
      ]
      apiMockHandler = ({ path }) => {
        if (path === '/vehicles/nearby') return { status: 200, body: nearbyPayload }
        return { status: 200, body: {} }
      }

      await navigateAndBoot()
      // Pause live auto-poll so ticks are 100% deterministic
      await cdp.eval(`document.getElementById('live-toggle').click()`)

      nearbyPayload = [
        { vehicle_id: 1, latitude: p1.lat, longitude: p1.lng, distance_km: 0.12, revision: 2, generated_at: new Date(tBase + 3000).toISOString() },
      ]
      await triggerRefresh()
      const s1 = await cdp.eval(`window.__DISPATCH_DEBUG__.getMarkersState().find(m => m.id === 1)`)
      assert.ok(s1 && s1.headingDeg > 350 && s1.headingDeg < 360, `Expected ~355°, got ${s1?.headingDeg}`)

      nearbyPayload = [
        { vehicle_id: 1, latitude: p2.lat, longitude: p2.lng, distance_km: 0.15, revision: 3, generated_at: new Date(tBase + 6000).toISOString() },
      ]
      await triggerRefresh()
      const s2 = await cdp.eval(`window.__DISPATCH_DEBUG__.getMarkersState().find(m => m.id === 1)`)
      const delta = s2.continuousHeading - s1.continuousHeading
      assert.ok(delta > 0 && delta < 30, `Expected small positive continuous delta (~+10°), got ${delta} (${s1.continuousHeading} -> ${s2.continuousHeading})`)
    })

    await runScenario('1.2 GPS jitter (±4m at red light) holds heading and shows "На остановке"', async () => {
      const tBase = Date.now() - 12000
      const p0 = BASE_COORD
      const p1 = offsetMeters(p0, 32, 0) // Moving North
      const pJitter = offsetMeters(p1, -4, 3) // 5m SW jitter

      let nearbyPayload = [
        { vehicle_id: 2, latitude: p0.lat, longitude: p0.lng, distance_km: 0.1, revision: 10, generated_at: new Date(tBase).toISOString() },
      ]
      apiMockHandler = ({ path }) => {
        if (path === '/vehicles/nearby') return { status: 200, body: nearbyPayload }
        if (path === '/vehicles/2/overview') {
          return {
            status: 200,
            body: {
              vehicle: { id: 2, registration_no: 'B202BB54', transport_kind: 'bus', capacity: 85, admitted_until: '2027-06-30', active: true },
              position: nearbyPayload[0],
            },
          }
        }
        return { status: 200, body: {} }
      }

      await navigateAndBoot()
      await cdp.eval(`document.getElementById('live-toggle').click()`)

      nearbyPayload = [
        { vehicle_id: 2, latitude: p1.lat, longitude: p1.lng, distance_km: 0.13, revision: 11, generated_at: new Date(tBase + 3000).toISOString() },
      ]
      await triggerRefresh()
      const before = await cdp.eval(`window.__DISPATCH_DEBUG__.getMarkersState().find(m => m.id === 2)`)

      nearbyPayload = [
        { vehicle_id: 2, latitude: pJitter.lat, longitude: pJitter.lng, distance_km: 0.13, revision: 12, generated_at: new Date(tBase + 6000).toISOString() },
      ]
      await triggerRefresh()
      const after = await cdp.eval(`window.__DISPATCH_DEBUG__.getMarkersState().find(m => m.id === 2)`)

      assert.equal(after.headingDeg, before.headingDeg, 'Heading must not spin on ±4m GPS jitter')
      assert.equal(after.moving, false)
      assert.equal(after.speedKmh, 0)

      // Open card and verify UI shows «На остановке»
      await cdp.eval(`document.querySelector('#rows .row[data-id="2"]').click()`)
      await cdp.waitFor(`document.querySelector('[data-live-speed]')?.textContent?.includes('На остановке')`, {
        label: 'detail card shows На остановке',
      })
    })

    await runScenario('1.3 Backward GPS snap-back (50m) blocks 180° flip and backward flight', async () => {
      const tBase = Date.now() - 12000
      const p0 = BASE_COORD
      const p1 = offsetMeters(p0, 35, 0)  // North (0°)
      const pBack = offsetMeters(p1, -50, 0) // 50m South snap-back

      let nearbyPayload = [
        { vehicle_id: 4, latitude: p0.lat, longitude: p0.lng, distance_km: 0.1, revision: 1, generated_at: new Date(tBase).toISOString() },
      ]
      apiMockHandler = ({ path }) => (path === '/vehicles/nearby' ? { status: 200, body: nearbyPayload } : { status: 200, body: {} })

      await navigateAndBoot()
      await cdp.eval(`document.getElementById('live-toggle').click()`)

      nearbyPayload = [
        { vehicle_id: 4, latitude: p1.lat, longitude: p1.lng, distance_km: 0.14, revision: 2, generated_at: new Date(tBase + 3000).toISOString() },
      ]
      await triggerRefresh()
      const movingState = await cdp.eval(`window.__DISPATCH_DEBUG__.getMarkersState().find(m => m.id === 4)`)

      nearbyPayload = [
        { vehicle_id: 4, latitude: pBack.lat, longitude: pBack.lng, distance_km: 0.1, revision: 3, generated_at: new Date(tBase + 6000).toISOString() },
      ]
      await triggerRefresh()
      const snapbackState = await cdp.eval(`window.__DISPATCH_DEBUG__.getMarkersState().find(m => m.id === 4)`)

      assert.equal(snapbackState.isSnapback, true)
      assert.equal(snapbackState.motionHint, 'hold')
      assert.equal(snapbackState.headingDeg, movingState.headingDeg, 'Heading must NOT reverse 180° on snap-back')
    })

    await runScenario('1.4 Teleport jump (3.5 km) snaps instantly without flying or absurd speed', async () => {
      const tBase = Date.now() - 8000
      const p0 = BASE_COORD
      const pTeleport = offsetMeters(p0, 3500, 0) // 3.5 km jump in 3s!

      let nearbyPayload = [
        { vehicle_id: 5, latitude: p0.lat, longitude: p0.lng, distance_km: 0.1, revision: 1, generated_at: new Date(tBase).toISOString() },
      ]
      apiMockHandler = ({ path }) => (path === '/vehicles/nearby' ? { status: 200, body: nearbyPayload } : { status: 200, body: {} })

      await navigateAndBoot()
      await cdp.eval(`document.getElementById('live-toggle').click()`)

      nearbyPayload = [
        { vehicle_id: 5, latitude: pTeleport.lat, longitude: pTeleport.lng, distance_km: 3.5, revision: 2, generated_at: new Date(tBase + 3000).toISOString() },
      ]
      await triggerRefresh()
      const st = await cdp.eval(`window.__DISPATCH_DEBUG__.getMarkersState().find(m => m.id === 5)`)

      assert.equal(st.animating, false, 'Teleported marker must NOT be flying (animating === false)')
      assert.equal(st.motionHint, 'snap')
      assert.ok(Math.abs(st.lat - pTeleport.lat) < 1e-5, 'Marker must be immediately at target coordinate')
      assert.ok(st.speedKmh === null || st.speedKmh <= 105, `Speed must never be absurd, got ${st.speedKmh}`)
    })

    /* =======================================================
       SUITE 2: Telemetry Lag Visualization + Offline Vehicle #3 + 404 #999
       ======================================================= */
    await runScenario('2.1 Lag states (fresh/delayed/stale) on pins, rows & cards + offline #3 + 404 #999', async () => {
      const now = Date.now()
      const nearbyPayload = [
        { vehicle_id: 1, latitude: BASE_COORD.lat, longitude: BASE_COORD.lng, distance_km: 0.1, revision: 1, generated_at: new Date(now - 5_000).toISOString() },
        { vehicle_id: 2, latitude: BASE_COORD.lat + 0.001, longitude: BASE_COORD.lng, distance_km: 0.2, revision: 1, generated_at: new Date(now - 55_000).toISOString() },
        { vehicle_id: 4, latitude: BASE_COORD.lat + 0.002, longitude: BASE_COORD.lng, distance_km: 0.3, revision: 1, generated_at: new Date(now - 210_000).toISOString() },
      ]
      apiMockHandler = ({ path }) => {
        if (path === '/vehicles/nearby') return { status: 200, body: nearbyPayload }
        if (path === '/vehicles/2/overview') {
          return {
            status: 200,
            body: {
              vehicle: { id: 2, registration_no: 'B202BB54', transport_kind: 'bus', capacity: 85, admitted_until: '2026-12-20', active: true },
              position: nearbyPayload[1],
            },
          }
        }
        if (path === '/vehicles/4/overview') {
          return {
            status: 200,
            body: {
              vehicle: { id: 4, registration_no: 'E408KH54', transport_kind: 'bus', capacity: 92, admitted_until: '2027-03-15', active: true },
              position: nearbyPayload[2],
            },
          }
        }
        if (path === '/vehicles/3/overview') {
          return {
            status: 200,
            body: {
              vehicle: { id: 3, registration_no: 'C303CC54', transport_kind: 'bus', capacity: 70, admitted_until: '2026-10-05', active: true },
              position: null,
            },
          }
        }
        if (path === '/vehicles/999/overview') {
          return { status: 404, body: { error: 'vehicle not found' } }
        }
        return { status: 200, body: {} }
      }

      await navigateAndBoot()
      await cdp.eval(`document.getElementById('live-toggle').click()`)

      const lagAttrs = await cdp.eval(`({
        v1: document.querySelector('.ym-pin[data-id="1"]')?.dataset.lag,
        v2: document.querySelector('.ym-pin[data-id="2"]')?.dataset.lag,
        v4: document.querySelector('.ym-pin[data-id="4"]')?.dataset.lag,
        row4Warn: document.querySelector('#rows .row[data-id="4"]')?.classList.contains('is-stale-warn'),
      })`)
      assert.equal(lagAttrs.v1, 'fresh')
      assert.equal(lagAttrs.v2, 'delayed')
      assert.equal(lagAttrs.v4, 'stale')
      assert.equal(lagAttrs.row4Warn, true)

      // Open delayed vehicle #2 -> verify lag badge & expiring admission warning
      await cdp.eval(`document.querySelector('#rows .row[data-id="2"]').click()`)
      await cdp.waitFor(`document.querySelector('[data-live-lag]')?.textContent?.includes('Задержка сигнала')`, {
        label: 'delayed lag badge in detail card',
      })
      const warnText = await cdp.eval(`document.getElementById('vehicle-detail').textContent`)
      assert.ok(warnText.includes('Допуск скоро истекает'), 'Expected admission expiring warning on #2')

      // Back to list, open stale vehicle #4
      await cdp.eval(`document.getElementById('detail-back').click()`)
      await cdp.eval(`document.querySelector('#rows .row[data-id="4"]').click()`)
      await cdp.waitFor(`document.querySelector('[data-live-lag]')?.textContent?.includes('Устаревший сигнал')`, {
        label: 'stale lag badge in detail card',
      })

      // Direct lookup offline vehicle #3 (position: null)
      await cdp.eval(`document.getElementById('detail-back').click()`)
      await cdp.eval(`(() => { const el = document.getElementById('fleet-search'); el.value = '3'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`)
      await cdp.waitFor(`Boolean(document.getElementById('fleet-lookup-btn'))`, { label: 'lookup button for #3' })
      await cdp.eval(`document.getElementById('fleet-lookup-btn').click()`)
      await cdp.waitFor(`Boolean(document.querySelector('[data-position="null"]'))`, { label: 'position null block for #3' })

      // Direct lookup non-existent #999 (HTTP 404)
      await cdp.eval(`document.getElementById('detail-back').click()`)
      await cdp.eval(`(() => { const el = document.getElementById('fleet-search'); el.value = '999'; el.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('fleet-search-form').requestSubmit(); })()`)
      await cdp.waitFor(`document.getElementById('card-error')?.textContent?.includes('не найдена')`, { label: '404 card error for #999' })

      const notFoundState = await cdp.eval(`({
        search: location.search,
        logText: document.getElementById('shift-log-list').textContent,
      })`)
      assert.ok(!notFoundState.search.includes('vehicle=999'), '404 vehicle ID must NOT be persisted in URL')
      assert.ok(notFoundState.logText.includes('Машина №999 не найдена'), 'Shift log must record 404 warning')
      assert.ok(!notFoundState.logText.includes('Открыта машина №999'), 'Shift log must NOT record "Открыта машина №999" on 404')
    })

    /* =======================================================
       SUITE 3: Network Chaos (503 -> 200, 409/403/422) & Race Conditions
       ======================================================= */
    await runScenario('3.1 Network chaos (503 outage -> 200 recovery) & duty/inspection errors (409/403/422)', async () => {
      let nearbyStatus = 503
      let releaseStatus = 409
      let inspStatus = 422

      apiMockHandler = ({ method, path }) => {
        if (path === '/vehicles/nearby') {
          if (nearbyStatus === 503) return { status: 503, body: { error: 'redis unavailable' } }
          return {
            status: 200,
            body: [{ vehicle_id: 1, latitude: BASE_COORD.lat, longitude: BASE_COORD.lng, distance_km: 0.1, revision: 1, generated_at: new Date().toISOString() }],
          }
        }
        if (path === '/reports/schedule') return { status: 200, body: [], headers: [{ name: 'X-Cache', value: 'MISS' }] }
        if (method === 'POST' && path.includes('/release')) return { status: releaseStatus, body: { error: `err ${releaseStatus}` } }
        if (method === 'POST' && path === '/inspections') return { status: inspStatus, body: { error: `err ${inspStatus}` } }
        if (path === '/reports/inspection-symptoms') return { status: 200, body: [] }
        return { status: 200, body: {} }
      }

      await navigateAndBoot()
      await cdp.eval(`document.getElementById('live-toggle').click()`)

      // Verify 503 triggers connection alert & error toast
      await cdp.waitFor(`!document.getElementById('conn-alert').hidden`, { label: 'conn-alert visible on 503' })
      await cdp.waitFor(`document.querySelector('#toast-container .toast[data-tone="error"]') !== null`, { label: 'error toast on 503' })

      // Recover to 200 -> conn-alert hides & success toast appears
      nearbyStatus = 200
      await triggerRefresh()
      await cdp.waitFor(`document.getElementById('conn-alert').hidden`, { label: 'conn-alert hidden on recovery' })
      await cdp.waitFor(`document.getElementById('toast-container').textContent.includes('восстановлена')`, { label: 'recovery toast' })

      // Tab 2: Duty release errors 409, 403, 422
      await cdp.eval(`document.getElementById('tab-schedule').click()`)
      for (const code of [409, 403, 422]) {
        releaseStatus = code
        await cdp.eval(`document.getElementById('release-form').requestSubmit()`)
        await cdp.waitFor(`!document.getElementById('release-result').hidden && document.getElementById('release-result').classList.contains('error')`, {
          label: `release error banner for ${code}`,
        })
      }

      // Tab 3: Inspection errors 422, 503
      await cdp.eval(`document.getElementById('tab-inspections').click()`)
      for (const code of [422, 503]) {
        inspStatus = code
        await cdp.eval(`document.getElementById('inspection-form').requestSubmit()`)
        await cdp.waitFor(`!document.getElementById('inspection-result').hidden && document.getElementById('inspection-result').classList.contains('error')`, {
          label: `inspection error banner for ${code}`,
        })
      }
    })

    await runScenario('3.2 Nearby response race condition: slow old response never overwrites newer response', async () => {
      let callNum = 0
      const nowIso = new Date().toISOString()
      apiMockHandler = async ({ path }) => {
        if (path !== '/vehicles/nearby') return { status: 200, body: {} }
        callNum++
        if (callNum === 1) {
          return {
            status: 200,
            body: [{ vehicle_id: 1, latitude: BASE_COORD.lat, longitude: BASE_COORD.lng, distance_km: 0.1, revision: 1, generated_at: nowIso }],
          }
        }
        if (callNum === 2) {
          // Slow request #2 (delayed 350ms) returns stale 1 vehicle
          await sleep(350)
          return {
            status: 200,
            body: [{ vehicle_id: 1, latitude: BASE_COORD.lat, longitude: BASE_COORD.lng, distance_km: 0.1, revision: 2, generated_at: nowIso }],
          }
        }
        // Fast request #3 returns 3 vehicles immediately
        return {
          status: 200,
          body: [
            { vehicle_id: 2, latitude: BASE_COORD.lat + 0.001, longitude: BASE_COORD.lng, distance_km: 0.2, revision: 3, generated_at: nowIso },
            { vehicle_id: 4, latitude: BASE_COORD.lat + 0.002, longitude: BASE_COORD.lng, distance_km: 0.3, revision: 3, generated_at: nowIso },
            { vehicle_id: 5, latitude: BASE_COORD.lat + 0.003, longitude: BASE_COORD.lng, distance_km: 0.4, revision: 3, generated_at: nowIso },
          ],
        }
      }

      await navigateAndBoot()
      await cdp.eval(`document.getElementById('live-toggle').click()`)

      // Fire slow request #2 via radius change, then immediately fire fast request #3 via another radius change
      await cdp.eval(`(() => {
        const r = document.getElementById('radius');
        r.value = '5';
        r.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await sleep(40)
      await cdp.eval(`(() => {
        const r = document.getElementById('radius');
        r.value = '10';
        r.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)

      // Wait past the 350ms delay so slow request #2 has arrived and been discarded
      await sleep(500)
      const count = await cdp.eval(`document.getElementById('count').textContent`)
      const ids = await cdp.eval(`Array.from(document.querySelectorAll('#rows .row')).map(r => Number(r.dataset.id))`)
      assert.equal(count, '3', 'Stale slow nearby response must NOT overwrite newer response')
      assert.deepEqual(ids, [2, 4, 5])
    })

    /* =======================================================
       SUITE 4: break-ui Stress Test (0, 1, 100 overlapping, XSS, extreme strings/numbers)
                across Desktop (1440×920), Mobile (390×844) & Dark Mode
       ======================================================= */
    await runScenario('4.1 break-ui worst-case data: 0 / 100 overlapping pins, XSS, huge numbers on Desktop, Mobile & Dark Mode', async () => {
      const nowIso = new Date().toISOString()
      const xssStr = '<img src=x onerror="window.__xss=1">'
      let nearbyList = []

      apiMockHandler = ({ path }) => {
        if (path === '/vehicles/nearby') return { status: 200, body: nearbyList }
        if (path === '/vehicles/1/overview') {
          return {
            status: 200,
            body: {
              vehicle: {
                id: 1,
                registration_no: `А999МР154-СВЕРХДЛИННЫЙ-БОРТОВОЙ-ИДЕНТИФИКАТОР-ТЕСТ-9999999999 ${xssStr}`,
                transport_kind: 'bus',
                capacity: 99999,
                admitted_until: '2026-12-15',
                active: true,
              },
              position: nearbyList[0] || null,
            },
          }
        }
        if (path === '/reports/schedule') {
          return {
            status: 200,
            body: [
              {
                route_id: 99999,
                number: `МАРШРУТ-99999 ${xssStr}`,
                planned_trips: 99999,
                done_trips: 88888,
                failed_trips: 11111,
                review_trips: 5555,
                pending_trips: 44444,
                unreleased_trips: 12345,
                percent_on_time: 99.9,
                unreliable_points: 77777,
              },
            ],
            headers: [{ name: 'X-Cache', value: 'HIT' }],
          }
        }
        if (path === '/reports/inspection-symptoms') {
          return {
            status: 200,
            body: [{ symptomId: '000000000000000000000002', label: `Симптом ${xssStr}`, count: 99999 }],
          }
        }
        return { status: 200, body: {} }
      }

      // Case A: Empty list (0 vehicles) — captions header must be hidden
      nearbyList = []
      await navigateAndBoot()
      await cdp.eval(`document.getElementById('live-toggle').click()`)
      assert.equal(await cdp.eval(`document.getElementById('count').textContent`), '0')
      assert.ok(await cdp.eval(`Boolean(document.querySelector('#rows .empty-list'))`))
      assert.equal(
        await cdp.eval(`document.querySelector('#fleet-master .captions').hidden`),
        true,
        'Table captions header must be hidden when 0 vehicles are shown'
      )

      // Case B: 100 vehicles at the EXACT SAME coordinate (stress spreadOverlappingPins & layout)
      nearbyList = Array.from({ length: 100 }, (_, i) => ({
        vehicle_id: i + 1,
        latitude: BASE_COORD.lat,
        longitude: BASE_COORD.lng,
        distance_km: 0.001 * i,
        revision: 1,
        generated_at: nowIso,
      }))
      await triggerRefresh()
      assert.equal(await cdp.eval(`document.getElementById('count').textContent`), '100')
      assert.equal(await cdp.eval(`window.__DISPATCH_DEBUG__.getStats().markerCount`), 100)

      // Open worst-case long plate + XSS card
      await cdp.eval(`document.querySelector('#rows .row[data-id="1"]').click()`)
      await cdp.waitFor(`document.querySelector('.detail-plate')?.textContent?.includes('СВЕРХДЛИННЫЙ')`, {
        label: 'worst-case plate rendered',
      })

      const checkNoOverflowAndNoXss = async (viewportLabel) => {
        const check = await cdp.eval(`({
          xss: window.__xss,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        })`)
        assert.equal(check.xss, undefined, `XSS executed in ${viewportLabel}!`)
        assert.ok(
          check.scrollWidth <= check.innerWidth,
          `Horizontal overflow on ${viewportLabel}: scrollWidth=${check.scrollWidth} > innerWidth=${check.innerWidth}`
        )
      }

      // Check Desktop 1440×920 (Light) across all 3 tabs
      await checkNoOverflowAndNoXss('Desktop 1440 Fleet')
      await cdp.eval(`document.getElementById('tab-schedule').click()`)
      await cdp.waitFor(`document.getElementById('kpi-planned').textContent === '99999'`, { label: 'schedule 99999 KPI' })
      await checkNoOverflowAndNoXss('Desktop 1440 Schedule')
      await cdp.eval(`document.getElementById('tab-inspections').click()`)
      await cdp.waitFor(`document.getElementById('symptoms-tbody').textContent.includes('99999')`, { label: 'symptoms 99999' })
      await checkNoOverflowAndNoXss('Desktop 1440 Inspections')

      // Check Mobile 390×844 + Dark Mode across all 3 tabs
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      })
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      })
      await sleep(120)
      await checkNoOverflowAndNoXss('Mobile 390 Dark Inspections')
      await cdp.eval(`document.getElementById('tab-schedule').click()`)
      await sleep(80)
      await checkNoOverflowAndNoXss('Mobile 390 Dark Schedule')
      await cdp.eval(`document.getElementById('tab-fleet').click()`)
      await sleep(80)
      await checkNoOverflowAndNoXss('Mobile 390 Dark Fleet + Bottom Sheet')

      // QA Audit Regression #2: Dark Mode contrast of active "Все" chip in #kind-filters
      const darkChip = await cdp.eval(`(() => {
        const el = document.querySelector('#kind-filters .kind-chip.kind-all[aria-pressed="true"]');
        const cs = getComputedStyle(el);
        const parseRgb = s => (s.match(/\\d+/g) || [0,0,0]).slice(0,3).map(Number);
        const lum = rgb => {
          const [r,g,b] = rgb.map(v => { const x = v/255; return x <= 0.03928 ? x/12.92 : ((x+0.055)/1.055)**2.4; });
          return 0.2126*r + 0.7152*g + 0.0722*b;
        };
        const l1 = lum(parseRgb(cs.color));
        const l2 = lum(parseRgb(cs.backgroundColor));
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        return { color: cs.color, bg: cs.backgroundColor, ratio };
      })()`)
      assert.notEqual(darkChip.color, darkChip.bg, 'Active All chip color and bg must differ in Dark Mode')
      assert.ok(darkChip.ratio >= 10, `Active All chip contrast in Dark Mode too low: ${darkChip.ratio.toFixed(2)}:1 (${darkChip.color} on ${darkChip.bg})`)

      // QA Audit Regression #3: On Mobile 390×844, #here button must NEVER overlap .tools
      const mobileOverlay = await cdp.eval(`(() => {
        const here = document.getElementById('here');
        const wasHidden = here.hidden;
        here.hidden = false;
        const toolsRect = document.querySelector('.tools').getBoundingClientRect();
        const hereRect = here.getBoundingClientRect();
        here.hidden = wasHidden;
        const overlaps = !(
          hereRect.right <= toolsRect.left ||
          hereRect.left >= toolsRect.right ||
          hereRect.bottom <= toolsRect.top ||
          hereRect.top >= toolsRect.bottom
        );
        return { overlaps, toolsBottom: toolsRect.bottom, hereTop: hereRect.top };
      })()`)
      assert.equal(
        mobileOverlay.overlaps,
        false,
        `#here overlaps .tools on mobile 390×844 (toolsBottom=${mobileOverlay.toolsBottom}, hereTop=${mobileOverlay.hereTop})`
      )

      // Reset viewport & light theme
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'light' }],
      })
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 920,
        deviceScaleFactor: 1,
        mobile: false,
      })
    })

    /* =======================================================
       SUITE 5: All 6 API KT-08 Operations + Stop Board + Search + Keyboard + Inspector + URL Sync
       ======================================================= */
    await runScenario('5.1 All 6 KT-08 API operations, Stop Board ETA, filters, keyboard nav, Inspector & URL state', async () => {
      const hitEndpoints = new Set()
      const nowIso = new Date().toISOString()
      const nearbyPayload = [
        { vehicle_id: 1, latitude: 55.0281, longitude: 82.9208, distance_km: 0.2, revision: 1, generated_at: nowIso },
        { vehicle_id: 13, latitude: 55.0315, longitude: 82.9202, distance_km: 0.1, revision: 1, generated_at: nowIso },
        { vehicle_id: 24, latitude: 55.025, longitude: 82.922, distance_km: 0.5, revision: 1, generated_at: nowIso },
      ]

      apiMockHandler = ({ method, path }) => {
        hitEndpoints.add(`${method} ${path}`)
        if (path === '/vehicles/nearby') return { status: 200, body: nearbyPayload }
        if (path === '/vehicles/1/overview') {
          return {
            status: 200,
            body: {
              vehicle: { id: 1, registration_no: 'A101AA54', transport_kind: 'bus', capacity: 90, admitted_until: '2026-12-31', active: true },
              position: nearbyPayload[0],
            },
          }
        }
        if (path === '/reports/schedule') {
          return {
            status: 200,
            body: [
              {
                route_id: 1,
                number: '8',
                planned_trips: 12,
                done_trips: 8,
                failed_trips: 0,
                review_trips: 1,
                pending_trips: 3,
                unreleased_trips: 0,
                percent_on_time: 94.5,
                unreliable_points: 0,
              },
            ],
            headers: [
              { name: 'X-Cache', value: 'MISS' },
              { name: 'Server-Timing', value: 'db;dur=4.2' },
            ],
          }
        }
        if (method === 'POST' && path === '/duties/1/release') {
          return { status: 200, body: { duty_id: 1, status: 'RELEASED' } }
        }
        if (method === 'POST' && path === '/inspections') {
          return { status: 201, body: { id: 'insp-42' } }
        }
        if (path === '/reports/inspection-symptoms') {
          return {
            status: 200,
            body: [{ symptomId: '000000000000000000000002', label: 'Нет ответа', count: 7 }],
            headers: [{ name: 'Server-Timing', value: 'mongo;dur=2.1' }],
          }
        }
        return { status: 200, body: {} }
      }

      // Restore initial state from URL query (?tab=fleet&radius=5&kind=bus&inspector=1)
      await navigateAndBoot('?tab=fleet&radius=5&kind=bus&inspector=1')
      await cdp.eval(`document.getElementById('live-toggle').click()`)

      const restored = await cdp.eval(`({
        inspector: document.body.dataset.inspector,
        radius: document.getElementById('radius').value,
        kind: window.__DISPATCH_DEBUG__.getStats().selectedKind,
      })`)
      assert.equal(restored.inspector, 'true')
      assert.equal(restored.radius, '5')
      assert.equal(restored.kind, 'bus')

      // Reset kind filter to All, search stop "Ленина" -> open Stop Board -> verify markers remain visible on map!
      await cdp.eval(`document.querySelector('#kind-filters .kind-chip[data-kind=""]').click()`)
      await cdp.eval(`(() => { const el = document.getElementById('fleet-search'); el.value = 'Ленина'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`)
      await cdp.waitFor(`Boolean(document.querySelector('.stop-result-row'))`, { label: 'stop search result for Ленина' })
      await cdp.eval(`document.querySelector('.stop-result-row').click()`)
      await cdp.waitFor(`!document.getElementById('stop-board').hidden`, { label: 'stop board opened' })
      const stopBoardCheck = await cdp.eval(`({
        text: document.getElementById('stop-board').textContent,
        searchVal: document.getElementById('fleet-search').value,
        markerCount: window.__DISPATCH_DEBUG__.getStats().markerCount,
      })`)
      assert.ok(stopBoardCheck.text.includes('Табло остановки'), 'Stop board title must render')
      assert.equal(stopBoardCheck.searchVal, '', 'Stop text search must clear after opening Stop Board')
      assert.ok(stopBoardCheck.markerCount > 0, `Vehicle markers must stay visible alongside Stop Board, got ${stopBoardCheck.markerCount}`)

      // Escape closes stop board
      await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
      await cdp.waitFor(`document.getElementById('stop-board').hidden`, { label: 'Escape closes stop board' })

      // Clear search and open vehicle #1 (Operation 2: /vehicles/1/overview)
      await cdp.eval(`(() => { const el = document.getElementById('fleet-search'); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); })()`)
      await cdp.eval(`document.querySelector('#rows .row[data-id="1"]').click()`)
      await cdp.waitFor(`document.querySelector('.detail-plate')?.textContent === 'A101AA54'`, { label: 'overview #1 loaded' })
      assert.ok(await cdp.eval(`location.search.includes('vehicle=1')`), 'URL must sync vehicle=1')

      // Keyboard navigation across tabs: ArrowRight from tab-fleet -> tab-schedule (Operation 3: /reports/schedule)
      await cdp.eval(`(() => {
        const t = document.getElementById('tab-fleet');
        t.focus();
        t.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      })()`)
      await cdp.waitFor(`document.getElementById('tab-schedule').getAttribute('aria-selected') === 'true'`, { label: 'ArrowRight switched to schedule' })
      await cdp.waitFor(`document.getElementById('kpi-planned').textContent === '12'`, { label: 'schedule loaded' })
      assert.ok(await cdp.eval(`location.search.includes('tab=schedule')`))

      // Operation 4: POST /duties/1/release
      await cdp.eval(`document.getElementById('release-form').requestSubmit()`)
      await cdp.waitFor(`document.getElementById('release-result').classList.contains('success')`, { label: 'duty #1 released' })

      // ArrowRight -> tab-inspections (Operation 6: /reports/inspection-symptoms + Operation 5: POST /inspections)
      await cdp.eval(`(() => {
        const t = document.getElementById('tab-schedule');
        t.focus();
        t.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      })()`)
      await cdp.waitFor(`document.getElementById('tab-inspections').getAttribute('aria-selected') === 'true'`, { label: 'ArrowRight switched to inspections' })
      await cdp.waitFor(`document.getElementById('symptoms-tbody').textContent.includes('Нет ответа')`, { label: 'symptoms loaded' })

      await cdp.eval(`document.getElementById('inspection-form').requestSubmit()`)
      await cdp.waitFor(`document.getElementById('inspection-result').classList.contains('success')`, { label: 'inspection saved' })

      // Shift Log popover shows recorded shift actions
      await cdp.eval(`document.getElementById('shift-log-toggle').click()`)
      await cdp.waitFor(`!document.getElementById('shift-log-popover').hidden`, { label: 'shift log opened' })
      const logText = await cdp.eval(`document.getElementById('shift-log-list').textContent`)
      assert.ok(logText.includes('Выпущен наряд #1'), 'Shift log must contain duty release')
      assert.ok(logText.includes('Осмотр прибора №42'), 'Shift log must contain inspection')

      // Verify all 6 KT-08 API endpoints were exercised
      for (const expected of [
        'GET /vehicles/nearby',
        'GET /vehicles/1/overview',
        'GET /reports/schedule',
        'POST /duties/1/release',
        'POST /inspections',
        'GET /reports/inspection-symptoms',
      ]) {
        assert.ok(hitEndpoints.has(expected), `Missing KT-08 operation call: ${expected}`)
      }
    })

    console.log(`\n✔ E2E Suite PASSED: ${passed}/${results.length} scenarios, 0 page errors, 0 console errors.\n`)
  } finally {
    cleanup()
    server.close()
  }
}

run().catch(err => {
  console.error('\n✖ E2E Suite FAILED:', err)
  process.exit(1)
})
