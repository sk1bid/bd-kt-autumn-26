import * as maplibregl from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import '@fontsource-variable/golos-text'

maplibregl.setWorkerUrl(maplibreWorkerUrl)
import {
  createIcons,
  BusFront,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Compass,
  Crosshair,
  Layers,
  LocateFixed,
  MapPin,
  Minus,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Send,
  WifiOff,
  X,
} from 'lucide'
import {
  FALLBACK_MAP_STYLE,
  createCircleGeoJSON,
  getCircleBounds,
  haversineMeters,
  loadRussianVectorStyle,
} from './map-style.js'
import './style.css'

const ICON_SET = {
  BusFront,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Compass,
  Crosshair,
  Layers,
  LocateFixed,
  MapPin,
  Minus,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Send,
  WifiOff,
  X,
}

const renderIcons = () => createIcons({ icons: ICON_SET })
const $ = selector => document.querySelector(selector)

const esc = value =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
const prefersReducedMotion = () => reducedMotionQuery.matches
const motionDuration = ms => (prefersReducedMotion() ? 0 : ms)

const ORIGIN = { lat: 55.0302, lng: 82.9204 }
const DEFAULT_3D_PITCH = 48
const DEFAULT_3D_BEARING = -14
const INITIAL_ZOOM = 15.15

const KIND_LABELS = {
  bus: 'Автобус',
  trolleybus: 'Троллейбус',
  tram: 'Трамвай',
}

function transportKindLabel(kind) {
  return KIND_LABELS[kind] || kind || 'Транспорт'
}

function formatClock(date = new Date()) {
  return date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function formatDate(isoDate) {
  if (!isoDate) return '—'
  const parsed = new Date(`${isoDate}T00:00:00`)
  if (Number.isNaN(parsed.getTime())) return isoDate
  return parsed.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

function formatTimestamp(isoString) {
  if (!isoString) return '—'
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) return isoString
  return parsed.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function formatDistance(distanceKm) {
  const km = Number(distanceKm)
  if (!Number.isFinite(km)) return '—'
  if (km < 1) return `${Math.round(km * 1000)} м`
  return `${km.toFixed(2)} км`
}

function getAgeInfo(generatedAt) {
  const ts = Date.parse(generatedAt)
  if (Number.isNaN(ts)) {
    return { seconds: 0, text: '—', old: false }
  }
  const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000))
  const old = seconds >= 300
  if (seconds < 60) {
    return { seconds, text: `${seconds} сек назад`, old }
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return { seconds, text: `${minutes} мин назад`, old }
  }
  const hours = Math.floor(minutes / 60)
  return { seconds, text: `${hours} ч назад`, old }
}

/* =========================
   API status & transport
   ========================= */
const apiStatusEl = $('#api-status')
const apiStatusTextEl = $('#api-status-text')
const apiUpdatedEl = $('#api-updated')

function setApiStatus(state, text) {
  apiStatusEl.dataset.state = state
  apiStatusTextEl.textContent = text
  if (state === 'online') {
    apiUpdatedEl.textContent = `Обновлено ${formatClock()}`
  }
}

async function apiFetch(path, options = {}) {
  try {
    const res = await fetch(`/api${path}`, options)
    const contentType = res.headers.get('content-type') || ''
    const cache = res.headers.get('x-cache') || ''
    const timing = res.headers.get('server-timing') || ''

    let data = null
    let rawText = ''
    if (contentType.includes('application/json')) {
      try {
        data = await res.json()
      } catch {
        data = null
      }
    } else {
      rawText = await res.text()
    }

    if (res.ok || (res.status >= 400 && res.status < 500)) {
      setApiStatus('online', 'API · Онлайн')
    } else {
      setApiStatus('error', `API · Ошибка ${res.status}`)
    }

    if (!res.ok) {
      const fallback =
        res.status >= 500
          ? 'Сервер или прокси API недоступен'
          : res.statusText || 'Ошибка запроса'
      const error =
        (data && typeof data.error === 'string' && data.error) ||
        (rawText.trim() ? rawText.trim().slice(0, 180) : fallback)
      return { ok: false, status: res.status, data, error, cache, timing }
    }

    return { ok: true, status: res.status, data, error: null, cache, timing }
  } catch {
    setApiStatus('error', 'API · Недоступен')
    return {
      ok: false,
      status: 0,
      data: null,
      error: 'Нет соединения с API через прокси /api',
      cache: '',
      timing: '',
    }
  }
}

function showBanner(el, type, html) {
  el.className = `banner ${type}`
  el.innerHTML = html
  el.hidden = false
}

function hideBanner(el) {
  el.hidden = true
  el.innerHTML = ''
}

/* =========================
   Tabs (Keyboard + ARIA)
   ========================= */
const tabButtons = Array.from(document.querySelectorAll('[role="tab"]'))
const tabPanels = Array.from(document.querySelectorAll('[role="tabpanel"]'))
let activeTabId = 'tab-fleet'
let scheduleLoaded = false
let symptomsLoaded = false

