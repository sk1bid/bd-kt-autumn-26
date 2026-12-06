export const MIN_MOVE_M = 2.5
export const MIN_HEADING_MOVE_M = 9
export const SNAPBACK_MAX_DIST_M = 95
export const SNAPBACK_ANGLE_DEG = 135
export const TELEPORT_DIST_M = 280
export const MAX_PLAUSIBLE_KMH = 105

export const LAG_DELAYED_SEC = 30
export const LAG_STALE_SEC = 120
export const LAG_LOST_SEC = 300

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function pluralRu(n, one, few, many) {
  const abs = Math.abs(Math.trunc(Number(n) || 0))
  const mod100 = abs % 100
  const mod10 = abs % 10
  if (mod100 >= 11 && mod100 <= 19) return many
  if (mod10 === 1) return one
  if (mod10 >= 2 && mod10 <= 4) return few
  return many
}

export function normalizeStopName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"']/g, '')
    .replace(/\s*\(т\)\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isValidCoord(lat, lng) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  )
}

export function haversineMeters(a, b) {
  if (!a || !b || !isValidCoord(Number(a.lat), Number(a.lng)) || !isValidCoord(Number(b.lat), Number(b.lng))) {
    return NaN
  }
  const toRad = deg => (deg * Math.PI) / 180
  const R = 6_371_000
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function computeBearingDeg(a, b) {
  if (!a || !b || !isValidCoord(Number(a.lat), Number(a.lng)) || !isValidCoord(Number(b.lat), Number(b.lng))) {
    return null
  }
  if (Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lng - b.lng) < 1e-9) {
    return null
  }
  const toRad = deg => (deg * Math.PI) / 180
  const toDeg = rad => (rad * 180) / Math.PI
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const dLng = toRad(b.lng - a.lng)
  const y = Math.sin(dLng) * Math.cos(lat2)
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng)
  return (toDeg(Math.atan2(y, x)) + 360) % 360
}

export function normalizeAngleDeg(deg) {
  if (deg === null || deg === undefined || deg === '' || !Number.isFinite(Number(deg))) {
    return null
  }
  return ((Number(deg) % 360) + 360) % 360
}

export function shortestAngleDeltaDeg(from, to) {
  const a = normalizeAngleDeg(from)
  const b = normalizeAngleDeg(to)
  if (a === null || b === null) return 0
  let delta = ((b - a + 540) % 360) - 180
  if (delta <= -180) delta += 360
  return delta
}

export function unwrapAngleDeg(prevContinuous, targetDeg) {
  const target = normalizeAngleDeg(targetDeg)
  if (target === null) {
    return Number.isFinite(prevContinuous) ? prevContinuous : null
  }
  if (prevContinuous === null || prevContinuous === undefined || !Number.isFinite(prevContinuous)) {
    return target
  }
  return prevContinuous + shortestAngleDeltaDeg(prevContinuous, target)
}

export function classifyTelemetryLag(generatedAt, nowMs = Date.now()) {
  const ts = typeof generatedAt === 'number' ? generatedAt : Date.parse(generatedAt)
  if (!Number.isFinite(ts)) {
    return {
      lagState: 'lost',
      seconds: null,
      text: '—',
      detailText: 'Нет сигнала',
      warn: true,
      old: true,
      futureSkew: false,
    }
  }

  const rawSec = Math.round((nowMs - ts) / 1000)
  const futureSkew = rawSec < 0
  const seconds = Math.max(0, rawSec)

  let text
  if (seconds === 0) {
    text = 'только что'
  } else if (seconds < 60) {
    text = `${seconds} сек назад`
  } else if (seconds < 3600) {
    text = `${Math.floor(seconds / 60)} мин назад`
  } else {
    text = `${Math.floor(seconds / 3600)} ч назад`
  }

  if (seconds < LAG_DELAYED_SEC) {
    return {
      lagState: 'fresh',
      seconds,
      text,
      detailText: 'Свежий сигнал',
      warn: false,
      old: false,
      futureSkew,
    }
  }

  if (seconds < LAG_STALE_SEC) {
    const lagLabel = seconds < 60 ? `${seconds} сек` : `${Math.floor(seconds / 60)} мин`
    return {
      lagState: 'delayed',
      seconds,
      text,
      detailText: `Задержка сигнала · ${lagLabel}`,
      warn: false,
      old: false,
      futureSkew,
    }
  }

  if (seconds < LAG_LOST_SEC) {
    const mins = Math.floor(seconds / 60)
    return {
      lagState: 'stale',
      seconds,
      text,
      detailText: `Устаревший сигнал · ${mins} мин`,
      warn: true,
      old: false,
      futureSkew,
    }
  }

  const mins = Math.floor(seconds / 60)
  return {
    lagState: 'lost',
    seconds,
    text,
    detailText: `Сигнал устарел · ${mins} мин`,
    warn: true,
    old: true,
    futureSkew,
  }
}

