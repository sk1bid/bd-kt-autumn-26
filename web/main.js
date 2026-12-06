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
  Navigation2,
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
  ScrollText,
  Gauge,
  Signpost,
  Info,
} from 'lucide'
import {
  createFallbackStyle,
  loadRussianVectorStyle,
  createCircleGeoJSON,
  getCircleBounds,
} from './map-style.js'
import {
  TELEPORT_DIST_M,
  esc,
  pluralRu,
  normalizeStopName,
  haversineMeters,
  shortestAngleDeltaDeg,
  unwrapAngleDeg,
  classifyTelemetryLag,
  getAdmissionWarning,
  buildRouteCumDist,
  findNearestStop,
  estimateRouteHeadingDeg,
  computeNextTelemetry,
  buildMotionPath,
  samplePathAt,
  computeStopEtaForVehicles,
} from './telemetry-engine.js'
import './style.css'

maplibregl.setWorkerUrl(workerUrl)

const ICON_SET = {
  BusFront,
  Clock,
  Search,
  LocateFixed,
  Navigation2,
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
  ScrollText,
  Gauge,
  Signpost,
  Info,
}

const renderIcons = () => createIcons({ icons: ICON_SET })
const $ = selector => document.querySelector(selector)

const ORIGIN = { lat: 55.0302, lng: 82.9204 }
const DEFAULT_3D_PITCH = 46
const DEFAULT_3D_BEARING = -12
const LIVE_POLL_MS = 3000
const MARKER_ANIM_MS = 2800
const SHIFT_LOG_STORAGE_KEY = 'nsk-dispatch-shift-log-v1'
const MAX_SHIFT_LOG_ENTRIES = 50
const MAX_VISIBLE_TOASTS = 3

const reducedMotionMedia = window.matchMedia('(prefers-reduced-motion: reduce)')
let prefersReducedMotion = reducedMotionMedia.matches
reducedMotionMedia.addEventListener('change', e => {
  prefersReducedMotion = e.matches
})

const darkSchemeMedia = window.matchMedia('(prefers-color-scheme: dark)')
const mobileMedia = window.matchMedia('(max-width: 820px)')

const KIND_LABELS = {
  bus: 'Автобус',
  trolleybus: 'Троллейбус',
  tram: 'Трамвай',
}

const KIND_PLURAL_LABELS = {
  bus: 'Автобусы',
  trolleybus: 'Троллейбусы',
  tram: 'Трамваи',
}

// Strict Yandex Maps transport palette
const KIND_META = {
  bus: { color: '#26b52c', textVar: 'var(--ym-bus-text)' },
  trolleybus: { color: '#1d91f2', textVar: 'var(--ym-trolley-text)' },
  tram: { color: '#ee3f2f', textVar: 'var(--ym-tram-text)' },
}

const TAB_TO_PARAM = {
  'tab-fleet': 'fleet',
  'tab-schedule': 'schedule',
  'tab-inspections': 'inspections',
}

const PARAM_TO_TAB = {
  fleet: 'tab-fleet',
  schedule: 'tab-schedule',
  inspections: 'tab-inspections',
}

function transportKindLabel(kind) {
  return KIND_LABELS[kind] || kind || 'Транспорт'
}

function getKindColor(kind) {
  return KIND_META[kind]?.color || KIND_META.bus.color
}

function getKindTextVar(kind) {
  return KIND_META[kind]?.textVar || KIND_META.bus.textVar
}

/* =========================
   Yandex Maps 1:1 Transport Inline SVGs (Bus, Trolleybus, Tram, Heading Beak)
   ========================= */
const SVG_BUS =
  '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.2 2h7.6C13 2 14 3 14 4.2v6.6c0 .8-.5 1.4-1.2 1.6v1.1a.7.7 0 0 1-1.4 0v-.9H4.6v.9a.7.7 0 0 1-1.4 0v-1.1C2.5 12.2 2 11.6 2 10.8V4.2C2 3 3 2 4.2 2Zm-.6 2.6v3.7h8.8V4.6H3.6Zm1.3 6.1a.95.95 0 1 0 0-1.9.95.95 0 0 0 0 1.9Zm6.2 0a.95.95 0 1 0 0-1.9.95.95 0 0 0 0 1.9Z"/></svg>'

const SVG_TROLLEYBUS =
  '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5.1.8a.6.6 0 0 1 .78.34L6.8 3.2h2.4l.92-2.06a.6.6 0 1 1 1.1.48L10.5 3.2h1.2C12.9 3.2 13.8 4.1 13.8 5.3v5.7c0 .7-.4 1.3-1.1 1.5v1a.65.65 0 0 1-1.3 0v-.8H4.6v.8a.65.65 0 0 1-1.3 0v-1c-.7-.2-1.1-.8-1.1-1.5V5.3c0-1.2.9-2.1 2.1-2.1h1.2L4.78 1.62A.6.6 0 0 1 5.1.8Zm-1.4 4.5v3.4h8.6V5.3H3.7Zm1.3 5.7a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Zm6 0a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Z"/></svg>'

const SVG_TRAM =
  '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5.4 1.1h5.2a.55.55 0 1 1 0 1.1H8.9l.8 1.2h1.6c1.2 0 2.1.9 2.1 2.1v5.1c0 .9-.6 1.7-1.4 2l1 1.3a.6.6 0 0 1-.95.74L10.9 13.2H5.1l-1.15 1.44a.6.6 0 1 1-.95-.74l1-1.3c-.8-.3-1.4-1.1-1.4-2V5.5c0-1.2.9-2.1 2.1-2.1h1.6l.8-1.2H5.4a.55.55 0 1 1 0-1.1Zm1.9 2.3h1.4l-.7-.95-.7.95ZM4.1 5.4v3.4h7.8V5.4H4.1Zm1.3 5.6a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Zm5.2 0a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Z"/></svg>'

const SVG_YM_BEAK =
  '<svg viewBox="0 0 36 36" aria-hidden="true"><path d="M18 1.5L23.2 9.4H12.8L18 1.5Z" fill="var(--kind-color, #26b52c)" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/></svg>'

const INLINE_CLOCK_SVG =
  '<svg class="lucide" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'

function getKindSvg(kind) {
  if (kind === 'trolleybus') return SVG_TROLLEYBUS
  if (kind === 'tram') return SVG_TRAM
  return SVG_BUS
}