function activateTab(tabId, { focus = false } = {}) {
  activeTabId = tabId
  for (const btn of tabButtons) {
    const selected = btn.id === tabId
    btn.setAttribute('aria-selected', String(selected))
    btn.tabIndex = selected ? 0 : -1
    if (selected && focus) btn.focus()
  }
  for (const panel of tabPanels) {
    panel.hidden = panel.getAttribute('aria-labelledby') !== tabId
  }

  if (tabId === 'tab-fleet') {
    requestAnimationFrame(() => {
      map.resize()
      spreadOverlappingPins()
    })
  } else if (tabId === 'tab-schedule' && !scheduleLoaded) {
    scheduleLoaded = true
    loadSchedule()
  } else if (tabId === 'tab-inspections' && !symptomsLoaded) {
    symptomsLoaded = true
    loadSymptoms()
  }
}

for (const btn of tabButtons) {
  btn.addEventListener('click', () => activateTab(btn.id))
  btn.addEventListener('keydown', e => {
    const idx = tabButtons.indexOf(btn)
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      activateTab(tabButtons[(idx + 1) % tabButtons.length].id, { focus: true })
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      activateTab(tabButtons[(idx - 1 + tabButtons.length) % tabButtons.length].id, { focus: true })
    } else if (e.key === 'Home') {
      e.preventDefault()
      activateTab(tabButtons[0].id, { focus: true })
    } else if (e.key === 'End') {
      e.preventDefault()
      activateTab(tabButtons[tabButtons.length - 1].id, { focus: true })
    }
  })
}

/* =========================
   Tab 1: MapLibre GL Vector 2D/3D Map & Fleet
   ========================= */
const rowsEl = $('#rows')
const cardEl = $('#vehicle-card')
const filterEl = $('#fleet-filter')
const radiusEl = $('#radius')
const fleetErrorEl = $('#fleet-error')
const overviewIdEl = $('#overview-id')
const tileErrorEl = $('#tile-error')
const toggle3dEl = $('#toggle-3d')
const toggle3dLabelEl = $('#toggle-3d-label')
const compassBtnEl = $('#compass-reset')

let is3DMode = true
let searchCenter = { ...ORIGIN }
let nearbyItems = []
let renderedMarkers = []
let selectedVehicleId = null
let selectedOverview = null
let nearbySeq = 0
let overviewSeq = 0
let vectorTileErrors = 0

const map = new maplibregl.Map({
  container: 'map',
  style: FALLBACK_MAP_STYLE,
  center: [ORIGIN.lng, ORIGIN.lat],
  zoom: INITIAL_ZOOM,
  pitch: DEFAULT_3D_PITCH,
  bearing: DEFAULT_3D_BEARING,
  minZoom: 9,
  maxZoom: 19,
  maxPitch: 62,
  attributionControl: false,
  canvasContextAttributes: { antialias: true },
})

map.addControl(new maplibregl.ScaleControl({ maxWidth: 108, unit: 'metric' }), 'bottom-right')
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right')

const BUS_ICON = '<i data-lucide="bus-front" aria-hidden="true"></i>'
const CLOCK_ICON = '<i data-lucide="clock" aria-hidden="true"></i>'
const PIN_ICON = '<i data-lucide="map-pin" aria-hidden="true"></i>'
const CROSSHAIR_ICON = '<i data-lucide="crosshair" aria-hidden="true"></i>'

function sync3DLayerVisibility() {
  if (!map.getLayer('building-3d')) return
  map.setLayoutProperty('building-3d', 'visibility', is3DMode ? 'visible' : 'none')
}

function sync3DButtonUI() {
  toggle3dEl.setAttribute('aria-pressed', String(is3DMode))
  toggle3dLabelEl.textContent = is3DMode ? '3D' : '2D'
  toggle3dEl.title = is3DMode ? 'Переключить в плоский 2D-вид' : 'Включить 3D-здания и перспективу'
}

function syncCompassUI() {
  const bearing = map.getBearing()
  const rotated = Math.abs(bearing) > 1.5
  compassBtnEl.dataset.rotated = String(rotated)
  const iconSvg = compassBtnEl.querySelector('svg')
  if (iconSvg) {
    iconSvg.style.transform = `rotate(${(-bearing).toFixed(1)}deg)`
  }
}

function getSearchCenterGeoJSON() {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Point',
          coordinates: [searchCenter.lng, searchCenter.lat],
        },
      },
    ],
  }
}