export function getAdmissionWarning(isoDate, nowMs = Date.now()) {
  if (!isoDate) return null
  const expiryMs = Date.parse(`${isoDate}T23:59:59`)
  if (Number.isNaN(expiryMs)) return null
  const daysLeft = Math.ceil((expiryMs - nowMs) / 86_400_000)
  if (daysLeft < 0) {
    return { tone: 'danger', text: 'Допуск истёк', daysLeft }
  }
  if (daysLeft <= 30) {
    return { tone: 'warn', text: 'Допуск скоро истекает', daysLeft }
  }
  return null
}

function getSegmentBearingAt(coords, idx) {
  const n = coords.length
  if (n < 2) return null
  const a = { lat: coords[idx][1], lng: coords[idx][0] }
  for (let step = 1; step <= Math.min(4, n - 1); step++) {
    const nextIdx = (idx + step) % n
    const b = { lat: coords[nextIdx][1], lng: coords[nextIdx][0] }
    const bearing = computeBearingDeg(a, b)
    if (bearing !== null) return bearing
  }
  return null
}

export function projectPointToRoute(route, lat, lng, preferredHeadingDeg = null) {
  const coords = route?.coordinates
  if (!Array.isArray(coords) || !coords.length || !isValidCoord(lat, lng)) {
    return null
  }

  const hasPref = normalizeAngleDeg(preferredHeadingDeg) !== null
  const pt = { lat, lng }
  let minDistM = Infinity
  const dists = new Float64Array(coords.length)

  for (let i = 0; i < coords.length; i++) {
    const d = haversineMeters(pt, { lat: coords[i][1], lng: coords[i][0] })
    dists[i] = d
    if (d < minDistM) minDistM = d
  }

  if (!hasPref) {
    let bestIdx = 0
    for (let i = 0; i < coords.length; i++) {
      if (dists[i] === minDistM) {
        bestIdx = i
        break
      }
    }
    return {
      index: bestIdx,
      distM: minDistM,
      headingDeg: getSegmentBearingAt(coords, bestIdx),
    }
  }

  // Direction-aware selection on two-way avenues (opposite lanes are ~10-24m apart):
  // prefer segment aligned with preferredHeadingDeg without pulling in cross-streets 40-55m away.
  const candidateRadiusM = minDistM + 26
  let bestIdx = 0
  let bestScore = Infinity
  let bestHeading = null

  for (let i = 0; i < coords.length; i++) {
    if (dists[i] > candidateRadiusM) continue
    const segHeading = getSegmentBearingAt(coords, i)
    const angleDiff =
      segHeading !== null ? Math.abs(shortestAngleDeltaDeg(preferredHeadingDeg, segHeading)) : 90
    const score = dists[i] + (angleDiff / 180) * 140
    if (score < bestScore) {
      bestScore = score
      bestIdx = i
      bestHeading = segHeading
    }
  }

  return {
    index: bestIdx,
    distM: dists[bestIdx],
    headingDeg: bestHeading,
  }
}