function formatClock(date = new Date()) {
  return date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function formatShortTime(date = new Date()) {
  return date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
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

function formatMeters(meters) {
  const m = Math.round(Number(meters))
  if (!Number.isFinite(m)) return '—'
  if (m < 1000) return `${m} м`
  return `${(m / 1000).toFixed(1)} км`
}

function getAgeInfo(generatedAt) {
  return classifyTelemetryLag(generatedAt)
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
   Toasts & Shift Activity Log
   ========================= */
const toastContainerEl = $('#toast-container')
const shiftLogToggleEl = $('#shift-log-toggle')
const shiftLogCountEl = $('#shift-log-count')
const shiftLogPopoverEl = $('#shift-log-popover')
const shiftLogListEl = $('#shift-log-list')
const shiftLogClearEl = $('#shift-log-clear')
const shiftLogCloseEl = $('#shift-log-close')

let shiftLogEntries = []
let lastDedupeKey = null

function loadShiftLogFromSession() {
  try {
    const raw = sessionStorage.getItem(SHIFT_LOG_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      shiftLogEntries = parsed.slice(0, MAX_SHIFT_LOG_ENTRIES)
    }
  } catch {
    shiftLogEntries = []
  }
}

function saveShiftLogToSession() {
  try {
    sessionStorage.setItem(SHIFT_LOG_STORAGE_KEY, JSON.stringify(shiftLogEntries))
  } catch {
    // Ignore storage quota errors
  }
}

function renderShiftLog() {
  const count = shiftLogEntries.length
  shiftLogCountEl.textContent = String(count)
  shiftLogCountEl.hidden = count === 0
  shiftLogClearEl.hidden = count === 0

  if (!count) {
    shiftLogListEl.innerHTML =
      '<p class="log-empty">Событий в текущей смене пока нет. Действия с нарядами, осмотрами и машинами появятся здесь.</p>'
    return
  }

  shiftLogListEl.innerHTML = shiftLogEntries
    .map(
      entry => `
      <div class="log-entry" data-tone="${esc(entry.tone || 'info')}">
        <span class="log-dot" aria-hidden="true"></span>
        <span class="log-time">${esc(entry.time)}</span>
        <span class="log-msg">${esc(entry.message)}</span>
      </div>
    `
    )
    .join('')
}

function addShiftLog(message, { tone = 'info', dedupeKey = null } = {}) {
  if (dedupeKey && dedupeKey === lastDedupeKey && shiftLogEntries.length > 0) {
    return
  }
  lastDedupeKey = dedupeKey
  shiftLogEntries.unshift({
    time: formatShortTime(),
    message,
    tone,
  })
  if (shiftLogEntries.length > MAX_SHIFT_LOG_ENTRIES) {
    shiftLogEntries.length = MAX_SHIFT_LOG_ENTRIES
  }
  saveShiftLogToSession()
  renderShiftLog()
}

function setShiftLogOpen(open) {
  shiftLogPopoverEl.hidden = !open
  shiftLogToggleEl.setAttribute('aria-expanded', String(open))
}

shiftLogToggleEl.addEventListener('click', e => {
  e.stopPropagation()
  setShiftLogOpen(shiftLogPopoverEl.hidden)
})

shiftLogCloseEl.addEventListener('click', () => setShiftLogOpen(false))

shiftLogClearEl.addEventListener('click', () => {
  shiftLogEntries = []
  lastDedupeKey = null
  saveShiftLogToSession()
  renderShiftLog()
})

document.addEventListener('click', e => {
  if (
    !shiftLogPopoverEl.hidden &&
    !shiftLogPopoverEl.contains(e.target) &&
    !shiftLogToggleEl.contains(e.target)
  ) {
    setShiftLogOpen(false)
  }
})

function showToast({ title, detail = '', tone = 'info', durationMs = 3500 }) {
  if (!toastContainerEl || !title) return

  const iconName =
    tone === 'success'
      ? 'check-circle-2'
      : tone === 'error'
        ? 'alert-circle'
        : tone === 'warning'
          ? 'alert-triangle'
          : 'info'

  const toastEl = document.createElement('div')
  toastEl.className = 'toast'
  toastEl.dataset.tone = tone
  toastEl.setAttribute('role', tone === 'error' ? 'alert' : 'status')
  toastEl.innerHTML = `
    <span class="toast-icon" aria-hidden="true"><i data-lucide="${iconName}"></i></span>
    <div class="toast-body">
      <div class="toast-title">${esc(title)}</div>
      ${detail ? `<div class="toast-detail">${esc(detail)}</div>` : ''}
    </div>
    <button type="button" class="toast-close" aria-label="Скрыть уведомление">
      <i data-lucide="x" aria-hidden="true"></i>
    </button>
  `

  while (toastContainerEl.children.length >= MAX_VISIBLE_TOASTS) {
    toastContainerEl.firstElementChild?.remove()
  }

  toastContainerEl.append(toastEl)
  renderIcons()

  let dismissed = false
  let timer = null

  const dismiss = () => {
    if (dismissed) return
    dismissed = true
    clearTimeout(timer)
    toastEl.classList.add('is-leaving')
    setTimeout(() => toastEl.remove(), prefersReducedMotion ? 10 : 190)
  }

  const startTimer = () => {
    clearTimeout(timer)
    timer = setTimeout(dismiss, durationMs)
  }

  toastEl.querySelector('.toast-close')?.addEventListener('click', dismiss)
  toastEl.addEventListener('mouseenter', () => clearTimeout(timer))
  toastEl.addEventListener('mouseleave', startTimer)

  startTimer()
}

/* =========================
   URL State Sync
   ========================= */
let isBooting = true

function syncUrlState() {
  if (isBooting) return
  const params = new URLSearchParams()
  params.set('tab', TAB_TO_PARAM[activeTabId] || 'fleet')
  params.set('radius', radiusEl.value || '2')
  if (selectedKind) {
    params.set('kind', selectedKind)
  }
  if (selectedRouteId) {
    params.set('route', selectedRouteId)
  }
  if (selectedVehicleId !== null && selectedOverview !== null) {
    params.set('vehicle', String(selectedVehicleId))
  }
  if (document.body.dataset.inspector === 'true') {
    params.set('inspector', '1')
  }
  const nextQuery = params.toString()
  const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`
  window.history.replaceState(null, '', nextUrl)
}

/* =========================
   Inspector Toggle & Connection Alert
   ========================= */
const inspectorToggleEl = $('#inspector-toggle')
const connAlertEl = $('#conn-alert')
const connAlertTextEl = $('#conn-alert-text')
let wasConnectionLost = false

function setInspectorMode(enabled) {
  document.body.dataset.inspector = String(enabled)
  inspectorToggleEl.setAttribute('aria-pressed', String(enabled))
  syncInspCustomFieldsVisibility()
  syncUrlState()
}

inspectorToggleEl.addEventListener('click', () => {
  const next = document.body.dataset.inspector !== 'true'
  setInspectorMode(next)
})

function setConnectionError(message) {
  if (!message) {
    connAlertEl.hidden = true
    if (wasConnectionLost) {
      wasConnectionLost = false
      showToast({
        title: 'Связь с сервером восстановлена',
        tone: 'success',
      })
      addShiftLog('Связь с сервером восстановлена', { tone: 'success' })
    }
    return
  }
  connAlertTextEl.textContent = message
  connAlertEl.hidden = false
  if (!wasConnectionLost) {
    wasConnectionLost = true
    showToast({
      title: message,
      detail: 'Проверьте доступность сервера API',
      tone: 'error',
    })
    addShiftLog(`Сетевая ошибка: ${message}`, { tone: 'error', dedupeKey: 'conn-lost' })
  }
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

  syncUrlState()

  if (tabId === 'tab-fleet') {
    requestAnimationFrame(() => {
      map.resize()
      spreadOverlappingPins()
    })
    if (liveEnabled && !isBooting) {
      loadNearby({ fit: false, silent: true })
    }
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
   Tab 1: ЦУГАЭТ Routes Dataset, MapLibre GL 2D/3D Map, Live Fleet & Stop Board
   ========================= */
const fleetMasterEl = $('#fleet-master')
const vehicleDetailEl = $('#vehicle-detail')
const fleetCaptionsEl = $('#fleet-master .captions')
const rowsEl = $('#rows')
const searchEl = $('#fleet-search')
const kindFiltersEl = $('#kind-filters')
const routeFiltersEl = $('#route-filters')
const radiusEl = $('#radius')
const fleetErrorEl = $('#fleet-error')
const tileErrorEl = $('#tile-error')
const toggle3dEl = $('#toggle-3d')
const toggle3dLabelEl = $('#toggle-3d-label')
const compassBtnEl = $('#compass-reset')
const liveToggleEl = $('#live-toggle')
const liveToggleLabelEl = $('#live-toggle-label')
const stopBoardEl = $('#stop-board')

let is3DMode = true
let isDarkMap = darkSchemeMedia.matches
let styleReady = false // Reliable MapLibre style-loaded flag (never blocked by pending tiles)
let searchCenter = { ...ORIGIN }
let nearbyItems = []
let selectedVehicleId = null
let selectedOverview = null
let selectedKind = null // null | 'bus' | 'trolleybus' | 'tram'
let selectedRouteId = null
let selectedStop = null // { name, lat, lng, id }
let nearbySeq = 0
let overviewSeq = 0
let vectorTileErrors = 0

// Novosibirsk ЦУГАЭТ routes dataset
let routesList = []
const routesById = new Map()
const routeCumDistById = new Map() // Map<routeId, { cumDistM, totalDistM }>
const vehicleMetaById = new Map()
let uniqueStops = [] // Deduplicated index of real stops for instant search

// Live mode, persistent markers & telemetry history
let liveEnabled = true
let isLivePollInFlight = false
const vehicleMarkers = new Map() // Map<vehicleId, MarkerEntry>
const vehicleTelemetry = new Map() // Map<vehicleId, TelemetryEntry>
const animatingMarkers = new Set()
let markerAnimRaf = null

function getRouteColor(route) {
  if (!route) return KIND_META.bus.color
  return getKindColor(route.kind)
}

function getRouteRefLabel(route) {
  if (!route) return ''
  return String(route.ref)
}

function getRouteFullTitle(route) {
  if (!route) return ''
  const kindPrefix = transportKindLabel(route.kind)
  if (route.name?.startsWith(kindPrefix)) {
    return route.name
  }
  return `${kindPrefix} №${route.ref}${route.name ? ` · ${route.name}` : ''}`
}

function getRouteSubtitle(route) {
  if (!route) return ''
  return route.endpoints || route.subtitle || ''
}

function getRouteForVehicle(vehicleId) {
  const meta = vehicleMetaById.get(Number(vehicleId))
  if (!meta?.route_id) return null
  return routesById.get(meta.route_id) || null
}

function getVehicleKind(vehicleId) {
  const route = getRouteForVehicle(vehicleId)
  if (route?.kind) return route.kind
  const meta = vehicleMetaById.get(Number(vehicleId))
  if (meta?.kind) return meta.kind
  return 'bus'
}

function getActiveHighlightedRoute() {
  if (selectedVehicleId !== null) {
    const vehRoute = getRouteForVehicle(selectedVehicleId)
    if (vehRoute) return vehRoute
  }
  if (selectedRouteId) {
    return routesById.get(selectedRouteId) || null
  }
  return null
}

function buildUniqueStopsIndex() {
  const clusters = []
  for (const route of routesList) {
    if (!Array.isArray(route.stops)) continue
    for (const stop of route.stops) {
      const norm = normalizeStopName(stop.name)
      if (!norm) continue
      let match = null
      for (const c of clusters) {
        if (
          c.norm === norm &&
          haversineMeters({ lat: c.lat, lng: c.lng }, { lat: stop.lat, lng: stop.lng }) <= 260
        ) {
          match = c
          break
        }
      }
      if (match) {
        match.routeIds.add(route.id)
      } else {
        clusters.push({
          id: stop.id || `${route.id}-${stop.coord_index}`,
          name: stop.name,
          norm,
          lat: stop.lat,
          lng: stop.lng,
          routeIds: new Set([route.id]),
        })
      }
    }
  }
  uniqueStops = clusters.map(c => ({
    ...c,
    routeIds: Array.from(c.routeIds),
  }))
}

function renderKindFilters() {
  if (!routesList.length) {
    kindFiltersEl.hidden = true
    kindFiltersEl.innerHTML = ''
    return
  }

  const kindsPresent = ['bus', 'trolleybus', 'tram'].filter(k =>
    routesList.some(r => r.kind === k)
  )

  kindFiltersEl.hidden = false
  const chips = [
    `<button type="button" class="kind-chip kind-all" data-kind="" aria-pressed="${String(!selectedKind)}">Все</button>`,
    ...kindsPresent.map(kind => {
      const active = selectedKind === kind
      const color = getKindColor(kind)
      return `
        <button
          type="button"
          class="kind-chip"
          data-kind="${esc(kind)}"
          aria-pressed="${String(active)}"
          style="--chip-color:${esc(color)}"
        >
          <span class="kind-icon-badge" aria-hidden="true">${getKindSvg(kind)}</span>
          <span>${esc(KIND_PLURAL_LABELS[kind])}</span>
        </button>
      `
    }),
  ]
  kindFiltersEl.innerHTML = chips.join('')

  for (const chip of kindFiltersEl.querySelectorAll('.kind-chip')) {
    chip.addEventListener('click', () => {
      const kind = chip.dataset.kind || null
      const nextKind = kind && kind === selectedKind ? null : kind
      setSelectedKind(nextKind)
    })
  }
}

function renderRouteFilters() {
  if (!routesList.length) {
    routeFiltersEl.hidden = true
    routeFiltersEl.innerHTML = ''
    return
  }

  const visibleRoutes = selectedKind
    ? routesList.filter(r => r.kind === selectedKind)
    : routesList

  routeFiltersEl.hidden = false
  const chips = [
    `<button type="button" class="route-chip" data-route="" aria-pressed="${String(!selectedRouteId)}">Все маршруты</button>`,
    ...visibleRoutes.map(route => {
      const active = selectedRouteId === route.id
      const color = getRouteColor(route)
      const label = getRouteRefLabel(route)
      const fullTitle = getRouteFullTitle(route)
      const title = `${fullTitle}${getRouteSubtitle(route) ? ` · ${getRouteSubtitle(route)}` : ''}`
      return `
        <button
          type="button"
          class="route-chip"
          data-route="${esc(route.id)}"
          aria-pressed="${String(active)}"
          aria-label="${esc(fullTitle)}"
          style="--chip-color:${esc(color)}"
          title="${esc(title)}"
        >
          <span class="route-kind-icon" style="color:${esc(color)}" aria-hidden="true">${getKindSvg(route.kind)}</span>
          <span>${esc(label)}</span>
        </button>
      `
    }),
  ]
  routeFiltersEl.innerHTML = chips.join('')

  for (const chip of routeFiltersEl.querySelectorAll('.route-chip')) {
    chip.addEventListener('click', () => {
      const routeId = chip.dataset.route || null
      const nextRouteId = routeId && routeId === selectedRouteId ? null : routeId
      setSelectedRoute(nextRouteId)
    })
  }
}

function setSelectedKind(kind, { silentLog = false } = {}) {
  selectedKind = kind && KIND_META[kind] ? kind : null
  if (selectedRouteId) {
    const currentRoute = routesById.get(selectedRouteId)
    if (selectedKind && currentRoute && currentRoute.kind !== selectedKind) {
      selectedRouteId = null
    }
  }
  renderKindFilters()
  renderRouteFilters()
  updateBaseRouteLayers()
  updateActiveRouteLayers()
  renderFleet({ fit: false })
  syncUrlState()

  if (!silentLog) {
    addShiftLog(
      selectedKind
        ? `Фильтр вида транспорта: ${KIND_PLURAL_LABELS[selectedKind]}`
        : 'Показаны все виды транспорта',
      { tone: 'info' }
    )
  }
}

function setSelectedRoute(routeId, { silentLog = false } = {}) {
  selectedRouteId = routeId && routesById.has(routeId) ? routeId : null
  if (selectedRouteId) {
    const route = routesById.get(selectedRouteId)
    if (selectedKind && route && route.kind !== selectedKind) {
      selectedKind = route.kind
    }
  }
  renderKindFilters()
  renderRouteFilters()
  updateBaseRouteLayers()
  updateActiveRouteLayers()
  renderFleet({ fit: false })
  syncUrlState()

  if (!silentLog) {
    if (selectedRouteId) {
      const r = routesById.get(selectedRouteId)
      addShiftLog(`Фильтр: ${getRouteFullTitle(r)}`, { tone: 'info' })
    } else {
      addShiftLog('Фильтр маршрутов сброшен', { tone: 'info' })
    }
  }
}

async function loadRoutesDataset() {
  try {
    const res = await fetch('/routes-nsk.json')
    if (!res.ok) return
    const data = await res.json()
    if (!Array.isArray(data?.routes)) return

    routesList = data.routes.map(r => ({
      ...r,
      color: getKindColor(r.kind),
    }))
    routesById.clear()
    routeCumDistById.clear()
    vehicleMetaById.clear()

    for (const route of routesList) {
      routesById.set(route.id, route)
      routeCumDistById.set(route.id, buildRouteCumDist(route))
    }
    if (Array.isArray(data.vehicles)) {
      for (const v of data.vehicles) {
        vehicleMetaById.set(Number(v.vehicle_id), v)
      }
    }

    buildUniqueStopsIndex()

    if (selectedRouteId && !routesById.has(selectedRouteId)) {
      selectedRouteId = null
      syncUrlState()
    }

    renderKindFilters()
    renderRouteFilters()

    // Backfill route tangent heading for any vehicles already observed before routes loaded
    for (const [id, tel] of vehicleTelemetry.entries()) {
      if (tel.headingDeg === null) {
        const route = getRouteForVehicle(id)
        const est = estimateRouteHeadingDeg(route, tel.lat, tel.lng)
        if (est !== null) {
          tel.headingDeg = est
        }
      }
    }

    if (styleReady) {
      ensureRouteLayers()
    }

    renderFleet({ fit: false })
    if (selectedOverview) {
      renderVehicleDetailCard(selectedOverview)
    }
    if (selectedStop) {
      renderStopBoard()
    }
  } catch {
    // Soft fallback: app works normally without routes-nsk.json
  }
}

const map = new maplibregl.Map({
  container: 'map',
  style: createFallbackStyle(isDarkMap),
  center: [ORIGIN.lng, ORIGIN.lat],
  zoom: 13.8,
  pitch: DEFAULT_3D_PITCH,
  bearing: DEFAULT_3D_BEARING,
  minZoom: 9,
  maxZoom: 19,
  maxPitch: 60,
  attributionControl: false,
  canvasContextAttributes: { antialias: true },
})

map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left')
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right')

const CLOCK_ICON = '<i data-lucide="clock" aria-hidden="true"></i>'
const PIN_ICON = '<i data-lucide="map-pin" aria-hidden="true"></i>'
const CROSSHAIR_ICON = '<i data-lucide="crosshair" aria-hidden="true"></i>'
const GAUGE_ICON = '<i data-lucide="gauge" aria-hidden="true"></i>'
const SIGNPOST_ICON = '<i data-lucide="signpost" aria-hidden="true"></i>'

function syncSidebarLayout() {
  const detailOpen = selectedVehicleId !== null
  vehicleDetailEl.hidden = !detailOpen
  fleetMasterEl.hidden = detailOpen && !mobileMedia.matches
}

mobileMedia.addEventListener('change', syncSidebarLayout)

function sync3DLayerVisibility() {
  if (!styleReady || !map.getLayer('building-3d')) return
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

function getRoutesBaseGeoJSON() {
  return {
    type: 'FeatureCollection',
    features: routesList
      .filter(
        r =>
          Array.isArray(r.coordinates) &&
          r.coordinates.length >= 2 &&
          (!selectedKind || r.kind === selectedKind)
      )
      .map(r => ({
        type: 'Feature',
        properties: {
          id: r.id,
          ref: r.ref,
          kind: r.kind,
          color: getRouteColor(r),
          name: r.name || '',
        },
        geometry: {
          type: 'LineString',
          coordinates: r.coordinates,
        },
      })),
  }
}

function getActiveRouteGeoJSON() {
  const active = getActiveHighlightedRoute()
  if (!active || !Array.isArray(active.coordinates) || active.coordinates.length < 2) {
    return { type: 'FeatureCollection', features: [] }
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          id: active.id,
          ref: active.ref,
          kind: active.kind,
          color: getRouteColor(active),
          name: active.name || '',
        },
        geometry: {
          type: 'LineString',
          coordinates: active.coordinates,
        },
      },
    ],
  }
}

function getActiveStopsGeoJSON() {
  const active = getActiveHighlightedRoute()
  if (!active || !Array.isArray(active.stops) || !active.stops.length) {
    return { type: 'FeatureCollection', features: [] }
  }
  const color = getRouteColor(active)
  return {
    type: 'FeatureCollection',
    features: active.stops.map((stop, index) => ({
      type: 'Feature',
      properties: {
        stopId: String(stop.id ?? index),
        name: stop.name,
        lat: stop.lat,
        lng: stop.lng,
        routeId: active.id,
        color,
        coordIndex: stop.coord_index ?? -1,
      },
      geometry: {
        type: 'Point',
        coordinates: [stop.lng, stop.lat],
      },
    })),
  }
}

function getSelectedStopGeoJSON() {
  if (!selectedStop) {
    return { type: 'FeatureCollection', features: [] }
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: selectedStop.name },
        geometry: {
          type: 'Point',
          coordinates: [selectedStop.lng, selectedStop.lat],
        },
      },
    ],
  }
}

// Finds first TEXT symbol layer (strictly ABOVE roads, bridges, and 3D buildings; BELOW street/POI labels)
function getFirstTextLabelLayerId() {
  const layers = map.getStyle()?.layers || []
  const textSym = layers.find(l => l.type === 'symbol' && l.layout?.['text-field'])
  return textSym ? textSym.id : undefined
}

function getUnderBuildingsBeforeId() {
  if (map.getLayer('building')) return 'building'
  if (map.getLayer('building-3d')) return 'building-3d'
  return getFirstTextLabelLayerId()
}

function ensureSearchAreaLayers() {
  if (!styleReady) return
  const radiusKm = Number(radiusEl.value) || 2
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
  const fillBeforeId = getUnderBuildingsBeforeId()
  const labelBeforeId = getFirstTextLabelLayerId()

  if (!map.getLayer('search-area-fill')) {
    map.addLayer(
      {
        id: 'search-area-fill',
        type: 'fill',
        source: 'search-area',
        paint: {
          'fill-color': accentColor,
          'fill-opacity': isDarkMap ? 0.075 : 0.04,
        },
      },
      fillBeforeId
    )
  }

  if (!map.getLayer('search-area-line')) {
    map.addLayer(
      {
        id: 'search-area-line',
        type: 'line',
        source: 'search-area',
        paint: {
          'line-color': accentColor,
          'line-width': 1.8,
          'line-opacity': isDarkMap ? 0.62 : 0.52,
          'line-dasharray': [4, 3],
        },
      },
      labelBeforeId
    )
  }

  if (!map.getLayer('search-center-ring')) {
    map.addLayer(
      {
        id: 'search-center-ring',
        type: 'circle',
        source: 'search-center',
        paint: {
          'circle-radius': 5.5,
          'circle-color': isDarkMap ? 'rgba(22, 26, 33, 0.92)' : 'rgba(255, 255, 255, 0.94)',
          'circle-stroke-color': isDarkMap ? '#94a3b8' : '#475569',
          'circle-stroke-width': 2.2,
        },
      },
      labelBeforeId
    )
  }
}

function ensureRouteLayers() {
  if (!styleReady) return

  const baseData = getRoutesBaseGeoJSON()
  const activeData = getActiveRouteGeoJSON()
  const stopsData = getActiveStopsGeoJSON()
  const selectedStopData = getSelectedStopGeoJSON()

  if (!map.getSource('nsk-routes')) {
    map.addSource('nsk-routes', { type: 'geojson', data: baseData })
  } else {
    map.getSource('nsk-routes').setData(baseData)
  }

  if (!map.getSource('nsk-route-active')) {
    map.addSource('nsk-route-active', { type: 'geojson', data: activeData })
  } else {
    map.getSource('nsk-route-active').setData(activeData)
  }

  if (!map.getSource('nsk-route-stops')) {
    map.addSource('nsk-route-stops', { type: 'geojson', data: stopsData })
  } else {
    map.getSource('nsk-route-stops').setData(stopsData)
  }

  if (!map.getSource('nsk-stop-selected')) {
    map.addSource('nsk-stop-selected', { type: 'geojson', data: selectedStopData })
  } else {
    map.getSource('nsk-stop-selected').setData(selectedStopData)
  }

  // Insert route lines & stop circles ABOVE all roads/bridges/3D buildings, BELOW street/POI text labels
  const labelBeforeId = getFirstTextLabelLayerId()

  if (!map.getLayer('nsk-routes-base')) {
    map.addLayer(
      {
        id: 'nsk-routes-base',
        type: 'line',
        source: 'nsk-routes',
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 2.2,
          'line-opacity': 0.22,
        },
      },
      labelBeforeId
    )
  }

  if (!map.getLayer('nsk-route-active-casing')) {
    map.addLayer(
      {
        id: 'nsk-route-active-casing',
        type: 'line',
        source: 'nsk-route-active',
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': isDarkMap ? '#11161f' : '#ffffff',
          'line-width': 8.5,
          'line-opacity': 0.96,
        },
      },
      labelBeforeId
    )
  }

  if (!map.getLayer('nsk-route-active')) {
    map.addLayer(
      {
        id: 'nsk-route-active',
        type: 'line',
        source: 'nsk-route-active',
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 5,
          'line-opacity': 0.96,
        },
      },
      labelBeforeId
    )
  }

  if (!map.getLayer('nsk-route-stops-circle')) {
    map.addLayer(
      {
        id: 'nsk-route-stops-circle',
        type: 'circle',
        source: 'nsk-route-stops',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3.2, 12.5, 4.5, 15, 5.5, 17, 6.2],
          'circle-color': isDarkMap ? '#161a21' : '#ffffff',
          'circle-stroke-color': ['get', 'color'],
          'circle-stroke-width': 2.4,
        },
      },
      labelBeforeId
    )
  }

  if (!map.getLayer('nsk-stop-selected-ring')) {
    map.addLayer(
      {
        id: 'nsk-stop-selected-ring',
        type: 'circle',
        source: 'nsk-stop-selected',
        paint: {
          'circle-radius': 9,
          'circle-color': isDarkMap ? '#161a21' : '#ffffff',
          'circle-stroke-color': isDarkMap ? '#60a5fa' : '#0a58ca',
          'circle-stroke-width': 3.5,
        },
      },
      labelBeforeId
    )
  }

  const hasGlyphs = Boolean(map.getStyle()?.glyphs)
  if (hasGlyphs && !map.getLayer('nsk-route-stops-label')) {
    map.addLayer({
      id: 'nsk-route-stops-label',
      type: 'symbol',
      source: 'nsk-route-stops',
      minzoom: 12.8,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12.8, 10.5, 14.5, 11.8, 16.5, 12.8],
        'text-offset': [0, 1.05],
        'text-anchor': 'top',
        'text-max-width': 11,
        'text-allow-overlap': false,
        'text-padding': 6,
      },
      paint: {
        'text-color': isDarkMap ? '#f1f5f9' : '#1e293b',
        'text-halo-color': isDarkMap ? 'rgba(22, 26, 33, 0.95)' : 'rgba(255, 255, 255, 0.96)',
        'text-halo-width': 1.8,
      },
    })
  }
}

function updateBaseRouteLayers() {
  if (!styleReady) return
  const baseSource = map.getSource('nsk-routes')
  if (!baseSource) {
    ensureRouteLayers()
    return
  }
  baseSource.setData(getRoutesBaseGeoJSON())
}

function updateActiveRouteLayers() {
  if (!styleReady) return
  const activeSource = map.getSource('nsk-route-active')
  const stopsSource = map.getSource('nsk-route-stops')
  if (!activeSource || !stopsSource) {
    ensureRouteLayers()
    return
  }
  activeSource.setData(getActiveRouteGeoJSON())
  stopsSource.setData(getActiveStopsGeoJSON())
}

function updateSelectedStopLayer() {
  if (!styleReady) return
  const src = map.getSource('nsk-stop-selected')
  if (!src) {
    ensureRouteLayers()
    return
  }
  src.setData(getSelectedStopGeoJSON())
}

function fitToSearchArea({ animate = true } = {}) {
  const radiusKm = Number(radiusEl.value) || 2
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

/* =========================
   Stop Board («Табло остановки») & Live Polyline ETA
   ========================= */
function computeStopArrivals(anchorStop) {
  return computeStopEtaForVehicles({
    anchorStop,
    routesList,
    routeCumDistById,
    vehicles: nearbyItems,
    getRouteForVehicle,
    getTelemetry: id => vehicleTelemetry.get(Number(id)) || null,
    maxResults: 10,
  })
}

function formatEtaLabel(arrival) {
  if (arrival.arriving) return 'Прибывает'
  const mins = Math.max(1, Math.round(arrival.etaMin))
  return `через ${mins} мин`
}

function renderStopBoard() {
  if (!selectedStop) {
    stopBoardEl.hidden = true
    stopBoardEl.innerHTML = ''
    return
  }

  const { routes, arrivals, isCluster } = computeStopArrivals(selectedStop)
  const routeBadgesHtml = routes.length
    ? routes
        .map(route => {
          const color = getRouteColor(route)
          return `
            <button
              type="button"
              class="stop-route-chip"
              data-board-route="${esc(route.id)}"
              style="--route-color:${esc(color)}"
              title="${esc(getRouteFullTitle(route))}"
            >
              ${getKindSvg(route.kind)}
              <span>${esc(route.ref)}</span>
            </button>
          `
        })
        .join('')
    : '<span class="stop-board-sub">Нет данных по маршрутам</span>'

  let arrivalsHtml = ''
  if (arrivals.length) {
    arrivalsHtml = arrivals
      .map(a => {
        const color = getRouteColor(a.route)
        return `
          <button type="button" class="stop-eta-row" data-board-vehicle="${esc(a.vehicleId)}">
            <div class="stop-eta-left">
              <span class="stop-eta-badge" style="--route-color:${esc(color)}">
                ${getKindSvg(a.route.kind)}
                <span>${esc(a.route.ref)}</span>
              </span>
              <div class="stop-eta-info">
                <span class="stop-eta-route">${esc(getRouteFullTitle(a.route))}</span>
                <span class="stop-eta-meta">~${esc(formatMeters(a.forwardM))} · борт #${esc(a.vehicleId)}</span>
              </div>
            </div>
            <span class="stop-eta-time ${a.arriving ? 'is-arriving' : ''}">${esc(formatEtaLabel(a))}</span>
          </button>
        `
      })
      .join('')
  } else {
    const canExpand = Number(radiusEl.value) < 10
    arrivalsHtml = `
      <div class="stop-eta-empty">
        <span>Нет приближающихся машин в радиусе (${esc(radiusEl.options[radiusEl.selectedIndex]?.text || '')}).</span>
        ${
          canExpand
            ? '<button id="stop-board-expand" type="button" class="btn-secondary btn-sm">Показать радиус 10 км</button>'
            : ''
        }
      </div>
    `
  }

  const routesWord = pluralRu(routes.length, 'маршрут', 'маршрута', 'маршрутов')
  const clusterSuffix = isCluster ? ' рядом' : ''
  stopBoardEl.hidden = false
  stopBoardEl.innerHTML = `
    <div class="stop-board-head">
      <div class="stop-board-title-wrap">
        <span class="stop-board-icon" aria-hidden="true">${SIGNPOST_ICON}</span>
        <div>
          <h3 class="stop-board-title">${esc(selectedStop.name)}</h3>
          <div class="stop-board-sub">Табло остановки · ${routes.length} ${esc(routesWord)}${clusterSuffix} · ${selectedStop.lat.toFixed(4)}, ${selectedStop.lng.toFixed(4)}</div>
        </div>
      </div>
      <button id="stop-board-close" type="button" class="icon-close-btn" aria-label="Закрыть табло остановки">
        <i data-lucide="x" aria-hidden="true"></i>
      </button>
    </div>
    <div class="stop-board-routes">${routeBadgesHtml}</div>
    <div class="stop-eta-list">${arrivalsHtml}</div>
  `

  $('#stop-board-close')?.addEventListener('click', closeStopBoard)

  for (const btn of stopBoardEl.querySelectorAll('[data-board-route]')) {
    btn.addEventListener('click', () => {
      setSelectedRoute(btn.dataset.boardRoute)
    })
  }

  for (const btn of stopBoardEl.querySelectorAll('[data-board-vehicle]')) {
    btn.addEventListener('click', () => {
      const vid = Number(btn.dataset.boardVehicle)
      if (vid > 0) openVehicleOverview(vid, { pan: true })
    })
  }

  $('#stop-board-expand')?.addEventListener('click', () => {
    radiusEl.value = '10'
    syncUrlState()
    loadNearby({ fit: false, updateCircle: true })
  })

  renderIcons()
}

function openStopBoard(stop, { fly = false } = {}) {
  if (!stop || !Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return
  selectedStop = {
    name: stop.name || 'Остановка',
    lat: Number(stop.lat),
    lng: Number(stop.lng),
  }

  // Clear stop-name text query so approaching buses/trams stay visible on the map alongside Stop Board
  const currentQuery = searchEl.value.trim()
  if (currentQuery && !/^\d+$/.test(currentQuery)) {
    searchEl.value = ''
    renderFleet({ fit: false })
  }

  updateSelectedStopLayer()
  renderStopBoard()
  addShiftLog(`Табло остановки «${selectedStop.name}»`, { tone: 'info' })

  if (fly) {
    map.easeTo({
      center: [selectedStop.lng, selectedStop.lat],
      zoom: Math.max(map.getZoom(), 15.2),
      padding: getFocusMapPadding(),
      duration: prefersReducedMotion ? 0 : 450,
    })
  }
}

function closeStopBoard() {
  selectedStop = null
  updateSelectedStopLayer()
  stopBoardEl.hidden = true
  stopBoardEl.innerHTML = ''
}

/* =========================
   Telemetry (Speed, Heading, Lag) & Yandex Maps 1:1 Persistent Markers
   ========================= */
function updateTelemetryFromPoint(vehicleId, point) {
  const id = Number(vehicleId)
  const prev = vehicleTelemetry.get(id) || null
  const route = getRouteForVehicle(id)
  const next = computeNextTelemetry(prev, point, route, Date.now())
  if (next) {
    vehicleTelemetry.set(id, next)
  }
  return next
}

function formatTelemetrySpeedStatus(tel) {
  if (!tel || tel.speedKmh === null || !Number.isFinite(tel.speedKmh)) {
    return liveEnabled ? 'На линии · расчёт скорости…' : 'На линии'
  }
  if (!tel.moving || tel.speedKmh < 3) {
    return 'На остановке'
  }
  return `~${Math.round(tel.speedKmh)} км/ч · В движении`
}

function formatCompactSpeed(tel) {
  if (!tel || tel.speedKmh === null || !Number.isFinite(tel.speedKmh)) return ''
  if (!tel.moving || tel.speedKmh < 3) return 'На остановке'
  return `~${Math.round(tel.speedKmh)} км/ч`
}

function spreadOverlappingPins() {
  if (!vehicleMarkers.size) return
  const points = []
  for (const entry of vehicleMarkers.values()) {
    points.push({
      entry,
      pt: map.project([entry.lng, entry.lat]),
      ox: 0,
      oy: 0,
    })
  }

  points.sort((a, b) => a.pt.x - b.pt.x || a.entry.id - b.entry.id)

  const MIN_DX = 48
  const MIN_DY = 28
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
    p.entry.el.style.setProperty('--ox', `${p.ox}px`)
    p.entry.el.style.setProperty('--oy', `${p.oy}px`)
  }
}

function applyMarkerHeading(entry, headingDeg) {
  const beakEl = entry.beakEl
  if (!beakEl) return
  if (headingDeg === null || headingDeg === undefined || !Number.isFinite(headingDeg)) {
    beakEl.dataset.visible = 'false'
    return
  }
  // Unwrap geographic heading continuously so 355° -> 5° rotates +10° (never -350°!)
  entry.continuousHeading = unwrapAngleDeg(entry.continuousHeading, headingDeg)
  const displayDeg = entry.continuousHeading - map.getBearing()
  beakEl.dataset.visible = 'true'
  entry.el.style.setProperty('--heading', `${displayDeg.toFixed(1)}deg`)
}

function updateAllMarkerHeadings() {
  for (const entry of vehicleMarkers.values()) {
    if (entry.continuousHeading !== null && Number.isFinite(entry.continuousHeading)) {
      const displayDeg = entry.continuousHeading - map.getBearing()
      entry.beakEl.dataset.visible = 'true'
      entry.el.style.setProperty('--heading', `${displayDeg.toFixed(1)}deg`)
    } else {
      const tel = vehicleTelemetry.get(entry.id)
      applyMarkerHeading(entry, tel ? tel.headingDeg : null)
    }
  }
}

function applyMarkerLagState(entry, generatedAt) {
  const lag = classifyTelemetryLag(generatedAt)
  entry.lagState = lag.lagState
  entry.generatedAt = generatedAt || entry.generatedAt || null
  entry.el.dataset.lag = lag.lagState
}

function applyMarkerPresentation(entry, { active, route }) {
  entry.active = active
  const kind = route?.kind || getVehicleKind(entry.id)
  const color = getKindColor(kind)
  const textVar = getKindTextVar(kind)
  const refLabel = route ? getRouteRefLabel(route) : `#${entry.id}`
  const presentationKey = `${kind}:${refLabel}`

  entry.el.classList.toggle('is-active', active)
  entry.el.style.zIndex = active || entry.hover ? '30' : '10'
  entry.el.style.setProperty('--kind-color', color)
  entry.el.style.setProperty('--kind-text', textVar)

  if (entry.presentationKey !== presentationKey) {
    entry.presentationKey = presentationKey
    entry.circleEl.innerHTML = `${getKindSvg(kind)}<span class="ym-pin-lag-dot" aria-hidden="true"></span>`
    entry.labelEl.textContent = refLabel
    entry.el.setAttribute(
      'aria-label',
      route
        ? `${getRouteFullTitle(route)}, борт #${entry.id}`
        : `${transportKindLabel(kind)} №${entry.id}`
    )
  }
}

function triggerPinSnapVisual(entry) {
  if (prefersReducedMotion) return
  entry.el.classList.remove('ym-pin-snap')
  void entry.el.offsetWidth
  entry.el.classList.add('ym-pin-snap')
  clearTimeout(entry.snapTimer)
  entry.snapTimer = setTimeout(() => {
    entry.el.classList.remove('ym-pin-snap')
  }, 240)
}

function snapMarkerToPosition(entry, lat, lng, { fade = false } = {}) {
  animatingMarkers.delete(entry)
  entry.motionPath = null
  entry.lat = lat
  entry.lng = lng
  entry.fromLat = lat
  entry.fromLng = lng
  entry.toLat = lat
  entry.toLng = lng
  entry.marker.setLngLat([lng, lat])
  if (fade) {
    triggerPinSnapVisual(entry)
  }
}

function snapAllAnimatingMarkers() {
  if (!animatingMarkers.size) return
  for (const entry of Array.from(animatingMarkers)) {
    snapMarkerToPosition(entry, entry.toLat, entry.toLng, { fade: false })
  }
  spreadOverlappingPins()
}

function createPersistentMarker({ id, lat, lng, active, route, generatedAt }) {
  const el = document.createElement('div')
  el.className = 'ym-pin'
  el.dataset.id = String(id)
  el.dataset.lag = 'fresh'
  el.setAttribute('role', 'button')
  el.setAttribute('tabindex', '-1')
  el.innerHTML = `
    <div class="ym-pin-inner">
      <span class="ym-pin-label"></span>
      <span class="ym-pin-beak" data-visible="false">${SVG_YM_BEAK}</span>
      <span class="ym-pin-circle" aria-hidden="true"></span>
    </div>
  `
  const beakEl = el.querySelector('.ym-pin-beak')
  const circleEl = el.querySelector('.ym-pin-circle')
  const labelEl = el.querySelector('.ym-pin-label')

  el.addEventListener('click', e => {
    e.stopPropagation()
    openVehicleOverview(id, { pan: true })
  })
  el.addEventListener('mouseenter', () => setMarkerHoverState(id, true))
  el.addEventListener('mouseleave', () => setMarkerHoverState(id, false))

  const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
    .setLngLat([lng, lat])
    .addTo(map)

  const entry = {
    id,
    lat,
    lng,
    fromLat: lat,
    fromLng: lng,
    toLat: lat,
    toLng: lng,
    motionPath: null,
    animStart: 0,
    animDuration: 0,
    continuousHeading: null,
    lagState: 'fresh',
    generatedAt: generatedAt || null,
    snapTimer: null,
    el,
    beakEl,
    circleEl,
    labelEl,
    marker,
    active: false,
    hover: false,
    presentationKey: null,
  }

  applyMarkerPresentation(entry, { active, route })
  applyMarkerLagState(entry, generatedAt)
  const tel = vehicleTelemetry.get(id)
  applyMarkerHeading(entry, tel ? tel.headingDeg : null)

  vehicleMarkers.set(id, entry)
  return entry
}

function ensureMarkerAnimationLoop() {
  if (markerAnimRaf !== null || !animatingMarkers.size) return

  let lastSpreadTime = 0
  const step = now => {
    markerAnimRaf = null
    if (!animatingMarkers.size) return

    for (const entry of Array.from(animatingMarkers)) {
      const elapsed = now - entry.animStart
      const t = entry.animDuration > 0 ? Math.min(1, elapsed / entry.animDuration) : 1
      if (entry.motionPath) {
        const sample = samplePathAt(entry.motionPath, t)
        if (sample) {
          entry.lat = sample.lat
          entry.lng = sample.lng
          entry.marker.setLngLat([entry.lng, entry.lat])
          if (
            entry.motionPath.mode === 'route' &&
            sample.bearingDeg !== null &&
            sample.segLenM >= 3 &&
            (entry.motionPath.chordBearing === null ||
              Math.abs(shortestAngleDeltaDeg(entry.motionPath.chordBearing, sample.bearingDeg)) <= 110)
          ) {
            applyMarkerHeading(entry, sample.bearingDeg)
          }
        }
      } else {
        entry.lat = entry.fromLat + (entry.toLat - entry.fromLat) * t
        entry.lng = entry.fromLng + (entry.toLng - entry.fromLng) * t
        entry.marker.setLngLat([entry.lng, entry.lat])
      }
      if (t >= 1) {
        entry.motionPath = null
        animatingMarkers.delete(entry)
      }
    }

    if (now - lastSpreadTime >= 110 || !animatingMarkers.size) {
      spreadOverlappingPins()
      lastSpreadTime = now
    }

    if (animatingMarkers.size) {
      markerAnimRaf = requestAnimationFrame(step)
    }
  }

  markerAnimRaf = requestAnimationFrame(step)
}

function upsertPersistentMarker({ id, lat, lng, active, route, generatedAt }) {
  const tel = vehicleTelemetry.get(id)
  // Respect filtered anchor coordinates on GPS jitter / anti-snapback holds
  const targetLat = tel ? tel.lat : lat
  const targetLng = tel ? tel.lng : lng

  const existing = vehicleMarkers.get(id)
  if (!existing) {
    return createPersistentMarker({
      id,
      lat: targetLat,
      lng: targetLng,
      active,
      route,
      generatedAt,
    })
  }

  applyMarkerPresentation(existing, { active, route })
  applyMarkerLagState(existing, generatedAt)

  // On GPS jitter or anti-snapback hold: keep course and position rock-steady
  if (tel && (tel.motionHint === 'hold' || tel.isSnapback)) {
    return existing
  }

  applyMarkerHeading(existing, tel ? tel.headingDeg : null)

  const targetDeltaM = haversineMeters(
    { lat: existing.toLat, lng: existing.toLng },
    { lat: targetLat, lng: targetLng }
  )
  if (targetDeltaM >= 0.5) {
    const visualDeltaM = haversineMeters(
      { lat: existing.lat, lng: existing.lng },
      { lat: targetLat, lng: targetLng }
    )
    const shouldSnap =
      prefersReducedMotion ||
      (tel && tel.motionHint === 'snap') ||
      visualDeltaM > TELEPORT_DIST_M

    if (shouldSnap) {
      snapMarkerToPosition(existing, targetLat, targetLng, {
        fade: visualDeltaM > TELEPORT_DIST_M,
      })
    } else {
      const path = buildMotionPath(
        { lat: existing.lat, lng: existing.lng },
        { lat: targetLat, lng: targetLng },
        route,
        tel ? tel.headingDeg : null
      )
      if (path.mode === 'snap') {
        snapMarkerToPosition(existing, targetLat, targetLng, { fade: true })
      } else if (path.mode === 'hold') {
        // Stay still
      } else {
        existing.fromLat = existing.lat
        existing.fromLng = existing.lng
        existing.toLat = targetLat
        existing.toLng = targetLng
        existing.motionPath = path
        existing.animStart = performance.now()
        existing.animDuration = MARKER_ANIM_MS
        animatingMarkers.add(existing)
        ensureMarkerAnimationLoop()
      }
    }
  }

  return existing
}

function pruneMarkers(visibleIds) {
  for (const [id, entry] of vehicleMarkers.entries()) {
    if (!visibleIds.has(id)) {
      animatingMarkers.delete(entry)
      entry.marker.remove()
      vehicleMarkers.delete(id)
    }
  }
}

/* =========================
   Fleet Filtering, Stop Search, Row Reconciliation & Rendering
   ========================= */
function matchesFleetSearch(item, queryLower) {
  if (!queryLower) return true
  const idStr = String(item.vehicle_id)
  if (idStr.includes(queryLower)) return true

  const route = getRouteForVehicle(item.vehicle_id)
  if (route) {
    const refLower = String(route.ref).toLowerCase()
    const fullLower = getRouteFullTitle(route).toLowerCase()
    const subLower = getRouteSubtitle(route).toLowerCase()
    if (
      refLower === queryLower ||
      fullLower.includes(queryLower) ||
      subLower.includes(queryLower)
    ) {
      return true
    }
    if (
      route.kind === 'trolleybus' &&
      (`т${refLower}` === queryLower || `t${refLower}` === queryLower)
    ) {
      return true
    }
  }

  const meta = vehicleMetaById.get(Number(item.vehicle_id))
  if (meta?.plate && meta.plate.toLowerCase().includes(queryLower)) {
    return true
  }

  return false
}

function searchStopsByQuery(queryRaw) {
  const normQuery = normalizeStopName(queryRaw)
  if (normQuery.length < 2 || /^\d+$/.test(normQuery) || !uniqueStops.length) {
    return []
  }

  const matches = []
  for (const stop of uniqueStops) {
    const idx = stop.norm.indexOf(normQuery)
    if (idx === -1) continue
    const dist = haversineMeters(searchCenter, { lat: stop.lat, lng: stop.lng })
    matches.push({ stop, prefix: idx === 0 ? 0 : 1, dist })
  }

  matches.sort((a, b) => a.prefix - b.prefix || a.dist - b.dist)
  return matches.slice(0, 5).map(m => m.stop)
}

function setMarkerHoverState(vehicleId, isHover) {
  const entry = vehicleMarkers.get(vehicleId)
  if (!entry) return
  entry.hover = isHover
  entry.el.classList.toggle('is-hover', isHover)
  entry.el.style.zIndex = isHover || entry.active ? '30' : '10'
}

function buildFleetRowInnerHtml(item, route, age, tel) {
  const id = item.vehicle_id
  const compactSpeed = formatCompactSpeed(tel)
  const color = route ? getRouteColor(route) : getKindColor(getVehicleKind(id))
  const badgeHtml = route
    ? `<span class="row-route-badge" style="--route-color:${esc(color)}">${esc(getRouteRefLabel(route))}</span>`
    : `<span class="row-icon">${getKindSvg(getVehicleKind(id))}</span>`

  return `
    <b>
      ${badgeHtml}
      <span class="row-veh-meta">
        <span class="row-veh-num">№${esc(id)}</span>
        <span class="row-veh-speed" data-row-speed>${esc(compactSpeed)}</span>
      </span>
    </b>
    <span class="row-dist" data-row-dist>${esc(formatDistance(item.distance_km))}</span>
    <span class="age-cell ${age.old ? 'old' : age.warn ? 'warn' : ''}" data-ts="${esc(item.generated_at)}">${age.warn ? INLINE_CLOCK_SVG : ''}${esc(age.text)}</span>
  `
}

function updateFleetRowElement(row, item, active, route, age, tel) {
  row.setAttribute('aria-pressed', String(active))
  row.classList.toggle('is-stale-warn', age.warn)

  const routeKey = route ? route.id : ''
  if (row.dataset.routeKey !== routeKey) {
    row.dataset.routeKey = routeKey
    row.innerHTML = buildFleetRowInnerHtml(item, route, age, tel)
    return
  }

  const speedEl = row.querySelector('[data-row-speed]')
  if (speedEl) {
    const nextSpeed = formatCompactSpeed(tel)
    if (speedEl.textContent !== nextSpeed) {
      speedEl.textContent = nextSpeed
    }
  }

  const distEl = row.querySelector('[data-row-dist]')
  if (distEl) {
    const nextDist = formatDistance(item.distance_km)
    if (distEl.textContent !== nextDist) {
      distEl.textContent = nextDist
    }
  }

  const ageEl = row.querySelector('.age-cell')
  if (ageEl) {
    ageEl.dataset.ts = item.generated_at || ''
    ageEl.classList.toggle('warn', age.warn && !age.old)
    ageEl.classList.toggle('old', age.old)
    const desiredHtml = `${age.warn ? INLINE_CLOCK_SVG : ''}${esc(age.text)}`
    if (ageEl.innerHTML !== desiredHtml) {
      ageEl.innerHTML = desiredHtml
    }
  }
}

function createFleetRowElement(item, active, route, age, tel) {
  const id = item.vehicle_id
  const row = document.createElement('button')
  row.type = 'button'
  row.className = `cols row${age.warn ? ' is-stale-warn' : ''}`
  row.dataset.id = String(id)
  row.dataset.routeKey = route ? route.id : ''
  row.setAttribute('aria-pressed', String(active))
  row.innerHTML = buildFleetRowInnerHtml(item, route, age, tel)

  row.addEventListener('click', () => openVehicleOverview(id, { pan: true }))
  row.addEventListener('mouseenter', () => setMarkerHoverState(id, true))
  row.addEventListener('focus', () => setMarkerHoverState(id, true))
  row.addEventListener('mouseleave', () => setMarkerHoverState(id, false))
  row.addEventListener('blur', () => setMarkerHoverState(id, false))
  return row
}

function renderFleet({ fit = false, updateCircle = false } = {}) {
  const queryRaw = searchEl.value.trim()
  const queryLower = queryRaw.toLowerCase()

  if (styleReady && (updateCircle || fit || !map.getSource('search-area'))) {
    ensureSearchAreaLayers()
  }
  if (fit) {
    fitToSearchArea({ animate: true })
  }

  for (const item of nearbyItems) {
    updateTelemetryFromPoint(item.vehicle_id, item)
  }

  const filtered = nearbyItems
    .filter(item => {
      const route = getRouteForVehicle(item.vehicle_id)
      if (selectedKind) {
        const kind = route?.kind || getVehicleKind(item.vehicle_id)
        if (kind !== selectedKind) return false
      }
      if (selectedRouteId) {
        if (!route || route.id !== selectedRouteId) return false
      }
      return matchesFleetSearch(item, queryLower)
    })
    .slice()
    .sort((a, b) => a.distance_km - b.distance_km || a.vehicle_id - b.vehicle_id)

  const matchingStops = searchStopsByQuery(queryRaw)

  $('#count').textContent = String(filtered.length)
  if (fleetCaptionsEl) {
    fleetCaptionsEl.hidden = filtered.length === 0
  }

  // Reconcile DOM rows in-place to preserve scroll position, hover, and focus during 3s live updates
  const scrollTop = rowsEl.scrollTop
  const existingRowsById = new Map()
  for (const child of Array.from(rowsEl.children)) {
    if (child.classList.contains('row') && child.dataset.id) {
      existingRowsById.set(Number(child.dataset.id), child)
    } else {
      child.remove()
    }
  }

  const renderedIds = new Set()
  const visibleMarkerIds = new Set()

  filtered.forEach((item, index) => {
    const id = item.vehicle_id
    renderedIds.add(id)
    visibleMarkerIds.add(id)

    const active = id === selectedVehicleId
    const route = getRouteForVehicle(id)
    const age = getAgeInfo(item.generated_at)
    const tel = vehicleTelemetry.get(id)

    let row = existingRowsById.get(id)
    if (row) {
      updateFleetRowElement(row, item, active, route, age, tel)
      existingRowsById.delete(id)
    } else {
      row = createFleetRowElement(item, active, route, age, tel)
    }

    const currentAtIdx = rowsEl.children[index]
    if (currentAtIdx !== row) {
      rowsEl.insertBefore(row, currentAtIdx || null)
    }

    upsertPersistentMarker({
      id,
      lat: item.latitude,
      lng: item.longitude,
      active,
      route,
      generatedAt: item.generated_at,
    })
  })

  for (const staleRow of existingRowsById.values()) {
    staleRow.remove()
  }

  let needsIconPass = false

  // Matching stops from ЦУГАЭТ dataset when typing stop names (e.g. «ГПНТБ», «Речной», «Ленина»)
  if (matchingStops.length) {
    const headEl = document.createElement('div')
    headEl.className = 'stop-results-head'
    headEl.textContent = 'Остановки'
    rowsEl.append(headEl)

    for (const stop of matchingStops) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'stop-result-row'
      const pillsHtml = stop.routeIds
        .slice(0, 4)
        .map(rid => {
          const r = routesById.get(rid)
          if (!r) return ''
          return `<span class="mini-route-pill" style="--route-color:${esc(getRouteColor(r))}">${esc(r.ref)}</span>`
        })
        .join('')
      btn.innerHTML = `
        <div class="stop-result-main">
          <span class="stop-result-icon" aria-hidden="true">${SIGNPOST_ICON}</span>
          <span class="stop-result-name">${esc(stop.name)}</span>
        </div>
        <div class="stop-result-routes">${pillsHtml}</div>
      `
      btn.addEventListener('click', () => {
        openStopBoard(stop, { fly: true })
      })
      rowsEl.append(btn)
    }
    needsIconPass = true
  }

  // Unified search: offer direct fleet lookup for any integer ID not already in the list
  const numericQuery = /^\d+$/.test(queryRaw) ? Number(queryRaw) : null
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
    needsIconPass = true
  } else if (!filtered.length && !matchingStops.length) {
    const emptyEl = document.createElement('p')
    emptyEl.className = 'empty-list'
    emptyEl.textContent = nearbyItems.length
      ? 'По выбранным фильтрам совпадений в радиусе нет.'
      : 'В выбранном радиусе нет машин со свежим сигналом. Увеличьте радиус или сдвиньте карту.'
    rowsEl.append(emptyEl)
  }

  // Keep pin visible if an open detail card has coordinates outside current radius/filter
  if (
    selectedOverview &&
    selectedOverview.vehicle &&
    selectedOverview.position &&
    !visibleMarkerIds.has(selectedOverview.vehicle.id)
  ) {
    const p = selectedOverview.position
    if (Math.abs(p.latitude) <= 85) {
      visibleMarkerIds.add(p.vehicle_id)
      upsertPersistentMarker({
        id: p.vehicle_id,
        lat: p.latitude,
        lng: p.longitude,
        active: true,
        route: getRouteForVehicle(p.vehicle_id),
        generatedAt: p.generated_at,
      })
    }
  }

  pruneMarkers(visibleMarkerIds)

  if (needsIconPass) {
    renderIcons()
  }

  rowsEl.scrollTop = scrollTop
  spreadOverlappingPins()
  updateOpenDetailLive()
  if (selectedStop) {
    renderStopBoard()
  }
}

function renderLagBadgeHtml(lag) {
  if (!lag || lag.lagState === 'fresh') return ''
  const tone = lag.lagState === 'lost' ? 'danger' : 'warn'
  return `<span class="pill ${tone}">${INLINE_CLOCK_SVG}<span>${esc(lag.detailText)}</span></span>`
}

function refreshRelativeAges() {
  for (const el of rowsEl.querySelectorAll('.age-cell[data-ts]')) {
    const age = getAgeInfo(el.dataset.ts)
    el.classList.toggle('warn', age.warn && !age.old)
    el.classList.toggle('old', age.old)
    el.innerHTML = `${age.warn ? INLINE_CLOCK_SVG : ''}${esc(age.text)}`
    const row = el.closest('.row')
    if (row) {
      row.classList.toggle('is-stale-warn', age.warn)
    }
  }
  for (const entry of vehicleMarkers.values()) {
    if (entry.generatedAt) {
      applyMarkerLagState(entry, entry.generatedAt)
    }
  }
  const cardAgeEl = vehicleDetailEl.querySelector('[data-card-ts]')
  if (cardAgeEl) {
    const age = getAgeInfo(cardAgeEl.dataset.cardTs)
    cardAgeEl.textContent = age.text
    const lagWrap = vehicleDetailEl.querySelector('[data-live-lag]')
    if (lagWrap) {
      const html = renderLagBadgeHtml(age)
      lagWrap.innerHTML = html
      lagWrap.hidden = !html
    }
  }
}

setInterval(refreshRelativeAges, 10_000)

async function loadNearby({ fit = false, updateCircle = false, silent = false } = {}) {
  if (silent && isLivePollInFlight) return
  if (silent) isLivePollInFlight = true

  const seq = ++nearbySeq
  const radiusKm = Number(radiusEl.value) || 2
  const params = new URLSearchParams({
    latitude: searchCenter.lat.toFixed(6),
    longitude: searchCenter.lng.toFixed(6),
    radius_km: String(radiusKm),
  })

  if (!silent) {
    hideBanner(fleetErrorEl)
  }
  const refreshBtn = $('#fleet-refresh')
  if (!silent) {
    refreshBtn.disabled = true
  }

  const res = await apiFetch(`/vehicles/nearby?${params.toString()}`)

  if (silent) isLivePollInFlight = false
  if (!silent) refreshBtn.disabled = false

  if (seq !== nearbySeq) return

  if (!res.ok) {
    if (!silent) {
      nearbyItems = []
      showBanner(fleetErrorEl, 'error', formatErrorHtml(res))
      renderFleet({ fit, updateCircle })
    }
    return
  }

  hideBanner(fleetErrorEl)
  nearbyItems = Array.isArray(res.data) ? res.data : []
  renderFleet({ fit, updateCircle })
}

/* =========================
   Live Auto-Refresh Control
   ========================= */
function syncLiveButtonUI() {
  liveToggleEl.setAttribute('aria-pressed', String(liveEnabled))
  liveToggleLabelEl.textContent = liveEnabled ? 'Live' : 'Пауза'
  liveToggleEl.title = liveEnabled
    ? 'Автообновление каждые 3 сек — нажмите для паузы'
    : 'Автообновление на паузе — нажмите для возобновления'
}

liveToggleEl.addEventListener('click', () => {
  liveEnabled = !liveEnabled
  syncLiveButtonUI()
  addShiftLog(
    liveEnabled ? 'Live-мониторинг возобновлён (3 сек)' : 'Live-мониторинг поставлен на паузу',
    { tone: 'info' }
  )
  if (liveEnabled && activeTabId === 'tab-fleet') {
    loadNearby({ fit: false, silent: true })
  }
})

setInterval(() => {
  if (
    !liveEnabled ||
    isBooting ||
    activeTabId !== 'tab-fleet' ||
    document.visibilityState !== 'visible'
  ) {
    return
  }
  loadNearby({ fit: false, silent: true })
}, LIVE_POLL_MS)

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    // Prevent stale animations from replaying in a burst after background tab suspension
    snapAllAnimatingMarkers()
    if (liveEnabled && activeTabId === 'tab-fleet' && !isBooting) {
      loadNearby({ fit: false, silent: true })
    }
  }
})