function ensureSearchAreaLayers() {
  const radiusKm = Number(radiusEl.value) || 1
  const circleData = createCircleGeoJSON(searchCenter, radiusKm)
  const centerData = getSearchCenterGeoJSON()

  if (!map.getSource('search-area')) {
    map.addSource('search-area', {
      type: 'geojson',
      data: circleData,
    })
  } else {
    map.getSource('search-area').setData(circleData)
  }

  if (!map.getSource('search-center')) {
    map.addSource('search-center', {
      type: 'geojson',
      data: centerData,
    })
  } else {
    map.getSource('search-center').setData(centerData)
  }

  // Place search fill below 3D buildings so buildings rise cleanly out of the search zone
  const fillBeforeId = map.getLayer('building-3d')
    ? 'building-3d'
    : map.getStyle()?.layers?.find(l => l.type === 'symbol')?.id

  if (!map.getLayer('search-area-fill')) {
    map.addLayer(
      {
        id: 'search-area-fill',
        type: 'fill',
        source: 'search-area',
        paint: {
          'fill-color': '#0a58ca',
          'fill-opacity': 0.065,
        },
      },
      fillBeforeId
    )
  }

  // Place perimeter outline below map labels (Apple HIG: Above roads, below labels)
  const labelBeforeId = map.getStyle()?.layers?.find(l => l.type === 'symbol')?.id

  if (!map.getLayer('search-area-line')) {
    map.addLayer(
      {
        id: 'search-area-line',
        type: 'line',
        source: 'search-area',
        paint: {
          'line-color': '#0a58ca',
          'line-width': 1.8,
          'line-opacity': 0.72,
          'line-dasharray': [4, 3.5],
        },
      },
      labelBeforeId
    )
  }

  if (!map.getLayer('search-center-halo')) {
    map.addLayer({
      id: 'search-center-halo',
      type: 'circle',
      source: 'search-center',
      paint: {
        'circle-radius': 13,
        'circle-color': '#0a58ca',
        'circle-opacity': 0.16,
      },
    })
  }

  if (!map.getLayer('search-center-dot')) {
    map.addLayer({
      id: 'search-center-dot',
      type: 'circle',
      source: 'search-center',
      paint: {
        'circle-radius': 5.5,
        'circle-color': '#0a58ca',
        'circle-stroke-width': 2.5,
        'circle-stroke-color': '#ffffff',
      },
    })
  }

  sync3DLayerVisibility()
}

function updateSearchCircle({ fit = false } = {}) {
  const radiusKm = Number(radiusEl.value) || 1

  if (map.isStyleLoaded()) {
    ensureSearchAreaLayers()
  }

  if (fit) {
    const bounds = getCircleBounds(searchCenter, radiusKm)
    map.fitBounds(bounds, {
      padding: { top: 76, bottom: 68, left: 52, right: 72 },
      maxZoom: radiusKm <= 0.5 ? 16.0 : 15.35,
      pitch: is3DMode ? DEFAULT_3D_PITCH : 0,
      bearing: is3DMode ? map.getBearing() : 0,
      duration: motionDuration(460),
    })
  }
}

function collapseAttributionOnMobile() {
  if (window.innerWidth > 820) return
  const attrib = document.querySelector('.maplibregl-ctrl-attrib')
  if (!attrib) return
  attrib.classList.remove('maplibregl-compact-show')
  attrib.removeAttribute('open')
}

map.on('styleimagemissing', e => {
  if (!e?.id || map.hasImage(e.id)) return
  map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) })
})

map.on('style.load', () => {
  ensureSearchAreaLayers()
  spreadOverlappingPins()
  collapseAttributionOnMobile()
})

window.addEventListener('resize', collapseAttributionOnMobile)

map.on('sourcedata', e => {
  if (e.sourceId === 'openmaptiles' && e.isSourceLoaded) {
    vectorTileErrors = 0
    tileErrorEl.hidden = true
  }
})

map.on('error', e => {
  if (e?.sourceId === 'openmaptiles') {
    vectorTileErrors += 1
    if (vectorTileErrors >= 2) {
      tileErrorEl.hidden = false
    }
  }
})

// Load Russian-localized 2GIS/Apple-grade vector style asynchronously
loadRussianVectorStyle().then(({ style, offline }) => {
  if (offline) {
    tileErrorEl.hidden = false
    ensureSearchAreaLayers()
    return
  }
  tileErrorEl.hidden = true
  map.setStyle(style)
})

function updateCenterLabel() {
  $('#center-coords').textContent = `${searchCenter.lat.toFixed(4)}, ${searchCenter.lng.toFixed(4)}`
  const isOrigin =
    Math.abs(searchCenter.lat - ORIGIN.lat) < 1e-5 &&
    Math.abs(searchCenter.lng - ORIGIN.lng) < 1e-5
  $('#home span').textContent = isOrigin ? 'Площадь Ленина' : 'Вернуть центр'
}

let spreadRafId = 0
function scheduleSpreadPins() {
  if (spreadRafId) return
  spreadRafId = requestAnimationFrame(() => {
    spreadRafId = 0
    spreadOverlappingPins()
  })
}