export function findNearestCoordIndex(route, lat, lng, preferredHeadingDeg = null) {
  const proj = projectPointToRoute(route, lat, lng, preferredHeadingDeg)
  return proj ? proj.index : -1
}

export function estimateRouteHeadingDeg(route, lat, lng, preferredHeadingDeg = null) {
  const proj = projectPointToRoute(route, lat, lng, preferredHeadingDeg)
  return proj ? proj.headingDeg : null
}

export function buildRouteCumDist(route) {
  const coords = route?.coordinates
  if (!Array.isArray(coords) || !coords.length) {
    return { cumDistM: new Float64Array(0), totalDistM: 0 }
  }
  const cumDistM = new Float64Array(coords.length)
  let acc = 0
  for (let i = 1; i < coords.length; i++) {
    acc += haversineMeters(
      { lat: coords[i - 1][1], lng: coords[i - 1][0] },
      { lat: coords[i][1], lng: coords[i][0] }
    )
    cumDistM[i] = acc
  }
  const closing =
    coords.length > 2
      ? haversineMeters(
          { lat: coords[coords.length - 1][1], lng: coords[coords.length - 1][0] },
          { lat: coords[0][1], lng: coords[0][0] }
        )
      : 0
  return { cumDistM, totalDistM: acc + closing }
}

export function computeForwardDistanceM(cumDistM, totalDistM, vehIdx, stopIdx) {
  if (!cumDistM?.length || vehIdx < 0 || stopIdx < 0) return Infinity
  const safeVeh = Math.min(cumDistM.length - 1, Math.max(0, vehIdx))
  const safeStop = Math.min(cumDistM.length - 1, Math.max(0, stopIdx))
  let diff = cumDistM[safeStop] - cumDistM[safeVeh]
  if (diff < -120) {
    diff += totalDistM
  } else if (diff < 0) {
    diff = 0
  }
  return diff
}

export function findNearestStop(route, lat, lng) {
  if (!route?.stops?.length || !isValidCoord(lat, lng)) {
    return null
  }
  const pos = { lat, lng }
  let best = null
  let bestDist = Infinity
  for (const stop of route.stops) {
    const d = haversineMeters(pos, { lat: stop.lat, lng: stop.lng })
    if (d < bestDist) {
      bestDist = d
      best = stop
    }
  }
  return best ? { stop: best, distanceM: Math.round(bestDist) } : null
}

/**
 * Computes next vehicle telemetry state with GPS jitter deadband,
 * anti-snapback 180° reversal protection, teleport / impossible-speed guard,
 * and direction-aware route heading estimation.
 */