/* =========================
   Vehicle Detail View
   ========================= */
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

function renderVehicleDetailCard(overview) {
  const v = overview.vehicle
  const p = overview.position
  const route = getRouteForVehicle(v.id)
  const tel = vehicleTelemetry.get(v.id)
  const admissionWarn = getAdmissionWarning(v.admitted_until)

  const activePill = v.active
    ? '<span class="pill ok">Активен</span>'
    : '<span class="pill muted">Снят с линии</span>'

  const routeSubtitle = getRouteSubtitle(route)
  const routeBannerHtml = route
    ? `
      <div class="detail-route-card">
        <span class="detail-route-badge" style="--route-color:${esc(getRouteColor(route))}">${esc(getRouteRefLabel(route))}</span>
        <div class="detail-route-info">
          <span class="detail-route-title">${esc(getRouteFullTitle(route))}</span>
          ${routeSubtitle ? `<span class="detail-route-sub">${esc(routeSubtitle)}</span>` : ''}
        </div>
      </div>
    `
    : ''

  let positionHtml = ''
  if (p) {
    const age = getAgeInfo(p.generated_at)
    const canFocus = Math.abs(p.latitude) <= 85
    const speedStatus = formatTelemetrySpeedStatus(tel)
    const nearest = route ? findNearestStop(route, p.latitude, p.longitude) : null
    const lagBadgeHtml = renderLagBadgeHtml(age)

    positionHtml = `
      <div class="pos-block">
        <div class="pos-top">
          <div class="pos-line">
            ${PIN_ICON}
            <span class="mono" data-live-coords>${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}</span>
          </div>
          ${
            canFocus
              ? `<button id="card-focus-map" type="button" class="btn-ghost btn-sm">${CROSSHAIR_ICON}<span>На карте</span></button>`
              : ''
          }
        </div>
        <div class="pos-telemetry">
          <div class="telemetry-row">
            ${GAUGE_ICON}
            <span class="telemetry-speed" data-live-speed>${esc(speedStatus)}</span>
          </div>
          ${
            nearest
              ? `
            <div class="telemetry-row">
              ${SIGNPOST_ICON}
              <span data-live-stop>${esc(nearest.stop.name)} <span class="telemetry-stop-dist">· ${esc(formatMeters(nearest.distanceM))}</span></span>
            </div>
          `
              : ''
          }
        </div>
        <div class="pos-lag-row" data-live-lag ${lagBadgeHtml ? '' : 'hidden'}>${lagBadgeHtml}</div>
        <div class="pos-meta">
          Сигнал: <span data-live-ts-abs>${esc(formatTimestamp(p.generated_at))}</span> (<span data-card-ts="${esc(p.generated_at)}">${esc(age.text)}</span>)<span class="inspector-only"> · ревизия #<span data-live-rev>${esc(p.revision)}</span></span>
        </div>
      </div>
    `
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

  const admissionWarnHtml = admissionWarn
    ? `<div class="spec-warn-badge"><span class="pill ${esc(admissionWarn.tone)}"><i data-lucide="alert-triangle" aria-hidden="true"></i>${esc(admissionWarn.text)}</span></div>`
    : ''

  vehicleDetailEl.innerHTML = `
    ${renderDetailChrome()}
    <div class="detail-head">
      <span class="detail-sub">${esc(transportKindLabel(v.transport_kind))} · №${esc(v.id)}</span>
      ${activePill}
    </div>
    <h2 class="detail-plate">${esc(v.registration_no)}</h2>
    ${routeBannerHtml}
    ${positionHtml}
    <div class="spec-grid">
      <div class="spec-tile">Вместимость<b>${esc(v.capacity)} мест</b></div>
      <div class="spec-tile ${admissionWarn ? 'is-warn' : ''}">
        Допуск до
        <b>${esc(formatDate(v.admitted_until))}</b>
        ${admissionWarnHtml}
      </div>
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
    const pos = selectedOverview?.position
    if (!pos) return
    map.easeTo({
      center: [pos.longitude, pos.latitude],
      zoom: Math.max(map.getZoom(), 16),
      padding: getFocusMapPadding(),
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

  renderIcons()
}

function getFocusMapPadding() {
  if (mobileMedia.matches) {
    return {
      bottom: Math.round(window.innerHeight * 0.44),
      top: 64,
      left: 24,
      right: 56,
    }
  }
  return { top: 48, right: 64, bottom: 48, left: 48 }
}

function updateOpenDetailLive() {
  if (selectedVehicleId === null || !selectedOverview) return
  const liveItem = nearbyItems.find(item => item.vehicle_id === selectedVehicleId)
  if (!liveItem) return

  const hadPos = Boolean(selectedOverview.position)
  selectedOverview.position = {
    ...(selectedOverview.position || {}),
    vehicle_id: liveItem.vehicle_id,
    latitude: liveItem.latitude,
    longitude: liveItem.longitude,
    generated_at: liveItem.generated_at,
    revision: liveItem.revision,
  }

  if (!hadPos) {
    renderVehicleDetailCard(selectedOverview)
    return
  }

  const coordsEl = vehicleDetailEl.querySelector('[data-live-coords]')
  if (coordsEl) {
    coordsEl.textContent = `${liveItem.latitude.toFixed(5)}, ${liveItem.longitude.toFixed(5)}`
  }

  const speedEl = vehicleDetailEl.querySelector('[data-live-speed]')
  if (speedEl) {
    speedEl.textContent = formatTelemetrySpeedStatus(vehicleTelemetry.get(selectedVehicleId))
  }

  const stopEl = vehicleDetailEl.querySelector('[data-live-stop]')
  const route = getRouteForVehicle(selectedVehicleId)
  if (stopEl && route) {
    const nearest = findNearestStop(route, liveItem.latitude, liveItem.longitude)
    if (nearest) {
      stopEl.innerHTML = `${esc(nearest.stop.name)} <span class="telemetry-stop-dist">· ${esc(formatMeters(nearest.distanceM))}</span>`
    }
  }

  const absEl = vehicleDetailEl.querySelector('[data-live-ts-abs]')
  if (absEl) {
    absEl.textContent = formatTimestamp(liveItem.generated_at)
  }

  const age = getAgeInfo(liveItem.generated_at)
  const cardAgeEl = vehicleDetailEl.querySelector('[data-card-ts]')
  if (cardAgeEl) {
    cardAgeEl.dataset.cardTs = liveItem.generated_at
    cardAgeEl.textContent = age.text
  }

  const lagWrap = vehicleDetailEl.querySelector('[data-live-lag]')
  if (lagWrap) {
    const html = renderLagBadgeHtml(age)
    lagWrap.innerHTML = html
    lagWrap.hidden = !html
  }

  const revEl = vehicleDetailEl.querySelector('[data-live-rev]')
  if (revEl) {
    revEl.textContent = String(liveItem.revision ?? '')
  }
}

async function openVehicleOverview(vehicleId, { pan = false, silentLog = false } = {}) {
  const id = Number(vehicleId)
  if (!Number.isInteger(id) || id <= 0) return

  const seq = ++overviewSeq
  selectedVehicleId = id
  selectedOverview = null
  syncSidebarLayout()
  updateActiveRouteLayers()

  vehicleDetailEl.innerHTML = `
    ${renderDetailChrome()}
    <div class="detail-sub">Загрузка карточки машины №${esc(id)}…</div>
  `
  bindDetailClose()
  renderIcons()
  renderFleet({ fit: false })

  const res = await apiFetch(`/vehicles/${encodeURIComponent(id)}/overview`)
  if (seq !== overviewSeq) return

  if (!res.ok) {
    const friendly =
      res.status === 404
        ? `Машина №${id} не найдена в базе парка.`
        : res.error
    if (!silentLog && res.status === 404) {
      addShiftLog(`Машина №${id} не найдена`, { tone: 'warning' })
    }
    syncUrlState()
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
  syncUrlState()
  if (!silentLog) {
    addShiftLog(`Открыта машина №${id}`, { tone: 'info' })
  }

  const p = overview.position
  if (p) {
    updateTelemetryFromPoint(p.vehicle_id, p)
    if (pan && Math.abs(p.latitude) <= 85) {
      map.easeTo({
        center: [p.longitude, p.latitude],
        zoom: Math.max(map.getZoom(), 15.2),
        padding: getFocusMapPadding(),
        duration: prefersReducedMotion ? 0 : 420,
      })
    }
  }

  renderVehicleDetailCard(overview)
  updateActiveRouteLayers()
  renderFleet({ fit: false })
}

function closeVehicleDetail() {
  const prevId = selectedVehicleId
  selectedVehicleId = null
  selectedOverview = null
  syncSidebarLayout()
  syncUrlState()
  vehicleDetailEl.innerHTML = ''
  updateActiveRouteLayers()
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
$('#map-locate')?.addEventListener('click', () => moveCenter(ORIGIN))
$('#here').addEventListener('click', () => {
  const c = map.getCenter()
  moveCenter({ lat: c.lat, lng: c.lng })
})
$('#fleet-refresh').addEventListener('click', () => loadNearby({ fit: false }))
radiusEl.addEventListener('change', () => {
  syncUrlState()
  loadNearby({ fit: true, updateCircle: true })
})
searchEl.addEventListener('input', () => renderFleet({ fit: false }))

$('#fleet-search-form').addEventListener('submit', e => {
  e.preventDefault()
  const q = searchEl.value.trim()
  if (/^\d+$/.test(q) && Number(q) > 0) {
    openVehicleOverview(Number(q), { pan: true })
    return
  }
  const stops = searchStopsByQuery(q)
  if (stops.length) {
    openStopBoard(stops[0], { fly: true })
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

// Clickable stops on the active route
map.on('mouseenter', 'nsk-route-stops-circle', () => {
  map.getCanvas().style.cursor = 'pointer'
})
map.on('mouseleave', 'nsk-route-stops-circle', () => {
  map.getCanvas().style.cursor = ''
})
map.on('click', 'nsk-route-stops-circle', e => {
  const feature = e.features?.[0]
  if (!feature) return
  const props = feature.properties || {}
  const coords = feature.geometry?.coordinates || []
  openStopBoard({
    name: props.name || 'Остановка',
    lat: Number(props.lat ?? coords[1]),
    lng: Number(props.lng ?? coords[0]),
  })
})

map.on('move', spreadOverlappingPins)
map.on('zoom', spreadOverlappingPins)
map.on('pitch', spreadOverlappingPins)
map.on('rotate', () => {
  syncCompassUI()
  updateAllMarkerHeadings()
  spreadOverlappingPins()
})
map.on('moveend', () => {
  syncCompassUI()
  updateAllMarkerHeadings()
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
  styleReady = true
  ensureSearchAreaLayers()
  ensureRouteLayers()
  sync3DLayerVisibility()
  spreadOverlappingPins()
})

async function applyVectorStyle({ fitInitial = false } = {}) {
  const { style, offline } = await loadRussianVectorStyle({ isDark: isDarkMap })
  tileErrorEl.hidden = !offline
  styleReady = false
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
  if (e.key === 'Escape') {
    if (!shiftLogPopoverEl.hidden) {
      setShiftLogOpen(false)
      shiftLogToggleEl.focus()
      return
    }
    if (selectedStop) {
      closeStopBoard()
      return
    }
    if (
      activeTabId === 'tab-fleet' &&
      selectedVehicleId !== null &&
      e.target !== searchEl
    ) {
      closeVehicleDetail()
    }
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
    showToast({
      title: `Не удалось выпустить наряд #${dutyIdRaw}`,
      detail: friendly,
      tone: 'error',
    })
    addShiftLog(`Ошибка выпуска наряда #${dutyIdRaw}`, { tone: 'error' })
    return
  }

  showBanner(
    releaseResultEl,
    'success',
    `<span><code class="inspector-only">HTTP ${res.status} · ${esc(res.data.status)}</code> Наряд #${esc(res.data.duty_id)} выпущен на линию.</span>`
  )
  showToast({
    title: `Выпущен наряд #${res.data.duty_id}`,
    detail: 'Наряд переведён в работу — можно обновить сводку',
    tone: 'success',
  })
  addShiftLog(`Выпущен наряд #${res.data.duty_id}`, { tone: 'success' })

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
    showToast({
      title: `Ошибка осмотра прибора №${deviceIdRaw}`,
      detail: res.error,
      tone: 'error',
    })
    addShiftLog(`Ошибка осмотра прибора №${deviceIdRaw}`, { tone: 'error' })
    return
  }

  const outcomeSummary =
    outcome === 'pass'
      ? 'Исправно'
      : symptomIds.includes('000000000000000000000002')
        ? 'Нет ответа'
        : 'Неисправность'

  showBanner(
    inspResultEl,
    'success',
    `<span><code class="inspector-only">HTTP ${res.status} · id = ${esc(res.data.id)}</code> Осмотр прибора №${esc(deviceIdRaw)} сохранён.</span>`
  )
  showToast({
    title: `Осмотр прибора №${deviceIdRaw} сохранён`,
    detail: outcomeSummary,
    tone: 'success',
  })
  addShiftLog(`Осмотр прибора №${deviceIdRaw} — ${outcomeSummary}`, { tone: 'success' })

  loadSymptoms()
})