function spreadOverlappingPins() {
  if (!renderedMarkers.length) return
  const points = renderedMarkers.map(entry => ({
    ...entry,
    pt: map.project([entry.lng, entry.lat]),
    ox: 0,
    oy: 0,
  }))

  points.sort((a, b) => a.pt.x - b.pt.x || a.id - b.id)

  const MIN_DX = 76
  const MIN_DY = 38
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const a = points[i]
      const b = points[j]
      const dx = b.pt.x + b.ox - (a.pt.x + a.ox)
      const dy = Math.abs(b.pt.y + b.oy - (a.pt.y + a.oy))
      if (Math.abs(dx) < MIN_DX && dy < MIN_DY) {
        const push = Math.ceil((MIN_DX - Math.abs(dx)) / 2)
        a.ox -= push
        b.ox += push
      }
    }
  }

  for (const p of points) {
    if (!p.capsuleEl) continue
    p.capsuleEl.style.transform = `translate(calc(-50% + ${p.ox}px), calc(-100% - 11px + ${p.oy}px))`
  }
}

function clearMarkers() {
  for (const entry of renderedMarkers) {
    entry.marker.remove()
  }
  renderedMarkers = []
}

function createVehicleMarker({ id, lat, lng, active, age }) {
  const root = document.createElement('div')
  root.className = `vehicle-marker${active ? ' is-selected' : ''}`
  root.dataset.vehicleId = String(id)

  const anchor = document.createElement('span')
  anchor.className = 'pin-anchor'
  anchor.setAttribute('aria-hidden', 'true')

  const capsule = document.createElement('button')
  capsule.type = 'button'
  capsule.className = 'pin-capsule'
  capsule.setAttribute('aria-label', `Транспорт ID ${id}`)
  capsule.innerHTML = `${BUS_ICON}<span>${esc(id)}</span>${
    age && age.old ? `<span class="pin-age">${CLOCK_ICON}${esc(age.text)}</span>` : ''
  }`

  root.append(anchor, capsule)

  const marker = new maplibregl.Marker({
    element: root,
    anchor: 'center',
  })
    .setLngLat([lng, lat])
    .addTo(map)

  capsule.addEventListener('click', e => {
    e.stopPropagation()
    openVehicleOverview(id, { pan: true, focusRow: true })
  })

  return { id, lat, lng, marker, rootEl: root, capsuleEl: capsule }
}

function renderFleet({ fit = false, focus = false, updateCircle = false } = {}) {
  const filterQuery = filterEl.value.trim()

  if (updateCircle || fit) {
    updateSearchCircle({ fit })
  }

  clearMarkers()

  const filtered = nearbyItems
    .filter(item => !filterQuery || String(item.vehicle_id).includes(filterQuery))
    .slice()
    .sort((a, b) => a.distance_km - b.distance_km)

  $('#count').textContent = String(filtered.length)
  rowsEl.innerHTML = ''

  if (!filtered.length) {
    const emptyMsg = nearbyItems.length
      ? 'По фильтру ID совпадений нет.'
      : 'Свежих координат в радиусе нет. Увеличьте радиус, сдвиньте карту или обновите.'
    rowsEl.innerHTML = `<p class="empty-list">${emptyMsg}</p>`
  }

  const renderedIds = new Set()

  for (const item of filtered) {
    const id = item.vehicle_id
    renderedIds.add(id)
    const active = id === selectedVehicleId
    const age = getAgeInfo(item.generated_at)

    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'cols row'
    row.dataset.id = String(id)
    row.setAttribute('aria-pressed', String(active))
    row.innerHTML = `
      <b><span class="row-icon" aria-hidden="true">${BUS_ICON}</span><span>${esc(id)}</span></b>
      <span class="row-dist">${esc(formatDistance(item.distance_km))}</span>
      <span class="age-cell ${age.old ? 'old' : ''}" data-ts="${esc(item.generated_at)}">${age.old ? CLOCK_ICON : ''}${esc(age.text)}</span>
    `
    rowsEl.append(row)

    const markerEntry = createVehicleMarker({
      id,
      lat: item.latitude,
      lng: item.longitude,
      active,
      age,
    })
    renderedMarkers.push(markerEntry)

    const selectVehicle = () => openVehicleOverview(id, { pan: true, focusRow: true })
    row.addEventListener('click', selectVehicle)

    const setHover = on => markerEntry.rootEl.classList.toggle('is-hovered', on)
    row.addEventListener('mouseenter', () => setHover(true))
    row.addEventListener('focus', () => setHover(true))
    row.addEventListener('mouseleave', () => setHover(false))
    row.addEventListener('blur', () => setHover(false))
  }

  // If an open overview card has a position outside the current nearby list, still show its pin
  if (
    selectedOverview &&
    selectedOverview.vehicle &&
    selectedOverview.position &&
    !renderedIds.has(selectedOverview.vehicle.id)
  ) {
    const p = selectedOverview.position
    const markerEntry = createVehicleMarker({
      id: p.vehicle_id,
      lat: p.latitude,
      lng: p.longitude,
      active: true,
      age: getAgeInfo(p.generated_at),
    })
    renderedMarkers.push(markerEntry)
  }

  renderIcons()
  spreadOverlappingPins()

  if (focus && selectedVehicleId !== null) {
    rowsEl.querySelector(`[data-id="${selectedVehicleId}"]`)?.focus()
  }
}