export function computeNextTelemetry(prev, incoming, route = null, nowMs = Date.now()) {
  const lat = Number(incoming?.latitude)
  const lng = Number(incoming?.longitude)
  if (!isValidCoord(lat, lng)) {
    return prev ? { ...prev, ignored: true, motionHint: 'hold', isSnapback: false } : null
  }

  const rawRev = incoming?.revision
  const rev =
    rawRev !== null && rawRev !== undefined && rawRev !== '' && Number.isFinite(Number(rawRev))
      ? Number(rawRev)
      : null

  const parsedTs = Date.parse(incoming?.generated_at)
  const obsTimeMs = Number.isFinite(parsedTs) ? parsedTs : nowMs
  const lag = classifyTelemetryLag(incoming?.generated_at, nowMs)

  // Initial observation: route-tangent heading is a visual hint until confirmed by real motion
  if (!prev) {
    const initialHeading = estimateRouteHeadingDeg(route, lat, lng, null)
    return {
      lat,
      lng,
      revision: rev,
      timeMs: obsTimeMs,
      generatedAt: incoming?.generated_at || null,
      observedAtMs: nowMs,
      headingDeg: initialHeading,
      headingTrusted: false,
      speedKmh: null,
      moving: null,
      motionHint: 'snap',
      isSnapback: false,
      ignored: false,
      lag,
    }
  }

  // Reject older revisions (out-of-order / stale packet)
  if (rev !== null && prev.revision !== null && rev < prev.revision) {
    return {
      ...prev,
      ignored: true,
      motionHint: 'hold',
      isSnapback: false,
      lag: classifyTelemetryLag(prev.generatedAt ?? prev.timeMs, nowMs),
    }
  }

  const distM = haversineMeters({ lat: prev.lat, lng: prev.lng }, { lat, lng })

  // Duplicate revision with no movement
  if (rev !== null && prev.revision !== null && rev === prev.revision && distM < 0.5) {
    return {
      ...prev,
      ignored: true,
      motionHint: 'hold',
      isSnapback: false,
      lag,
    }
  }

  // Time delta calculation with safe fallback against dt <= 0
  const rawDtSec = (obsTimeMs - prev.timeMs) / 1000
  const wallDtSec = (nowMs - prev.observedAtMs) / 1000
  let dtSec = rawDtSec
  if (!Number.isFinite(dtSec) || dtSec <= 0.25 || dtSec > 120) {
    if (Number.isFinite(wallDtSec) && wallDtSec > 0.25 && wallDtSec <= 120) {
      dtSec = wallDtSec
    } else {
      dtSec = 3
    }
  }

  // 1. GPS Jitter Deadband (< 2.5m or < 9m noise while stationary/slow):
  // Keep anchor coordinates & heading stable so urban GLONASS noise never spins the pin or fakes speed.
  if (distM < MIN_MOVE_M || distM < MIN_HEADING_MOVE_M) {
    return {
      ...prev,
      revision: rev !== null ? rev : prev.revision,
      timeMs: obsTimeMs >= prev.timeMs ? obsTimeMs : prev.timeMs,
      generatedAt: incoming?.generated_at || prev.generatedAt,
      observedAtMs: nowMs,
      speedKmh: 0,
      moving: false,
      motionHint: 'hold',
      isSnapback: false,
      ignored: false,
      lag,
    }
  }

  // 2. Teleport / Impossible-Speed Guard (> 280m or > 105 km/h):
  // Snap cleanly instead of flying across buildings at 1800 km/h.
  const impliedKmh = (distM / dtSec) * 3.6
  if (distM > TELEPORT_DIST_M || impliedKmh > MAX_PLAUSIBLE_KMH) {
    const snappedHeading =
      estimateRouteHeadingDeg(route, lat, lng, prev.headingDeg) ?? prev.headingDeg
    return {
      lat,
      lng,
      revision: rev !== null ? rev : prev.revision,
      timeMs: obsTimeMs,
      generatedAt: incoming?.generated_at || null,
      observedAtMs: nowMs,
      headingDeg: snappedHeading,
      headingTrusted: false,
      speedKmh: null,
      moving: null,
      motionHint: 'snap',
      isSnapback: false,
      ignored: false,
      lag,
    }
  }

  const moveBearing = computeBearingDeg({ lat: prev.lat, lng: prev.lng }, { lat, lng })

  // 3. Anti-Snapback / 180° Reversal Guard:
  // Only engages once heading was confirmed by real motion (`prev.headingTrusted`),
  // so a two-way street's unverified initial guess never blocks the vehicle's true first step.
  if (
    prev.headingTrusted &&
    prev.headingDeg !== null &&
    moveBearing !== null &&
    distM < SNAPBACK_MAX_DIST_M
  ) {
    const angleDiff = Math.abs(shortestAngleDeltaDeg(prev.headingDeg, moveBearing))
    if (angleDiff > SNAPBACK_ANGLE_DEG) {
      return {
        ...prev,
        revision: rev !== null ? rev : prev.revision,
        timeMs: obsTimeMs >= prev.timeMs ? obsTimeMs : prev.timeMs,
        generatedAt: incoming?.generated_at || prev.generatedAt,
        observedAtMs: nowMs,
        speedKmh: 0,
        moving: false,
        motionHint: 'hold',
        isSnapback: true,
        ignored: false,
        lag,
      }
    }
  }

  // 4. Normal plausible motion along street
  const smoothedSpeed =
    prev.speedKmh !== null && Number.isFinite(prev.speedKmh)
      ? impliedKmh * 0.65 + prev.speedKmh * 0.35
      : impliedKmh
  const headingDeg = moveBearing !== null ? moveBearing : prev.headingDeg

  return {
    lat,
    lng,
    revision: rev !== null ? rev : prev.revision,
    timeMs: obsTimeMs,
    generatedAt: incoming?.generated_at || null,
    observedAtMs: nowMs,
    headingDeg,
    headingTrusted: moveBearing !== null ? true : Boolean(prev.headingTrusted),
    speedKmh: smoothedSpeed,
    moving: smoothedSpeed >= 3,
    motionHint: 'animate',
    isSnapback: false,
    ignored: false,
    lag,
  }
}