/* =========================
   Initial Boot & URL Restoration
   ========================= */
function restoreInitialUrlState() {
  const params = new URLSearchParams(window.location.search)

  const inspParam = params.get('inspector')
  if (inspParam === '1' || inspParam === 'true') {
    setInspectorMode(true)
  }

  const radiusParam = params.get('radius')
  if (radiusParam && Array.from(radiusEl.options).some(opt => opt.value === radiusParam)) {
    radiusEl.value = radiusParam
  }

  const kindParam = params.get('kind')
  if (kindParam && KIND_META[kindParam]) {
    selectedKind = kindParam
  }

  const routeParam = params.get('route')
  if (routeParam) {
    selectedRouteId = routeParam
  }

  const tabParam = params.get('tab')
  const initialTabId = PARAM_TO_TAB[tabParam] || 'tab-fleet'

  const vehicleParam = params.get('vehicle')
  const parsedVehicle = vehicleParam && /^\d+$/.test(vehicleParam) ? Number(vehicleParam) : null
  const initialVehicleId = parsedVehicle && parsedVehicle > 0 ? parsedVehicle : null

  return { initialTabId, initialVehicleId }
}

loadShiftLogFromSession()
renderShiftLog()
renderIcons()
sync3DButtonUI()
syncLiveButtonUI()
syncCompassUI()
syncInspCustomFieldsVisibility()
updateCenterLabel()