function refreshRelativeAges() {
  for (const el of rowsEl.querySelectorAll('.age-cell[data-ts]')) {
    const age = getAgeInfo(el.dataset.ts)
    el.classList.toggle('old', age.old)
    el.innerHTML = `${age.old ? CLOCK_ICON : ''}${esc(age.text)}`
  }
  const cardAgeEl = cardEl.querySelector('[data-card-ts]')
  if (cardAgeEl) {
    const age = getAgeInfo(cardAgeEl.dataset.cardTs)
    cardAgeEl.textContent = age.text
  }
  renderIcons()
}

setInterval(refreshRelativeAges, 10_000)

async function loadNearby({ fit = false, updateCircle = false } = {}) {
  const seq = ++nearbySeq
  const radiusKm = Number(radiusEl.value) || 1
  const params = new URLSearchParams({
    latitude: searchCenter.lat.toFixed(6),
    longitude: searchCenter.lng.toFixed(6),
    radius_km: String(radiusKm),
  })

  hideBanner(fleetErrorEl)
  const refreshBtn = $('#fleet-refresh')
  refreshBtn.disabled = true

  const res = await apiFetch(`/vehicles/nearby?${params.toString()}`)

  refreshBtn.disabled = false

  if (seq !== nearbySeq) return

  if (!res.ok) {
    nearbyItems = []
    const codeLabel = res.status ? `HTTP ${res.status}` : 'Сеть'
    showBanner(fleetErrorEl, 'error', `<span><b>${esc(codeLabel)}</b> · ${esc(res.error)}</span>`)
    renderFleet({ fit, updateCircle })
    return
  }

  nearbyItems = Array.isArray(res.data) ? res.data : []
  renderFleet({ fit, updateCircle })
}

function renderCardHeader(metaHtml) {
  return `
    <div class="card-top">
      <div class="card-meta-row">${metaHtml}</div>
      <button id="card-close" type="button" class="card-close" aria-label="Закрыть карточку">
        <i data-lucide="x" aria-hidden="true"></i>
      </button>
    </div>
  `
}

function bindCardActions(position = null) {
  $('#card-close')?.addEventListener('click', closeVehicleCard)
  $('#card-pan')?.addEventListener('click', () => {
    if (!position) return
    map.easeTo({
      center: [position.longitude, position.latitude],
      zoom: Math.max(map.getZoom(), 16.2),
      duration: motionDuration(420),
    })
  })
}

async function openVehicleOverview(vehicleId, { pan = false, focusRow = false } = {}) {
  const id = Number(vehicleId)
  if (!Number.isInteger(id) || id <= 0) {
    cardEl.hidden = false
    cardEl.innerHTML = `
      ${renderCardHeader('<span>Карточка транспорта</span>')}
      <div id="card-error" class="banner error" role="alert">Введите положительный числовой ID машины.</div>
    `
    bindCardActions()
    renderIcons()
    return
  }

  const seq = ++overviewSeq
  selectedVehicleId = id
  selectedOverview = null

  cardEl.hidden = false
  cardEl.innerHTML = `
    ${renderCardHeader(`<span>Загрузка карточки · ID ${esc(id)}…</span>`)}
  `
  bindCardActions()
  renderFleet({ fit: false, focus: focusRow })

  const res = await apiFetch(`/vehicles/${encodeURIComponent(id)}/overview`)
  if (seq !== overviewSeq) return

  if (!res.ok) {
    const codeLabel = res.status ? `HTTP ${res.status}` : 'Сеть'
    cardEl.innerHTML = `
      ${renderCardHeader(`<span>Карточка · ID ${esc(id)}</span>`)}
      <div id="card-error" class="banner error" role="alert">
        <span><b>${esc(codeLabel)}</b> · ${esc(res.error)}</span>
      </div>
    `
    bindCardActions()
    renderIcons()
    return
  }

  const overview = res.data
  selectedOverview = overview
  const v = overview.vehicle
  const p = overview.position

  const activePill = v.active
    ? '<span class="pill ok">Активен</span>'
    : '<span class="pill muted">Неактивен</span>'

  let positionHtml = ''
  if (p) {
    const age = getAgeInfo(p.generated_at)
    positionHtml = `
      <div class="pos-block">
        <div class="pos-head">
          <div class="pos-line">
            ${PIN_ICON}
            <span class="mono">${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}</span>
          </div>
          <button id="card-pan" type="button" class="pos-focus-btn" title="Приблизить к машине на карте">
            ${CROSSHAIR_ICON}
            <span>На карте</span>
          </button>
        </div>
        <div class="pos-meta">
          ${esc(formatTimestamp(p.generated_at))} (<span data-card-ts="${esc(p.generated_at)}">${esc(age.text)}</span>) · ревизия #${esc(p.revision)}
        </div>
      </div>
    `
    if (pan && Math.abs(p.latitude) <= 85) {
      map.easeTo({
        center: [p.longitude, p.latitude],
        zoom: Math.max(map.getZoom(), 15.6),
        duration: motionDuration(420),
      })
    }
  } else {
    positionHtml = `
      <div class="pos-block missing" data-position="null">
        <div class="pos-line">
          ${CLOCK_ICON}
          <span>Свежей координаты нет (<code>position = null</code>)</span>
        </div>
        <div class="pos-meta">Позиция отсутствует в кэше или старше 5 минут.</div>
      </div>
    `
  }

  cardEl.innerHTML = `
    ${renderCardHeader(`<span>${esc(transportKindLabel(v.transport_kind))} · ID ${esc(v.id)}</span>${activePill}`)}
    <h2>${esc(v.registration_no)}</h2>
    ${positionHtml}
    <div class="spec">
      <div class="spec-item">Вместимость<b>${esc(v.capacity)} мест</b></div>
      <div class="spec-item">Допуск до<b>${esc(formatDate(v.admitted_until))}</b></div>
    </div>
  `
  bindCardActions(p)
  renderFleet({ fit: false, focus: focusRow })
}