function buildPolylineMetrics(points) {
  const cumDistM = new Float64Array(points.length)
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += haversineMeters(points[i - 1], points[i])
    cumDistM[i] = total
  }
  return { cumDistM, totalDistM: total }
}

/**
 * Builds a smooth motion path between `from` and `to`.
 * When both points project near the route polyline, traces actual route vertices
 * with strict monotonic forward trimming so the path never overshoots `to`
 * and reverses 180° on the final segment.
 */
export function buildMotionPath(
  from,
  to,
  route = null,
  headingDeg = null,
  { maxDistM = TELEPORT_DIST_M, maxRouteOffsetM = 65 } = {}
) {
  if (!isValidCoord(from?.lat, from?.lng) || !isValidCoord(to?.lat, to?.lng)) {
    return {
      mode: 'snap',
      points: isValidCoord(to?.lat, to?.lng) ? [to] : [],
      cumDistM: new Float64Array(0),
      totalDistM: 0,
      chordBearing: null,
    }
  }

  const directDistM = haversineMeters(from, to)
  const chordBearing = computeBearingDeg(from, to)
  if (!Number.isFinite(directDistM) || directDistM < 0.5) {
    return {
      mode: 'hold',
      points: [to],
      cumDistM: new Float64Array([0]),
      totalDistM: 0,
      chordBearing,
    }
  }

  if (directDistM > maxDistM) {
    return {
      mode: 'snap',
      points: [to],
      cumDistM: new Float64Array([0]),
      totalDistM: directDistM,
      chordBearing,
    }
  }

  const coords = route?.coordinates
  if (Array.isArray(coords) && coords.length >= 2) {
    const moveHeading = headingDeg ?? chordBearing
    const fromProj = projectPointToRoute(route, from.lat, from.lng, moveHeading)
    const toProj = projectPointToRoute(route, to.lat, to.lng, moveHeading)

    if (
      fromProj &&
      toProj &&
      fromProj.distM <= maxRouteOffsetM &&
      toProj.distM <= maxRouteOffsetM
    ) {
      const n = coords.length
      const stepsForward = (toProj.index - fromProj.index + n) % n

      if (stepsForward >= 1 && stepsForward <= Math.min(80, n - 1)) {
        const inner = []
        let cursor = fromProj.index
        for (let s = 1; s <= stepsForward; s++) {
          cursor = (cursor + 1) % n
          const pt = { lat: coords[cursor][1], lng: coords[cursor][0] }
          if (inner.length === 0) {
            if (haversineMeters(from, pt) >= 2) inner.push(pt)
          } else if (haversineMeters(inner[inner.length - 1], pt) >= 1.5) {
            inner.push(pt)
          }
        }

        // Trim tail vertices that overshoot past `to` (prevents backward 180° final step!)
        while (inner.length > 0) {
          const lastV = inner[inner.length - 1]
          const prevPt = inner.length > 1 ? inner[inner.length - 2] : from
          const distToEnd = haversineMeters(lastV, to)
          const segIn = computeBearingDeg(prevPt, lastV)
          const segOut = computeBearingDeg(lastV, to)
          const reversesPrev =
            segIn !== null && segOut !== null && Math.abs(shortestAngleDeltaDeg(segIn, segOut)) > 90
          const reversesChord =
            chordBearing !== null &&
            segOut !== null &&
            Math.abs(shortestAngleDeltaDeg(chordBearing, segOut)) > 90
          if (distToEnd < 3 || segOut === null || reversesPrev || reversesChord) {
            inner.pop()
          } else {
            break
          }
        }

        // Trim leading vertices that sit behind `from` (prevents initial backward wiggle!)
        while (inner.length > 0) {
          const firstV = inner[0]
          const nextPt = inner.length > 1 ? inner[1] : to
          const distFromStart = haversineMeters(from, firstV)
          const segStart = computeBearingDeg(from, firstV)
          const segNext = computeBearingDeg(firstV, nextPt)
          const reversesNext =
            segStart !== null &&
            segNext !== null &&
            Math.abs(shortestAngleDeltaDeg(segStart, segNext)) > 90
          const reversesChord =
            chordBearing !== null &&
            segStart !== null &&
            Math.abs(shortestAngleDeltaDeg(chordBearing, segStart)) > 90
          if (distFromStart < 3 || segStart === null || reversesNext || reversesChord) {
            inner.shift()
          } else {
            break
          }
        }

        const pathPoints = [{ lat: from.lat, lng: from.lng }, ...inner, { lat: to.lat, lng: to.lng }]

        // Final strict monotonicity check: no segment may reverse > 95° against chord or previous segment
        let hasReversal = false
        let prevSegBearing = null
        for (let i = 0; i < pathPoints.length - 1; i++) {
          const b = computeBearingDeg(pathPoints[i], pathPoints[i + 1])
          if (b === null) continue
          if (chordBearing !== null && Math.abs(shortestAngleDeltaDeg(chordBearing, b)) > 105) {
            hasReversal = true
            break
          }
          if (prevSegBearing !== null && Math.abs(shortestAngleDeltaDeg(prevSegBearing, b)) > 110) {
            hasReversal = true
            break
          }
          prevSegBearing = b
        }

        const { cumDistM, totalDistM } = buildPolylineMetrics(pathPoints)
        if (
          !hasReversal &&
          pathPoints.length >= 2 &&
          totalDistM >= 4 &&
          totalDistM <= maxDistM &&
          totalDistM <= Math.max(directDistM * 2.4, directDistM + 35)
        ) {
          return { mode: 'route', points: pathPoints, cumDistM, totalDistM, chordBearing }
        }
      }
    }
  }

  const linearPoints = [
    { lat: from.lat, lng: from.lng },
    { lat: to.lat, lng: to.lng },
  ]
  const { cumDistM, totalDistM } = buildPolylineMetrics(linearPoints)
  return { mode: 'linear', points: linearPoints, cumDistM, totalDistM, chordBearing }
}

