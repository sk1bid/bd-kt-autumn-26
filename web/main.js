import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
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
} from 'lucide'
import './style.css'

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

const ORIGIN = L.latLng(55.0302, 82.9204)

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

/* API status & transport layer */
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

/* Tabs */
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
    requestAnimationFrame(() => map.invalidateSize())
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
   Tab 1: Fleet & Leaflet Map
   ========================= */
const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

const map = L.map('map', {
  zoomControl: false,
  zoomSnap: 1,
  zoomDelta: 1,
  zoomAnimation: !prefersReducedMotion,
  fadeAnimation: !prefersReducedMotion,
  markerZoomAnimation: !prefersReducedMotion,
  wheelDebounceTime: 80,
  wheelPxPerZoomLevel: 120,
}).setView(ORIGIN, 15)

L.control
  .zoom({ position: 'topright', zoomInTitle: 'Приблизить', zoomOutTitle: 'Отдалить' })
  .addTo(map)

L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  keepBuffer: 4,
  updateWhenZooming: false,
  updateWhenIdle: true,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
})
  .on('loading', () => {
    $('#tile-error').hidden = true
  })
  .on('tileerror', () => {
    $('#tile-error').hidden = false
  })
  .addTo(map)

L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map)

const circleLayer = L.layerGroup().addTo(map)
const markerLayer = L.layerGroup().addTo(map)
const rowsEl = $('#rows')
const cardEl = $('#vehicle-card')
const filterEl = $('#fleet-filter')
const radiusEl = $('#radius')
const fleetErrorEl = $('#fleet-error')
const overviewIdEl = $('#overview-id')

let searchCenter = ORIGIN
let nearbyItems = []
let renderedMarkers = []
let selectedVehicleId = null
let selectedOverview = null
let nearbySeq = 0
let overviewSeq = 0

const BUS_ICON = '<i data-lucide="bus-front" aria-hidden="true"></i>'
const CLOCK_ICON = '<i data-lucide="clock" aria-hidden="true"></i>'
const PIN_ICON = '<i data-lucide="map-pin" aria-hidden="true"></i>'

function updateCenterLabel() {
  $('#center-coords').textContent = `${searchCenter.lat.toFixed(4)}, ${searchCenter.lng.toFixed(4)}`
  const isOrigin =
    Math.abs(searchCenter.lat - ORIGIN.lat) < 1e-5 &&
    Math.abs(searchCenter.lng - ORIGIN.lng) < 1e-5
  $('#home span').textContent = isOrigin ? 'Площадь Ленина' : 'Вернуть центр'
}

function updateSearchCircle({ fit = false } = {}) {
  const radiusKm = Number(radiusEl.value) || 1
  const radiusMeters = radiusKm * 1000

  circleLayer.clearLayers()

  const area = L.circle(searchCenter, {
    radius: radiusMeters,
    color: '#336bd0',
    weight: 1.5,
    dashArray: '6 6',
    fillOpacity: 0.05,
    interactive: false,
  }).addTo(circleLayer)

  L.circleMarker(searchCenter, {
    radius: 7,
    weight: 3,
    color: 'white',
    fillOpacity: 1,
    fillColor: '#165bcc',
    interactive: false,
  }).addTo(circleLayer)

  if (fit) {
    map.fitBounds(area.getBounds(), {
      padding: [54, 66],
      animate: !prefersReducedMotion,
    })
  }
}

function spreadOverlappingPins() {
  if (!renderedMarkers.length) return
  const points = renderedMarkers.map(entry => ({
    ...entry,
    pt: map.latLngToContainerPoint(entry.latLng),
    ox: 0,
    oy: 0,
  }))

  // Sort left-to-right, then by id for deterministic spread
  points.sort((a, b) => a.pt.x - b.pt.x || a.id - b.id)

  const MIN_DX = 68
  const MIN_DY = 34
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const a = points[i]
      const b = points[j]
      const dx = (b.pt.x + b.ox) - (a.pt.x + a.ox)
      const dy = Math.abs((b.pt.y + b.oy) - (a.pt.y + a.oy))
      if (Math.abs(dx) < MIN_DX && dy < MIN_DY) {
        const push = Math.ceil((MIN_DX - Math.abs(dx)) / 2)
        a.ox -= push
        b.ox += push
      }
    }
  }

  for (const p of points) {
    const el = p.marker.getElement()
    if (!el) continue
    el.style.setProperty('--ox', `${p.ox}px`)
    el.style.setProperty('--oy', `${p.oy}px`)
  }
}