function closeVehicleCard() {
  const prevId = selectedVehicleId
  selectedVehicleId = null
  selectedOverview = null
  cardEl.hidden = true
  cardEl.innerHTML = ''
  renderFleet({ fit: false })
  if (prevId !== null) {
    rowsEl.querySelector(`[data-id="${prevId}"]`)?.focus()
  }
}

function moveCenter(coords) {
  searchCenter = { lat: coords.lat, lng: coords.lng }
  $('#here').hidden = true
  updateCenterLabel()
  loadNearby({ fit: true, updateCircle: true })
}

$('#home').addEventListener('click', () => moveCenter(ORIGIN))
$('#here').addEventListener('click', () => {
  const c = map.getCenter()
  moveCenter({ lat: c.lat, lng: c.lng })
})
$('#fleet-refresh').addEventListener('click', () => loadNearby({ fit: false }))
radiusEl.addEventListener('change', () => loadNearby({ fit: true, updateCircle: true }))
filterEl.addEventListener('input', () => renderFleet({ fit: false }))

toggle3dEl.addEventListener('click', () => {
  is3DMode = !is3DMode
  sync3DButtonUI()
  sync3DLayerVisibility()
  map.easeTo({
    pitch: is3DMode ? DEFAULT_3D_PITCH : 0,
    bearing: is3DMode ? DEFAULT_3D_BEARING : 0,
    duration: motionDuration(420),
  })
})

$('#zoom-in').addEventListener('click', () => {
  map.zoomIn({ duration: motionDuration(220) })
})

$('#zoom-out').addEventListener('click', () => {
  map.zoomOut({ duration: motionDuration(220) })
})

compassBtnEl.addEventListener('click', () => {
  map.easeTo({
    bearing: 0,
    duration: motionDuration(340),
  })
})

$('#overview-form').addEventListener('submit', e => {
  e.preventDefault()
  openVehicleOverview(overviewIdEl.value.trim(), { pan: true })
})

map.on('move', scheduleSpreadPins)
map.on('rotate', syncCompassUI)
map.on('dragend', () => {
  const c = map.getCenter()
  const distM = haversineMeters({ lat: c.lat, lng: c.lng }, searchCenter)
  $('#here').hidden = distM < 40
})

rowsEl.addEventListener('keydown', e => {
  const nextProp = { ArrowDown: 'nextElementSibling', ArrowUp: 'previousElementSibling' }[e.key]
  if (nextProp) {
    e.preventDefault()
    e.target[nextProp]?.focus()
  }
})

document.addEventListener('keydown', e => {
  if (
    e.key === 'Escape' &&
    activeTabId === 'tab-fleet' &&
    selectedVehicleId !== null &&
    e.target !== filterEl &&
    e.target !== overviewIdEl
  ) {
    closeVehicleCard()
  }
})

/* =========================
   Tab 2: Schedule & Release
   ========================= */
const scheduleFormEl = $('#schedule-form')
const scheduleStartEl = $('#schedule-start')
const scheduleEndEl = $('#schedule-end')
const scheduleSubmitEl = $('#schedule-submit')
const scheduleCacheEl = $('#schedule-cache')
const scheduleTimingEl = $('#schedule-timing')
const scheduleSeqEl = $('#schedule-seq')
const scheduleErrorEl = $('#schedule-error')
const scheduleTbodyEl = $('#schedule-tbody')
const scheduleStaleHintEl = $('#schedule-stale-hint')
const scheduleStaleTextEl = $('#schedule-stale-text')