/**
 * Samples interpolated `(lat, lng, bearingDeg, segLenM)` along a path built by `buildMotionPath` at `t ∈ [0, 1]`.
 */
export function samplePathAt(path, t) {
  const points = path?.points
  if (!Array.isArray(points) || !points.length) return null
  if (points.length === 1 || !path.totalDistM || path.totalDistM <= 0) {
    const last = points[points.length - 1]
    return { lat: last.lat, lng: last.lng, bearingDeg: null, segLenM: 0 }
  }

  const clampedT = Math.min(1, Math.max(0, Number(t) || 0))
  const targetDist = clampedT * path.totalDistM
  const cum = path.cumDistM

  let segIdx = 0
  for (let i = 1; i < points.length; i++) {
    if (cum[i] >= targetDist || i === points.length - 1) {
      segIdx = i - 1
      break
    }
  }

  const a = points[segIdx]
  const b = points[segIdx + 1]
  const segLen = Math.max(1e-6, cum[segIdx + 1] - cum[segIdx])
  const localT = Math.min(1, Math.max(0, (targetDist - cum[segIdx]) / segLen))

  return {
    lat: a.lat + (b.lat - a.lat) * localT,
    lng: a.lng + (b.lng - a.lng) * localT,
    bearingDeg: computeBearingDeg(a, b),
    segLenM: cum[segIdx + 1] - cum[segIdx],
  }
}

