import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import '@fontsource-variable/golos-text'
import {
  createIcons,
  BusFront,
  Clock,
  Search,
  LocateFixed,
  X,
  RefreshCw,
  Send,
  ClipboardCheck,
  MapPin,
  Layers,
  Plus,
  Minus,
  Compass,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Radar,
  WifiOff,
  Crosshair,
  SlidersHorizontal,
  AlertTriangle,
  UserCheck,
  CheckCircle2,
  AlertCircle,
  CalendarClock,
  Wrench,
} from 'lucide'
import {
  createFallbackStyle,
  loadRussianVectorStyle,
  createCircleGeoJSON,
  getCircleBounds,
  haversineMeters,
} from './map-style.js'
import './style.css'

maplibregl.setWorkerUrl(workerUrl)

const ICON_SET = {
  BusFront,
  Clock,
  Search,
  LocateFixed,
  X,
  RefreshCw,
  Send,
  ClipboardCheck,
  MapPin,
  Layers,
  Plus,
  Minus,
  Compass,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Radar,
  WifiOff,
  Crosshair,
  SlidersHorizontal,
  AlertTriangle,
  UserCheck,
  CheckCircle2,
  AlertCircle,
  CalendarClock,
  Wrench,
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

const ORIGIN = { lat: 55.0302, lng: 82.9204 }
const DEFAULT_3D_PITCH = 46
const DEFAULT_3D_BEARING = -12
const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const darkSchemeMedia = window.matchMedia('(prefers-color-scheme: dark)')
const mobileMedia = window.matchMedia('(max-width: 820px)')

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

function localDatetimeToNskIso(value) {
  if (!value) return ''
  return value.length === 16 ? `${value}:00+07:00` : `${value}+07:00`
}

function formatISODate(date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/* =========================
   Inspector Toggle & Silent Connection Alert
   ========================= */
const inspectorToggleEl = $('#inspector-toggle')
const connAlertEl = $('#conn-alert')
const connAlertTextEl = $('#conn-alert-text')

function setInspectorMode(enabled) {
  document.body.dataset.inspector = String(enabled)
  inspectorToggleEl.setAttribute('aria-pressed', String(enabled))
  syncInspCustomFieldsVisibility()
}

inspectorToggleEl.addEventListener('click', () => {
  const next = document.body.dataset.inspector !== 'true'
  setInspectorMode(next)
})

function setConnectionError(message) {
  if (!message) {
    connAlertEl.hidden = true
    return
  }
  connAlertTextEl.textContent = message
  connAlertEl.hidden = false
}

connAlertEl.addEventListener('click', () => {
  if (activeTabId === 'tab-fleet') loadNearby({ fit: false })
  else if (activeTabId === 'tab-schedule') loadSchedule()
  else loadSymptoms()
})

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

    if (res.status >= 500) {
      setConnectionError('Сервис временно недоступен')
    } else {
      setConnectionError(null)
    }

    if (!res.ok) {
      const fallback =
        res.status >= 500
          ? 'Сервер или хранилище временно недоступны'
          : res.statusText || 'Не удалось выполнить запрос'
      const error =
        (data && typeof data.error === 'string' && data.error) ||
        (rawText.trim() ? rawText.trim().slice(0, 180) : fallback)
      return { ok: false, status: res.status, data, error, cache, timing }
    }

    return { ok: true, status: res.status, data, error: null, cache, timing }
  } catch {
    setConnectionError('Нет связи с сервером')
    return {
      ok: false,
      status: 0,
      data: null,
      error: 'Нет соединения с сервером',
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

function formatErrorHtml(res, friendlyFallback = null) {
  const codeBadge = res.status
    ? `<code class="inspector-only">HTTP ${esc(res.status)}</code> `
    : ''
  const msg = friendlyFallback || res.error
  return `<span>${codeBadge}${esc(msg)}</span>`
}

/* =========================
   Tabs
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
const fleetMasterEl = $('#fleet-master')
const vehicleDetailEl = $('#vehicle-detail')
const rowsEl = $('#rows')
const searchEl = $('#fleet-search')
const radiusEl = $('#radius')
const fleetErrorEl = $('#fleet-error')
const tileErrorEl = $('#tile-error')
const toggle3dEl = $('#toggle-3d')
const toggle3dLabelEl = $('#toggle-3d-label')
const compassBtnEl = $('#compass-reset')

let is3DMode = true
let isDarkMap = darkSchemeMedia.matches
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
  style: createFallbackStyle(isDarkMap),
  center: [ORIGIN.lng, ORIGIN.lat],
  zoom: 14.3,
  pitch: DEFAULT_3D_PITCH,
  bearing: DEFAULT_3D_BEARING,
  minZoom: 9,
  maxZoom: 19,
  maxPitch: 60,
  attributionControl: false,
  canvasContextAttributes: { antialias: true },
})

// Separate corners so scale bar and attribution NEVER overlap
map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left')
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right')

const BUS_ICON = '<i data-lucide="bus-front" aria-hidden="true"></i>'
const CLOCK_ICON = '<i data-lucide="clock" aria-hidden="true"></i>'
const PIN_ICON = '<i data-lucide="map-pin" aria-hidden="true"></i>'
const CROSSHAIR_ICON = '<i data-lucide="crosshair" aria-hidden="true"></i>'

function syncSidebarLayout() {
  const detailOpen = selectedVehicleId !== null
  vehicleDetailEl.hidden = !detailOpen
  // Desktop: Master -> Detail transition inside sidebar (no empty white void)
  // Mobile: Master stays visible; Detail floats as a bottom sheet
  fleetMasterEl.hidden = detailOpen && !mobileMedia.matches
}

mobileMedia.addEventListener('change', syncSidebarLayout)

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
    map.addSource('search-area', { type: 'geojson', data: circleData })
  } else {
    map.getSource('search-area').setData(circleData)
  }

  if (!map.getSource('search-center')) {
    map.addSource('search-center', { type: 'geojson', data: centerData })
  } else {
    map.getSource('search-center').setData(centerData)
  }

  const accentColor = isDarkMap ? '#60a5fa' : '#0a58ca'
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
          'fill-color': accentColor,
          'fill-opacity': isDarkMap ? 0.09 : 0.055,
        },
      },
      fillBeforeId
    )
  }

  const labelBeforeId = map.getStyle()?.layers?.find(l => l.type === 'symbol')?.id

  if (!map.getLayer('search-area-line')) {
    map.addLayer(
      {
        id: 'search-area-line',
        type: 'line',
        source: 'search-area',
        paint: {
          'line-color': accentColor,
          'line-width': 2,
          'line-opacity': isDarkMap ? 0.72 : 0.68,
          'line-dasharray': [4, 3],
        },
      },
      labelBeforeId
    )
  }

  // Hollow slate target ring — visually distinct from solid blue live bus dots
  if (!map.getLayer('search-center-ring')) {
    map.addLayer({
      id: 'search-center-ring',
      type: 'circle',
      source: 'search-center',
      paint: {
        'circle-radius': 6,
        'circle-color': isDarkMap ? 'rgba(20, 27, 36, 0.9)' : 'rgba(255, 255, 255, 0.92)',
        'circle-stroke-color': isDarkMap ? '#94a3b8' : '#475569',
        'circle-stroke-width': 2.5,
      },
    })
  }
}

function fitToSearchArea({ animate = true } = {}) {
  const radiusKm = Number(radiusEl.value) || 1
  const bounds = getCircleBounds(searchCenter, radiusKm)
  map.fitBounds(bounds, {
    padding: mobileMedia.matches
      ? { top: 64, right: 64, bottom: 48, left: 40 }
      : { top: 82, right: 86, bottom: 68, left: 72 },
    pitch: is3DMode ? DEFAULT_3D_PITCH : 0,
    bearing: is3DMode ? DEFAULT_3D_BEARING : 0,
    maxZoom: 16.2,
    duration: animate && !prefersReducedMotion ? 560 : 0,
  })
}

function updateCenterLabel() {
  const isOrigin =
    Math.abs(searchCenter.lat - ORIGIN.lat) < 1e-5 &&
    Math.abs(searchCenter.lng - ORIGIN.lng) < 1e-5
  $('#home span').textContent = isOrigin ? 'Площадь Ленина' : 'К площади Ленина'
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

  const MIN_DX = 74
  const MIN_DY = 36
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
    p.el.style.setProperty('--ox', `${p.ox}px`)
    p.el.style.setProperty('--oy', `${p.oy}px`)
  }
}

function clearMapMarkers() {
  for (const entry of renderedMarkers) {
    entry.marker.remove()
  }
  renderedMarkers = []
}

function createBusMarker({ id, lat, lng, active }) {
  const el = document.createElement('div')
  el.className = `bus-marker${active ? ' is-active' : ''}`
  el.dataset.id = String(id)
  el.setAttribute('role', 'button')
  el.setAttribute('tabindex', '-1')
  el.setAttribute('aria-label', `Машина №${id}`)
  el.innerHTML = `
    <span class="bus-marker-dot" aria-hidden="true"></span>
    <span class="bus-marker-pill">${BUS_ICON}<span>${esc(id)}</span></span>
  `
  el.addEventListener('click', e => {
    e.stopPropagation()
    openVehicleOverview(id, { pan: true })
  })

  const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
    .setLngLat([lng, lat])
    .addTo(map)
  el.style.zIndex = active ? '20' : '10'

  return { id, lat, lng, el, marker }
}

function renderFleet({ fit = false, updateCircle = false } = {}) {
  const query = searchEl.value.trim()

  if (map.isStyleLoaded() && (updateCircle || fit || !map.getSource('search-area'))) {
    ensureSearchAreaLayers()
  }
  if (fit) {
    fitToSearchArea({ animate: true })
  }

  clearMapMarkers()

  const filtered = nearbyItems
    .filter(item => !query || String(item.vehicle_id).includes(query))
    .slice()
    .sort((a, b) => a.distance_km - b.distance_km)

  $('#count').textContent = String(filtered.length)
  rowsEl.innerHTML = ''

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
      <b><span class="row-icon">${BUS_ICON}</span><span>№${esc(id)}</span></b>
      <span class="row-dist">${esc(formatDistance(item.distance_km))}</span>
      <span class="age-cell ${age.old ? 'old' : ''}" data-ts="${esc(item.generated_at)}">${age.old ? CLOCK_ICON : ''}${esc(age.text)}</span>
    `
    rowsEl.append(row)

    const entry = createBusMarker({
      id,
      lat: item.latitude,
      lng: item.longitude,
      active,
    })
    renderedMarkers.push(entry)

    row.addEventListener('click', () => openVehicleOverview(id, { pan: true }))

    const setHover = on => {
      entry.el.classList.toggle('is-hover', on)
      entry.el.style.zIndex = on || active ? '25' : '10'
    }
    row.addEventListener('mouseenter', () => setHover(true))
    row.addEventListener('focus', () => setHover(true))
    row.addEventListener('mouseleave', () => setHover(false))
    row.addEventListener('blur', () => setHover(false))
  }

  // Unified search: if user entered an integer ID not in the nearby list, offer direct fleet lookup
  const numericQuery = /^\d+$/.test(query) ? Number(query) : null
  if (numericQuery && numericQuery > 0 && !renderedIds.has(numericQuery)) {
    const lookupBtn = document.createElement('button')
    lookupBtn.type = 'button'
    lookupBtn.id = 'fleet-lookup-btn'
    lookupBtn.className = 'lookup-row'
    lookupBtn.innerHTML = `
      <span>Открыть машину №${esc(numericQuery)} из всего парка</span>
      <i data-lucide="chevron-right" aria-hidden="true"></i>
    `
    lookupBtn.addEventListener('click', () => openVehicleOverview(numericQuery, { pan: true }))
    rowsEl.append(lookupBtn)
  } else if (!filtered.length) {
    const emptyMsg = nearbyItems.length
      ? 'По запросу совпадений в радиусе нет.'
      : 'В выбранном радиусе нет машин со свежим сигналом. Увеличьте радиус или сдвиньте карту.'
    rowsEl.innerHTML = `<p class="empty-list">${emptyMsg}</p>`
  }

  // Keep pin visible if an open detail card has coordinates outside the current radius
  if (
    selectedOverview &&
    selectedOverview.vehicle &&
    selectedOverview.position &&
    !renderedIds.has(selectedOverview.vehicle.id)
  ) {
    const p = selectedOverview.position
    if (Math.abs(p.latitude) <= 85) {
      renderedMarkers.push(
        createBusMarker({
          id: p.vehicle_id,
          lat: p.latitude,
          lng: p.longitude,
          active: true,
        })
      )
    }
  }

  renderIcons()
  spreadOverlappingPins()
}

function refreshRelativeAges() {
  for (const el of rowsEl.querySelectorAll('.age-cell[data-ts]')) {
    const age = getAgeInfo(el.dataset.ts)
    el.classList.toggle('old', age.old)
    el.innerHTML = `${age.old ? CLOCK_ICON : ''}${esc(age.text)}`
  }
  const cardAgeEl = vehicleDetailEl.querySelector('[data-card-ts]')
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
    showBanner(fleetErrorEl, 'error', formatErrorHtml(res))
    renderFleet({ fit, updateCircle })
    return
  }

  nearbyItems = Array.isArray(res.data) ? res.data : []
  renderFleet({ fit, updateCircle })
}

function renderDetailChrome() {
  return `
    <div class="sheet-grabber" aria-hidden="true"></div>
    <div class="detail-nav">
      <button id="detail-back" type="button" class="back-btn">
        <i data-lucide="chevron-left" aria-hidden="true"></i>
        <span>К списку рядом</span>
      </button>
      <button id="detail-close" type="button" class="detail-close" aria-label="Закрыть карточку">
        <i data-lucide="x" aria-hidden="true"></i>
      </button>
    </div>
  `
}

function bindDetailClose() {
  $('#detail-back')?.addEventListener('click', closeVehicleDetail)
  $('#detail-close')?.addEventListener('click', closeVehicleDetail)
}

async function openVehicleOverview(vehicleId, { pan = false } = {}) {
  const id = Number(vehicleId)
  if (!Number.isInteger(id) || id <= 0) return

  const seq = ++overviewSeq
  selectedVehicleId = id
  selectedOverview = null
  syncSidebarLayout()

  vehicleDetailEl.innerHTML = `
    ${renderDetailChrome()}
    <div class="detail-sub">Загрузка карточки машины №${esc(id)}…</div>
  `
  bindDetailClose()
  renderFleet({ fit: false })

  const res = await apiFetch(`/vehicles/${encodeURIComponent(id)}/overview`)
  if (seq !== overviewSeq) return

  if (!res.ok) {
    const friendly =
      res.status === 404
        ? `Машина №${id} не найдена в базе парка.`
        : res.error
    vehicleDetailEl.innerHTML = `
      ${renderDetailChrome()}
      <h2 class="detail-plate">Машина №${esc(id)}</h2>
      <div id="card-error" class="banner error" role="alert">
        ${formatErrorHtml(res, friendly)}
      </div>
    `
    bindDetailClose()
    renderIcons()
    return
  }

  const overview = res.data
  selectedOverview = overview
  const v = overview.vehicle
  const p = overview.position

  const activePill = v.active
    ? '<span class="pill ok">Активен</span>'
    : '<span class="pill muted">Снят с линии</span>'

  let positionHtml = ''
  if (p) {
    const age = getAgeInfo(p.generated_at)
    const canFocus = Math.abs(p.latitude) <= 85
    positionHtml = `
      <div class="pos-block">
        <div class="pos-top">
          <div class="pos-line">
            ${PIN_ICON}
            <span class="mono">${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}</span>
          </div>
          ${
            canFocus
              ? `<button id="card-focus-map" type="button" class="btn-ghost btn-sm">${CROSSHAIR_ICON}<span>На карте</span></button>`
              : ''
          }
        </div>
        <div class="pos-meta">
          Сигнал: ${esc(formatTimestamp(p.generated_at))} (<span data-card-ts="${esc(p.generated_at)}">${esc(age.text)}</span>)<span class="inspector-only"> · ревизия #${esc(p.revision)}</span>
        </div>
      </div>
    `
    if (pan && canFocus) {
      map.easeTo({
        center: [p.longitude, p.latitude],
        zoom: Math.max(map.getZoom(), 15.2),
        duration: prefersReducedMotion ? 0 : 420,
      })
    }
  } else {
    positionHtml = `
      <div class="pos-block missing" data-position="null">
        <div class="pos-line">
          ${CLOCK_ICON}
          <span>Нет свежей геопозиции <code class="inspector-only">position = null</code></span>
        </div>
        <div class="pos-meta">Сигнал отсутствует или старше 5 минут — машина не отображается на карте.</div>
      </div>
    `
  }

  vehicleDetailEl.innerHTML = `
    ${renderDetailChrome()}
    <div class="detail-head">
      <span class="detail-sub">${esc(transportKindLabel(v.transport_kind))} · №${esc(v.id)}</span>
      ${activePill}
    </div>
    <h2 class="detail-plate">${esc(v.registration_no)}</h2>
    ${positionHtml}
    <div class="spec-grid">
      <div class="spec-tile">Вместимость<b>${esc(v.capacity)} мест</b></div>
      <div class="spec-tile">Допуск до<b>${esc(formatDate(v.admitted_until))}</b></div>
    </div>
    <div class="detail-actions">
      <button id="detail-to-schedule" type="button" class="detail-link-btn">
        <span><i data-lucide="calendar-clock" aria-hidden="true"></i>Расписание и выпуск нарядов</span>
        <i data-lucide="chevron-right" aria-hidden="true"></i>
      </button>
      <button id="detail-to-inspection" type="button" class="detail-link-btn">
        <span><i data-lucide="wrench" aria-hidden="true"></i>Записать осмотр оборудования</span>
        <i data-lucide="chevron-right" aria-hidden="true"></i>
      </button>
    </div>
  `
  bindDetailClose()

  $('#card-focus-map')?.addEventListener('click', () => {
    if (!p) return
    map.easeTo({
      center: [p.longitude, p.latitude],
      zoom: Math.max(map.getZoom(), 16),
      duration: prefersReducedMotion ? 0 : 450,
    })
  })

  $('#detail-to-schedule')?.addEventListener('click', () => {
    activateTab('tab-schedule', { focus: true })
  })

  $('#detail-to-inspection')?.addEventListener('click', () => {
    activateTab('tab-inspections', { focus: true })
    $('#insp-device-id')?.focus()
  })

  renderFleet({ fit: false })
}

function closeVehicleDetail() {
  const prevId = selectedVehicleId
  selectedVehicleId = null
  selectedOverview = null
  syncSidebarLayout()
  vehicleDetailEl.innerHTML = ''
  renderFleet({ fit: false })
  if (prevId !== null) {
    rowsEl.querySelector(`[data-id="${prevId}"]`)?.focus()
  }
}

function moveCenter(latLng) {
  searchCenter = { lat: latLng.lat, lng: latLng.lng }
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
searchEl.addEventListener('input', () => renderFleet({ fit: false }))

$('#fleet-search-form').addEventListener('submit', e => {
  e.preventDefault()
  const q = searchEl.value.trim()
  if (/^\d+$/.test(q) && Number(q) > 0) {
    openVehicleOverview(Number(q), { pan: true })
  }
})

toggle3dEl.addEventListener('click', () => {
  is3DMode = !is3DMode
  sync3DButtonUI()
  sync3DLayerVisibility()
  map.easeTo({
    pitch: is3DMode ? DEFAULT_3D_PITCH : 0,
    bearing: is3DMode ? DEFAULT_3D_BEARING : 0,
    duration: prefersReducedMotion ? 0 : 420,
  })
})

$('#zoom-in').addEventListener('click', () => {
  map.zoomIn({ duration: prefersReducedMotion ? 0 : 220 })
})

$('#zoom-out').addEventListener('click', () => {
  map.zoomOut({ duration: prefersReducedMotion ? 0 : 220 })
})

compassBtnEl.addEventListener('click', () => {
  map.easeTo({
    bearing: 0,
    pitch: is3DMode ? DEFAULT_3D_PITCH : 0,
    duration: prefersReducedMotion ? 0 : 320,
  })
})

map.on('move', spreadOverlappingPins)
map.on('zoom', spreadOverlappingPins)
map.on('pitch', spreadOverlappingPins)
map.on('rotate', () => {
  syncCompassUI()
  spreadOverlappingPins()
})
map.on('moveend', () => {
  syncCompassUI()
  spreadOverlappingPins()
  const c = map.getCenter()
  const dist = haversineMeters({ lat: c.lat, lng: c.lng }, searchCenter)
  $('#here').hidden = dist < 60
})

map.on('error', e => {
  const status = e?.error?.status
  if (status === 0 || (status && status >= 400)) {
    vectorTileErrors += 1
    if (vectorTileErrors >= 3) {
      tileErrorEl.hidden = false
    }
  }
})

map.on('style.load', () => {
  ensureSearchAreaLayers()
  sync3DLayerVisibility()
  spreadOverlappingPins()
})

async function applyVectorStyle({ fitInitial = false } = {}) {
  const { style, offline } = await loadRussianVectorStyle({ isDark: isDarkMap })
  tileErrorEl.hidden = !offline
  map.setStyle(style)
  if (fitInitial) {
    map.once('style.load', () => {
      fitToSearchArea({ animate: false })
      spreadOverlappingPins()
    })
  }
}

darkSchemeMedia.addEventListener('change', e => {
  isDarkMap = e.matches
  applyVectorStyle({ fitInitial: false })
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
    e.target !== searchEl
  ) {
    closeVehicleDetail()
  }
})

/* =========================
   Tab 2: Schedule & Duty Release
   ========================= */
const scheduleFormEl = $('#schedule-form')
const scheduleStartDateEl = $('#schedule-start-date')
const scheduleEndDateEl = $('#schedule-end-date')
const scheduleStartEl = $('#schedule-start')
const scheduleEndEl = $('#schedule-end')
const scheduleSubmitEl = $('#schedule-submit')
const scheduleCacheEl = $('#schedule-cache')
const scheduleTimingEl = $('#schedule-timing')
const scheduleSeqEl = $('#schedule-seq')
const scheduleErrorEl = $('#schedule-error')
const scheduleTbodyEl = $('#schedule-tbody')
const scheduleMobileCardsEl = $('#schedule-mobile-cards')
const scheduleStaleHintEl = $('#schedule-stale-hint')
const scheduleStaleTextEl = $('#schedule-stale-text')
const presetButtons = Array.from(document.querySelectorAll('.preset-chip'))

let scheduleRequestCount = 0

function syncDatesToIso() {
  if (scheduleStartDateEl.value) {
    scheduleStartEl.value = `${scheduleStartDateEl.value}T00:00:00Z`
  }
  if (scheduleEndDateEl.value) {
    scheduleEndEl.value = `${scheduleEndDateEl.value}T00:00:00Z`
  }
}

scheduleStartDateEl.addEventListener('change', () => {
  syncDatesToIso()
  presetButtons.forEach(b => b.setAttribute('aria-pressed', 'false'))
})

scheduleEndDateEl.addEventListener('change', () => {
  syncDatesToIso()
  presetButtons.forEach(b => b.setAttribute('aria-pressed', 'false'))
})

for (const btn of presetButtons) {
  btn.addEventListener('click', () => {
    presetButtons.forEach(b => b.setAttribute('aria-pressed', String(b === btn)))
    const preset = btn.dataset.preset
    if (preset === 'demo') {
      scheduleStartDateEl.value = '2026-09-22'
      scheduleEndDateEl.value = '2026-09-23'
    } else if (preset === 'today') {
      const today = new Date()
      const tomorrow = new Date(today)
      tomorrow.setDate(today.getDate() + 1)
      scheduleStartDateEl.value = formatISODate(today)
      scheduleEndDateEl.value = formatISODate(tomorrow)
    } else if (preset === 'week') {
      const start = new Date('2026-09-22T00:00:00Z')
      const end = new Date('2026-09-29T00:00:00Z')
      scheduleStartDateEl.value = formatISODate(start)
      scheduleEndDateEl.value = formatISODate(end)
    }
    syncDatesToIso()
    loadSchedule()
  })
}

function updateScheduleKpis(rows) {
  const totals = rows.reduce(
    (acc, r) => {
      acc.planned += Number(r.planned_trips || 0)
      acc.pending += Number(r.pending_trips || 0)
      acc.unreleased += Number(r.unreleased_trips || 0)
      acc.done += Number(r.done_trips || 0)
      if (r.percent_on_time !== null && r.percent_on_time !== undefined) {
        acc.pctSum += Number(r.percent_on_time)
        acc.pctCount += 1
      }
      return acc
    },
    { planned: 0, pending: 0, unreleased: 0, done: 0, pctSum: 0, pctCount: 0 }
  )

  $('#kpi-planned').textContent = String(totals.planned)
  $('#kpi-pending').textContent = String(totals.pending)
  $('#kpi-unreleased').textContent = String(totals.unreleased)
  $('#kpi-done').textContent = totals.pctCount
    ? `${totals.done} · ${(totals.pctSum / totals.pctCount).toFixed(0)}%`
    : `${totals.done}`
}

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
    showBanner(scheduleErrorEl, 'error', formatErrorHtml(res))
    return
  }

  scheduleStaleHintEl.hidden = true
  const rows = Array.isArray(res.data) ? res.data : []
  updateScheduleKpis(rows)

  if (!rows.length) {
    scheduleTbodyEl.innerHTML =
      '<tr><td colspan="9" class="empty-cell">За выбранный период рейсов нет.</td></tr>'
    scheduleMobileCardsEl.innerHTML =
      '<div class="route-card empty-cell">За выбранный период рейсов нет.</div>'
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
          <td><span class="route-cell"><b>${esc(r.number)}</b><small class="inspector-only">#${esc(r.route_id)}</small></span></td>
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

  scheduleMobileCardsEl.innerHTML = rows
    .map(r => {
      const pct =
        r.percent_on_time === null || r.percent_on_time === undefined
          ? '—'
          : `${Number(r.percent_on_time).toFixed(1)}%`
      return `
        <div class="route-card">
          <div class="route-card-head">
            <b>Маршрут ${esc(r.number)}</b>
            <span class="detail-sub">Вовремя: ${esc(pct)}</span>
          </div>
          <div class="route-card-grid">
            <div class="route-metric">План<b>${esc(r.planned_trips)}</b></div>
            <div class="route-metric ${r.pending_trips > 0 ? 'hot' : ''}">Ожидают<b>${esc(r.pending_trips)}</b></div>
            <div class="route-metric">Не выпущено<b>${esc(r.unreleased_trips)}</b></div>
            <div class="route-metric">Выполнено<b>${esc(r.done_trips)}</b></div>
            <div class="route-metric">Срывы<b>${esc(r.failed_trips)}</b></div>
            <div class="route-metric">Проверка<b>${esc(r.review_trips)}</b></div>
          </div>
        </div>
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

/* Duty Release */
const releaseFormEl = $('#release-form')
const releaseDutySelectEl = $('#release-duty-select')
const releaseCustomDutyWrapEl = $('#release-custom-duty-wrap')
const releaseDutyIdEl = $('#release-duty-id')
const releaseTimeLocalEl = $('#release-time-local')
const releaseActorIdEl = $('#release-actor-id')
const releaseAtTimeEl = $('#release-at-time')
const releaseSubmitEl = $('#release-submit')
const releaseResultEl = $('#release-result')
const actorLabelEl = $('#actor-label')

releaseDutySelectEl.addEventListener('change', () => {
  const isCustom = releaseDutySelectEl.value === 'custom'
  releaseCustomDutyWrapEl.hidden = !isCustom
  if (!isCustom) {
    releaseDutyIdEl.value = releaseDutySelectEl.value
  }
})

releaseTimeLocalEl.addEventListener('change', () => {
  if (releaseTimeLocalEl.value) {
    releaseAtTimeEl.value = localDatetimeToNskIso(releaseTimeLocalEl.value)
  }
})

releaseActorIdEl.addEventListener('input', () => {
  actorLabelEl.textContent = `Диспетчер #${releaseActorIdEl.value || '—'}`
})

releaseFormEl.addEventListener('submit', async e => {
  e.preventDefault()

  const dutyIdRaw =
    releaseDutySelectEl.value === 'custom'
      ? releaseDutyIdEl.value.trim()
      : releaseDutySelectEl.value
  const actorIdRaw = releaseActorIdEl.value.trim()
  const atTime = releaseAtTimeEl.value.trim()

  if (!dutyIdRaw || !actorIdRaw || !atTime) {
    showBanner(releaseResultEl, 'error', '<span>Укажите номер наряда и время выпуска.</span>')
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
    const friendly =
      res.status === 409
        ? `Наряд #${dutyIdRaw} уже выпущен на линию или не готов к выходу.`
        : res.status === 404
          ? `Наряд #${dutyIdRaw} не найден.`
          : res.status === 403
            ? 'У выбранного сотрудника нет прав диспетчера.'
            : res.error
    showBanner(releaseResultEl, 'error', formatErrorHtml(res, friendly))
    return
  }

  showBanner(
    releaseResultEl,
    'success',
    `<span><code class="inspector-only">HTTP ${res.status} · ${esc(res.data.status)}</code> Наряд #${esc(res.data.duty_id)} выпущен на линию.</span>`
  )

  scheduleStaleTextEl.innerHTML = `Наряд #${esc(res.data.duty_id)} переведён на линию — обновите сводку расписания<span class="inspector-only"> (X-Cache перейдёт в MISS)</span>.`
  scheduleStaleHintEl.hidden = false
})

/* =========================
   Tab 3: Inspections & Symptoms
   ========================= */
const inspFormEl = $('#inspection-form')
const inspDeviceIdEl = $('#insp-device-id')
const inspTimeLocalEl = $('#insp-time-local')
const inspProcedureSelectEl = $('#insp-procedure-select')
const inspCustomFieldsEl = $('#insp-custom-fields')
const inspProcedureIdEl = $('#insp-procedure-id')
const inspStepEl = $('#insp-step')
const inspObservedAtEl = $('#insp-observed-at')
const inspSymptomsGroupEl = $('#insp-symptoms-group')
const inspSymptomIdsEl = $('#insp-symptom-ids')
const symptomNoResponseEl = $('#symptom-no-response')
const inspSubmitEl = $('#inspection-submit')
const inspResultEl = $('#inspection-result')
const outcomeButtons = Array.from(document.querySelectorAll('.seg-option[data-outcome]'))

const symptomsFormEl = $('#symptoms-form')
const symptomsDeviceIdEl = $('#symptoms-device-id')
const symptomsSubmitEl = $('#symptoms-submit')
const symptomsClearEl = $('#symptoms-clear')
const symptomsCountEl = $('#symptoms-count')
const symptomsTimingEl = $('#symptoms-timing')
const symptomsErrorEl = $('#symptoms-error')
const symptomsTbodyEl = $('#symptoms-tbody')

let currentOutcome = 'fault'

function syncInspCustomFieldsVisibility() {
  const isCustomProc = inspProcedureSelectEl.value === 'custom'
  const isInspector = document.body.dataset.inspector === 'true'
  inspCustomFieldsEl.hidden = !(isCustomProc || isInspector)
}

function setOutcome(outcome) {
  currentOutcome = outcome
  for (const btn of outcomeButtons) {
    btn.setAttribute('aria-checked', String(btn.dataset.outcome === outcome))
  }
  inspSymptomsGroupEl.hidden = outcome !== 'fault'
}

for (const btn of outcomeButtons) {
  btn.addEventListener('click', () => setOutcome(btn.dataset.outcome))
}

inspProcedureSelectEl.addEventListener('change', () => {
  if (inspProcedureSelectEl.value !== 'custom') {
    const [procId, step] = inspProcedureSelectEl.value.split('|')
    inspProcedureIdEl.value = procId
    inspStepEl.value = step
  }
  syncInspCustomFieldsVisibility()
})

inspTimeLocalEl.addEventListener('change', () => {
  if (inspTimeLocalEl.value) {
    inspObservedAtEl.value = localDatetimeToNskIso(inspTimeLocalEl.value)
  }
})

symptomNoResponseEl.addEventListener('change', () => {
  inspSymptomIdsEl.value = symptomNoResponseEl.checked ? symptomNoResponseEl.value : ''
})

async function loadSymptoms() {
  const deviceRaw = symptomsDeviceIdEl.value.trim()
  const query = deviceRaw ? `?${new URLSearchParams({ deviceId: deviceRaw }).toString()}` : ''

  symptomsSubmitEl.disabled = true
  hideBanner(symptomsErrorEl)

  const res = await apiFetch(`/reports/inspection-symptoms${query}`)
  symptomsSubmitEl.disabled = false
  symptomsTimingEl.textContent = `Server-Timing: ${res.timing || '—'}`

  if (!res.ok) {
    showBanner(symptomsErrorEl, 'error', formatErrorHtml(res))
    return
  }

  const rows = Array.isArray(res.data) ? res.data : []
  symptomsCountEl.textContent = `Видов: ${rows.length}`

  if (!rows.length) {
    const scope = deviceRaw ? `по прибору №${esc(deviceRaw)}` : 'по парку'
    symptomsTbodyEl.innerHTML = `<tr><td colspan="3" class="empty-cell">Неисправностей ${scope} пока не зафиксировано.</td></tr>`
    return
  }

  const maxCount = Math.max(1, ...rows.map(r => Number(r.count || 0)))

  symptomsTbodyEl.innerHTML = rows
    .map(row => {
      const count = Number(row.count || 0)
      const pct = Math.max(8, Math.round((count / maxCount) * 100))
      return `
        <tr>
          <td><b>${esc(row.label)}</b></td>
          <td class="num">
            <span class="symptom-bar-cell">
              <span class="symptom-bar" aria-hidden="true"><span style="width:${pct}%"></span></span>
              <b>${esc(count)}</b>
            </span>
          </td>
          <td class="mono inspector-col">${esc(row.symptomId)}</td>
        </tr>
      `
    })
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
  const outcome = currentOutcome

  let symptomIds = []
  if (outcome === 'fault') {
    const rawIds = inspSymptomIdsEl.value
      .split(/[\s,;]+/)
      .map(s => s.trim())
      .filter(Boolean)
    symptomIds = rawIds.length ? rawIds : symptomNoResponseEl.checked ? [symptomNoResponseEl.value] : []
  }

  if (!deviceIdRaw || !procedureId || !observedAt || !step) {
    showBanner(inspResultEl, 'error', '<span>Заполните номер прибора, регламент и время осмотра.</span>')
    return
  }

  if (outcome === 'fault' && !symptomIds.length) {
    showBanner(inspResultEl, 'error', '<span>Отметьте хотя бы один симптом неисправности.</span>')
    return
  }

  inspSubmitEl.disabled = true
  hideBanner(inspResultEl)

  const payload = {
    deviceId: Number(deviceIdRaw),
    procedureId,
    observedAt,
    findings: [{ step, outcome, symptomIds }],
  }

  const res = await apiFetch('/inspections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

  inspSubmitEl.disabled = false

  if (!res.ok) {
    showBanner(inspResultEl, 'error', formatErrorHtml(res))
    return
  }

  showBanner(
    inspResultEl,
    'success',
    `<span><code class="inspector-only">HTTP ${res.status} · id = ${esc(res.data.id)}</code> Осмотр прибора №${esc(deviceIdRaw)} сохранён.</span>`
  )

  loadSymptoms()
})

/* =========================
   Initial Boot
   ========================= */
renderIcons()
sync3DButtonUI()
syncCompassUI()
syncSidebarLayout()
syncInspCustomFieldsVisibility()
updateCenterLabel()
applyVectorStyle({ fitInitial: true })
loadNearby({ fit: false, updateCircle: true })