let scheduleRequestCount = 0

async function loadSchedule() {
  const start = scheduleStartEl.value.trim()
  const end = scheduleEndEl.value.trim()
  const params = new URLSearchParams({ start, end })

  scheduleSubmitEl.disabled = true
  hideBanner(scheduleErrorEl)

  const res = await apiFetch(`/reports/schedule?${params.toString()}`)
  scheduleSubmitEl.disabled = false

  scheduleRequestCount += 1
  scheduleSeqEl.hidden = false
  scheduleSeqEl.textContent = `Запрос #${scheduleRequestCount} · ${formatClock()}`

  scheduleCacheEl.dataset.cache = res.cache || ''
  scheduleCacheEl.textContent = `X-Cache: ${res.cache || '—'}`
  scheduleTimingEl.textContent = `Server-Timing: ${res.timing || '—'}`

  if (!res.ok) {
    const codeLabel = res.status ? `HTTP ${res.status}` : 'Сеть'
    showBanner(scheduleErrorEl, 'error', `<span><b>${esc(codeLabel)}</b> · ${esc(res.error)}</span>`)
    return
  }

  scheduleStaleHintEl.hidden = true
  const rows = Array.isArray(res.data) ? res.data : []

  if (!rows.length) {
    scheduleTbodyEl.innerHTML =
      '<tr><td colspan="9" class="empty-cell">За выбранный период рейсов не найдено.</td></tr>'
    return
  }

  scheduleTbodyEl.innerHTML = rows
    .map(r => {
      const pct =
        r.percent_on_time === null || r.percent_on_time === undefined
          ? '—'
          : `${Number(r.percent_on_time).toFixed(1)}%`
      const pendingClass = r.pending_trips > 0 ? 'num pending-hot' : 'num'
      return `
        <tr>
          <td><span class="route-cell"><b>${esc(r.number)}</b><small>#${esc(r.route_id)}</small></span></td>
          <td class="num">${esc(r.planned_trips)}</td>
          <td class="num">${esc(r.done_trips)}</td>
          <td class="num">${esc(r.failed_trips)}</td>
          <td class="num">${esc(r.review_trips)}</td>
          <td class="${pendingClass}">${esc(r.pending_trips)}</td>
          <td class="num">${esc(r.unreleased_trips)}</td>
          <td class="num">${esc(pct)}</td>
          <td class="num">${esc(r.unreliable_points)}</td>
        </tr>
      `
    })
    .join('')
}

scheduleFormEl.addEventListener('submit', e => {
  e.preventDefault()
  loadSchedule()
})

$('#schedule-refresh-after-release').addEventListener('click', () => {
  loadSchedule()
})

const releaseFormEl = $('#release-form')
const releaseDutyIdEl = $('#release-duty-id')
const releaseActorIdEl = $('#release-actor-id')
const releaseAtTimeEl = $('#release-at-time')
const releaseSubmitEl = $('#release-submit')
const releaseResultEl = $('#release-result')

releaseFormEl.addEventListener('submit', async e => {
  e.preventDefault()

  const dutyIdRaw = releaseDutyIdEl.value.trim()
  const actorIdRaw = releaseActorIdEl.value.trim()
  const atTime = releaseAtTimeEl.value.trim()

  if (!dutyIdRaw || !actorIdRaw || !atTime) {
    showBanner(
      releaseResultEl,
      'error',
      '<span>Заполните <code>duty_id</code>, <code>actor_id</code> и <code>at_time</code>.</span>'
    )
    return
  }

  releaseSubmitEl.disabled = true
  hideBanner(releaseResultEl)

  const res = await apiFetch(`/duties/${encodeURIComponent(dutyIdRaw)}/release`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      actor_id: Number(actorIdRaw),
      at_time: atTime,
    }),
  })

  releaseSubmitEl.disabled = false

  if (!res.ok) {
    const codeLabel = res.status ? `HTTP ${res.status}` : 'Сеть'
    showBanner(releaseResultEl, 'error', `<span><b>${esc(codeLabel)}</b> · ${esc(res.error)}</span>`)
    return
  }

  showBanner(
    releaseResultEl,
    'success',
    `<span><b>HTTP ${res.status}</b> · Наряд #${esc(res.data.duty_id)} выпущен · статус <code>${esc(res.data.status)}</code></span>`
  )

  scheduleStaleTextEl.textContent = `Наряд #${res.data.duty_id} переведён в ${res.data.status} — повторите расписание, чтобы увидеть смену версии (X-Cache: MISS) и pending_trips.`
  scheduleStaleHintEl.hidden = false
})

/* =========================
   Tab 3: Inspections & Symptoms
   ========================= */