function renderFleet({ fit = false, focus = false, updateCircle = false } = {}) {
  const filterQuery = filterEl.value.trim()

  if (updateCircle || fit || circleLayer.getLayers().length === 0) {
    updateSearchCircle({ fit })
  }

  markerLayer.clearLayers()
  renderedMarkers = []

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
      <b>${BUS_ICON}${esc(id)}</b>
      <span>${esc(formatDistance(item.distance_km))}</span>
      <span class="age-cell ${age.old ? 'old' : ''}" data-ts="${esc(item.generated_at)}">${age.old ? CLOCK_ICON : ''}${esc(age.text)}</span>
    `
    rowsEl.append(row)

    const latLng = L.latLng(item.latitude, item.longitude)
    const marker = L.marker(latLng, {
      keyboard: false,
      bubblingMouseEvents: false,
      zIndexOffset: active ? 1000 : 0,
      icon: L.divIcon({
        className: 'pin',
        iconSize: [0, 0],
        html: `<div class="${active ? 'chosen' : ''}">${BUS_ICON}${esc(id)}${
          age.old ? `<span>${CLOCK_ICON}${esc(age.text)}</span>` : ''
        }</div>`,
      }),
    }).addTo(markerLayer)

    renderedMarkers.push({ id, latLng, marker })

    const selectVehicle = () => openVehicleOverview(id, { pan: true, focusRow: true })
    row.addEventListener('click', selectVehicle)
    marker.on('click', selectVehicle)

    const setHover = on => marker.getElement()?.classList.toggle('hover', on)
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
    const latLng = L.latLng(p.latitude, p.longitude)
    const marker = L.marker(latLng, {
      keyboard: false,
      bubblingMouseEvents: false,
      zIndexOffset: 1000,
      icon: L.divIcon({
        className: 'pin',
        iconSize: [0, 0],
        html: `<div class="chosen">${BUS_ICON}${esc(p.vehicle_id)}</div>`,
      }),
    }).addTo(markerLayer)
    renderedMarkers.push({ id: p.vehicle_id, latLng, marker })
    marker.on('click', () => openVehicleOverview(p.vehicle_id, { pan: true }))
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

function renderCardHeader(kickerHtml) {
  return `
    <div class="card-top">
      <div class="card-kicker">${kickerHtml}</div>
      <button id="card-close" type="button" class="card-close" aria-label="Закрыть карточку">
        <i data-lucide="x" aria-hidden="true"></i>
      </button>
    </div>
  `
}

function bindCardClose() {
  $('#card-close')?.addEventListener('click', closeVehicleCard)
}

async function openVehicleOverview(vehicleId, { pan = false, focusRow = false } = {}) {
  const id = Number(vehicleId)
  if (!Number.isInteger(id) || id <= 0) {
    cardEl.hidden = false
    cardEl.innerHTML = `
      ${renderCardHeader('<span>Карточка транспорта</span>')}
      <div id="card-error" class="banner error" role="alert">Введите положительный числовой ID машины.</div>
    `
    bindCardClose()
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
  bindCardClose()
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
    bindCardClose()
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
        <div class="pos-line">
          ${PIN_ICON}
          <span class="mono">${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}</span>
        </div>
        <div class="pos-meta">
          Время: ${esc(formatTimestamp(p.generated_at))} (<span data-card-ts="${esc(p.generated_at)}">${esc(age.text)}</span>) · Ревизия #${esc(p.revision)}
        </div>
      </div>
    `
    if (pan && Math.abs(p.latitude) <= 85) {
      map.panInside([p.latitude, p.longitude], {
        padding: [88, 98],
        animate: !prefersReducedMotion,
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
      <div>Вместимость<b>${esc(v.capacity)} мест</b></div>
      <div>Допуск до<b>${esc(formatDate(v.admitted_until))}</b></div>
    </div>
  `
  bindCardClose()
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

function moveCenter(latLng) {
  searchCenter = L.latLng(latLng.lat, latLng.lng)
  $('#here').hidden = true
  updateCenterLabel()
  loadNearby({ fit: true, updateCircle: true })
}

$('#home').addEventListener('click', () => moveCenter(ORIGIN))
$('#here').addEventListener('click', () => moveCenter(map.getCenter()))
$('#fleet-refresh').addEventListener('click', () => loadNearby({ fit: false }))
radiusEl.addEventListener('change', () => loadNearby({ fit: true, updateCircle: true }))
filterEl.addEventListener('input', () => renderFleet({ fit: false }))

$('#overview-form').addEventListener('submit', e => {
  e.preventDefault()
  openVehicleOverview(overviewIdEl.value.trim(), { pan: true })
})

map.on('dragend', () => {
  $('#here').hidden = map.getCenter().distanceTo(searchCenter) < 40
})
map.on('zoomend', spreadOverlappingPins)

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
        <td class="num">${esc(row.count)}</td>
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
updateCenterLabel()
loadNearby({ fit: true })