/**
 * Pure Stop Board ETA calculation across all routes passing an anchor stop cluster.
 * Filters out departed vehicles that would wrap around an entire 60km route loop (`> maxForwardM` or `> maxEtaMin`).
 */
export function computeStopEtaForVehicles({
  anchorStop,
  routesList = [],
  routeCumDistById = new Map(),
  vehicles = [],
  getRouteForVehicle,
  getTelemetry = () => null,
  maxResults = 10,
  maxForwardM = 12_000,
  maxEtaMin = 45,
}) {
  if (!anchorStop || !isValidCoord(Number(anchorStop.lat), Number(anchorStop.lng))) {
    return { routes: [], arrivals: [], isCluster: false }
  }

  const anchorPos = { lat: Number(anchorStop.lat), lng: Number(anchorStop.lng) }
  const anchorNorm = normalizeStopName(anchorStop.name)
  const routes = []
  const stopsByRoute = new Map()
  const matchedNames = new Set()

  for (const route of routesList) {
    if (!Array.isArray(route?.stops)) continue
    const matches = []
    for (const stop of route.stops) {
      const dist = haversineMeters(anchorPos, { lat: stop.lat, lng: stop.lng })
      const norm = normalizeStopName(stop.name)
      const sameName = anchorNorm && norm === anchorNorm
      if (dist <= 140 || (sameName && dist <= 260)) {
        matches.push(stop)
        if (norm) matchedNames.add(norm)
      }
    }
    if (matches.length) {
      routes.push(route)
      stopsByRoute.set(route.id, matches)
    }
  }

  const arrivals = []
  for (const route of routes) {
    const matchingStops = stopsByRoute.get(route.id) || []
    let geom = routeCumDistById.get(route.id)
    if (!geom) {
      geom = buildRouteCumDist(route)
    }
    if (!geom.totalDistM) continue

    for (const item of vehicles) {
      if (!isValidCoord(Number(item?.latitude), Number(item?.longitude))) continue
      const vehRoute = getRouteForVehicle ? getRouteForVehicle(item.vehicle_id) : null
      if (!vehRoute || vehRoute.id !== route.id) continue

      const tel = getTelemetry ? getTelemetry(item.vehicle_id) : null
      const vehIdx = findNearestCoordIndex(
        route,
        Number(item.latitude),
        Number(item.longitude),
        tel?.headingDeg ?? null
      )
      if (vehIdx < 0) continue

      let bestForwardM = Infinity
      for (const stop of matchingStops) {
        const stopIdx =
          Number.isInteger(stop.coord_index) && stop.coord_index >= 0
            ? stop.coord_index
            : findNearestCoordIndex(route, stop.lat, stop.lng)
        if (stopIdx < 0) continue
        const forwardM = computeForwardDistanceM(geom.cumDistM, geom.totalDistM, vehIdx, stopIdx)
        if (forwardM < bestForwardM) {
          bestForwardM = forwardM
        }
      }

      if (!Number.isFinite(bestForwardM) || bestForwardM > maxForwardM) continue

      const baseSpeed =
        tel && tel.speedKmh !== null && Number.isFinite(tel.speedKmh) && tel.speedKmh >= 8
          ? tel.speedKmh
          : route.speed_kmh || 25
      const effectiveKmh = Math.max(10, baseSpeed * 0.85)
      const etaMin = (bestForwardM / 1000 / effectiveKmh) * 60
      if (etaMin > maxEtaMin) continue

      const arriving = bestForwardM < 180 || etaMin < 1

      arrivals.push({
        vehicleId: item.vehicle_id,
        route,
        forwardM: bestForwardM,
        etaMin,
        arriving,
      })
    }
  }

  arrivals.sort((a, b) => a.etaMin - b.etaMin || a.forwardM - b.forwardM || a.vehicleId - b.vehicleId)
  return {
    routes,
    arrivals: arrivals.slice(0, maxResults),
    isCluster: matchedNames.size > 1,
  }
}