const { initialTabId, initialVehicleId } = restoreInitialUrlState()
syncSidebarLayout()

isBooting = false
activateTab(initialTabId)
applyVectorStyle({ fitInitial: !initialVehicleId })
loadRoutesDataset()
loadNearby({ fit: false, updateCircle: true })

if (initialVehicleId !== null) {
  openVehicleOverview(initialVehicleId, { pan: true, silentLog: true })
}

// Read-only diagnostic snapshot for automated E2E verification (no mutations, no secrets)
Object.defineProperty(window, '__DISPATCH_DEBUG__', {
  configurable: false,
  enumerable: false,
  value: Object.freeze({
    getMarkersState() {
      const out = []
      for (const entry of vehicleMarkers.values()) {
        const tel = vehicleTelemetry.get(entry.id)
        out.push({
          id: entry.id,
          lat: entry.lat,
          lng: entry.lng,
          toLat: entry.toLat,
          toLng: entry.toLng,
          animating: animatingMarkers.has(entry),
          motionMode: entry.motionPath ? entry.motionPath.mode : null,
          continuousHeading: entry.continuousHeading,
          headingDeg: tel ? tel.headingDeg : null,
          lagState: entry.lagState,
          speedKmh: tel ? tel.speedKmh : null,
          moving: tel ? tel.moving : null,
          isSnapback: tel ? Boolean(tel.isSnapback) : false,
          motionHint: tel ? tel.motionHint : null,
        })
      }
      return out
    },
    getStats() {
      return {
        nearbyCount: nearbyItems.length,
        markerCount: vehicleMarkers.size,
        animatingCount: animatingMarkers.size,
        routesLoaded: routesList.length,
        activeRouteId: getActiveHighlightedRoute()?.id || null,
        selectedKind,
        selectedRouteId,
        selectedVehicleId,
        selectedStopName: selectedStop?.name || null,
        liveEnabled,
        styleReady,
        activeTabId,
      }
    },
  }),
})