const inspFormEl = $('#inspection-form')
const inspDeviceIdEl = $('#insp-device-id')
const inspStepEl = $('#insp-step')
const inspProcedureIdEl = $('#insp-procedure-id')
const inspObservedAtEl = $('#insp-observed-at')
const inspOutcomeEl = $('#insp-outcome')
const inspSymptomIdsEl = $('#insp-symptom-ids')
const inspSubmitEl = $('#inspection-submit')
const inspResultEl = $('#inspection-result')

const symptomsFormEl = $('#symptoms-form')
const symptomsDeviceIdEl = $('#symptoms-device-id')
const symptomsSubmitEl = $('#symptoms-submit')
const symptomsClearEl = $('#symptoms-clear')
const symptomsCountEl = $('#symptoms-count')
const symptomsTimingEl = $('#symptoms-timing')
const symptomsErrorEl = $('#symptoms-error')
const symptomsTbodyEl = $('#symptoms-tbody')

function syncSymptomsInputState() {
  const isPass = inspOutcomeEl.value === 'pass'
  inspSymptomIdsEl.disabled = isPass
}

inspOutcomeEl.addEventListener('change', syncSymptomsInputState)
syncSymptomsInputState()

async function loadSymptoms() {
  const deviceRaw = symptomsDeviceIdEl.value.trim()
  const query = deviceRaw ? `?${new URLSearchParams({ deviceId: deviceRaw }).toString()}` : ''

  symptomsSubmitEl.disabled = true
  hideBanner(symptomsErrorEl)

  const res = await apiFetch(`/reports/inspection-symptoms${query}`)
  symptomsSubmitEl.disabled = false
  symptomsTimingEl.textContent = `Server-Timing: ${res.timing || '—'}`

  if (!res.ok) {
    const codeLabel = res.status ? `HTTP ${res.status}` : 'Сеть'
    showBanner(symptomsErrorEl, 'error', `<span><b>${esc(codeLabel)}</b> · ${esc(res.error)}</span>`)
    return
  }

  const rows = Array.isArray(res.data) ? res.data : []
  symptomsCountEl.textContent = `Записей: ${rows.length}`

  if (!rows.length) {
    const scope = deviceRaw ? `для прибора ${esc(deviceRaw)}` : 'по всем приборам'
    symptomsTbodyEl.innerHTML = `<tr><td colspan="3" class="empty-cell">Симптомов неисправностей ${scope} пока нет.</td></tr>`
    return
  }

  symptomsTbodyEl.innerHTML = rows
    .map(
      row => `
      <tr>
        <td><b>${esc(row.label)}</b></td>
        <td class="num"><span class="count-badge">${esc(row.count)}</span></td>
        <td class="mono">${esc(row.symptomId)}</td>
      </tr>
    `
    )
    .join('')
}

symptomsFormEl.addEventListener('submit', e => {
  e.preventDefault()
  loadSymptoms()
})

symptomsClearEl.addEventListener('click', () => {
  symptomsDeviceIdEl.value = ''
  loadSymptoms()
})

inspFormEl.addEventListener('submit', async e => {
  e.preventDefault()

  const deviceIdRaw = inspDeviceIdEl.value.trim()
  const procedureId = inspProcedureIdEl.value.trim()
  const observedAt = inspObservedAtEl.value.trim()
  const step = inspStepEl.value.trim()
  const outcome = inspOutcomeEl.value
  const symptomIds =
    outcome === 'pass'
      ? []
      : inspSymptomIdsEl.value
          .split(/[\s,;]+/)
          .map(s => s.trim())
          .filter(Boolean)

  if (!deviceIdRaw || !procedureId || !observedAt || !step) {
    showBanner(
      inspResultEl,
      'error',
      '<span>Заполните обязательные поля осмотра: <code>deviceId</code>, <code>procedureId</code>, <code>observedAt</code> и <code>step</code>.</span>'
    )
    return
  }

  inspSubmitEl.disabled = true
  hideBanner(inspResultEl)

  const payload = {
    deviceId: Number(deviceIdRaw),
    procedureId,
    observedAt,
    findings: [
      {
        step,
        outcome,
        symptomIds,
      },
    ],
  }

  const res = await apiFetch('/inspections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

  inspSubmitEl.disabled = false

  if (!res.ok) {
    const codeLabel = res.status ? `HTTP ${res.status}` : 'Сеть'
    showBanner(inspResultEl, 'error', `<span><b>${esc(codeLabel)}</b> · ${esc(res.error)}</span>`)
    return
  }

  showBanner(
    inspResultEl,
    'success',
    `<span><b>HTTP ${res.status}</b> · Осмотр сохранён · <code>id = ${esc(res.data.id)}</code></span>`
  )

  loadSymptoms()
})

/* Initial boot */
renderIcons()
sync3DButtonUI()
syncCompassUI()
updateCenterLabel()
loadNearby({ fit: false, updateCircle: true })
