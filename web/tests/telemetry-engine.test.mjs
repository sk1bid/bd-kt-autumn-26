import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import {
  MIN_MOVE_M,
  MIN_HEADING_MOVE_M,
  TELEPORT_DIST_M,
  MAX_PLAUSIBLE_KMH,
  esc,
  pluralRu,
  normalizeStopName,
  isValidCoord,
  haversineMeters,
  computeBearingDeg,
  normalizeAngleDeg,
  shortestAngleDeltaDeg,
  unwrapAngleDeg,
  classifyTelemetryLag,
  getAdmissionWarning,
  projectPointToRoute,
  estimateRouteHeadingDeg,
  buildRouteCumDist,
  computeForwardDistanceM,
  computeNextTelemetry,
  buildMotionPath,
  samplePathAt,
  computeStopEtaForVehicles,
} from '../telemetry-engine.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const realDataset = JSON.parse(
  readFileSync(join(__dirname, '..', 'public', 'routes-nsk.json'), 'utf8')
)

// Helper: offset a point by meters North (dNorth) and East (dEast) around Novosibirsk
const BASE = { lat: 55.0302, lng: 82.9204 }
function offsetMeters(base, dNorthM, dEastM) {
  const dLat = dNorthM / 111_111
  const dLng = dEastM / (111_320 * Math.cos((base.lat * Math.PI) / 180))
  return { lat: base.lat + dLat, lng: base.lng + dLng }
}

function makePoint(pos, revision, generatedAtMs) {
  return {
    latitude: pos.lat,
    longitude: pos.lng,
    revision,
    generated_at: new Date(generatedAtMs).toISOString(),
  }
}

/* =========================================================
   1. Angles & Anti-350° Spin Across North (0° / 360°)
   ========================================================= */
describe('Angle normalization & continuous unwrapping', () => {
  it('normalizes positive, negative, zero, and >360 angles', () => {
    assert.equal(normalizeAngleDeg(0), 0)
    assert.equal(normalizeAngleDeg(360), 0)
    assert.equal(normalizeAngleDeg(-45), 315)
    assert.equal(normalizeAngleDeg(725), 5)
    assert.equal(normalizeAngleDeg(-720), 0)
  })

  it('returns null for NaN, null, undefined, empty string', () => {
    assert.equal(normalizeAngleDeg(NaN), null)
    assert.equal(normalizeAngleDeg(null), null)
    assert.equal(normalizeAngleDeg(undefined), null)
    assert.equal(normalizeAngleDeg(''), null)
  })

  it('computes shortest signed delta across North: 355° -> 5° is +10° (never -350°)', () => {
    assert.equal(shortestAngleDeltaDeg(355, 5), 10)
  })

  it('computes shortest signed delta across North: 5° -> 355° is -10° (never +350°)', () => {
    assert.equal(shortestAngleDeltaDeg(5, 355), -10)
  })

  it('computes shortest delta across South: 179° -> 181° is +2°', () => {
    assert.equal(shortestAngleDeltaDeg(179, 181), 2)
    assert.equal(shortestAngleDeltaDeg(181, 179), -2)
  })

  it('unwraps continuous heading seamlessly across multiple North crossings', () => {
    let h = unwrapAngleDeg(null, 350)
    assert.equal(h, 350)
    h = unwrapAngleDeg(h, 5)
    assert.equal(h, 365) // +15°, NOT -345°
    h = unwrapAngleDeg(h, 25)
    assert.equal(h, 385)
    h = unwrapAngleDeg(h, 355)
    assert.equal(h, 355) // -30° smoothly back
    h = unwrapAngleDeg(h, 10)
    assert.equal(h, 370)
  })

  it('unwraps counterclockwise from 5° -> 355° -> 340° continuously into negative degrees', () => {
    let h = unwrapAngleDeg(null, 5)
    h = unwrapAngleDeg(h, 355)
    assert.equal(h, -5)
    h = unwrapAngleDeg(h, 340)
    assert.equal(h, -20)
  })

  it('preserves previous continuous angle when target is null/NaN', () => {
    assert.equal(unwrapAngleDeg(365, null), 365)
    assert.equal(unwrapAngleDeg(365, NaN), 365)
    assert.equal(unwrapAngleDeg(null, NaN), null)
  })
})

/* =========================================================
   2. GPS Jitter Deadband & Traffic-Light Standing
   ========================================================= */
describe('GPS Jitter Deadband & Stationary behavior', () => {
  const t0 = Date.parse('2026-12-06T07:00:00Z')

  it('holds heading and reports 0 km/h (stationary) under 0.5m-8m random GLONASS noise', () => {
    // Establish initial steady North heading (0°)
    const p0 = BASE
    const p1 = offsetMeters(p0, 30, 0) // 30m North in 3s = 36 km/h
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(p1, 2, t0 + 3000), null, t0 + 3000)
    assert.equal(state.motionHint, 'animate')
    assert.ok(state.headingDeg < 2 || state.headingDeg > 358)

    // Now simulate 6 ticks of random 1m..8m GPS jitter in opposite/sideways directions at a red light
    const jitters = [
      offsetMeters(p1, -4, 3),   // ~5m SW
      offsetMeters(p1, 2, -6),   // ~6.3m WNW
      offsetMeters(p1, -7.5, 0), // 7.5m South (< 9m deadband)
      offsetMeters(p1, 1, 1),    // 1.4m NE (< 2.5m)
      offsetMeters(p1, -3, -5),  // 5.8m SW
      offsetMeters(p1, 0, 8),    // 8m East (< 9m)
    ]

    const lockedHeading = state.headingDeg
    jitters.forEach((pos, idx) => {
      const ts = t0 + (idx + 3) * 3000
      state = computeNextTelemetry(state, makePoint(pos, idx + 3, ts), null, ts)
      assert.equal(state.motionHint, 'hold', `jitter tick ${idx} must hold`)
      assert.equal(state.speedKmh, 0, `jitter tick ${idx} must not fake speed`)
      assert.equal(state.moving, false)
      assert.equal(state.headingDeg, lockedHeading, `jitter tick ${idx} must not spin heading`)
    })
  })

  it('resumes animation once cumulative movement exceeds MIN_HEADING_MOVE_M (9m)', () => {
    const p0 = BASE
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    // Tiny 4m step -> held at anchor
    state = computeNextTelemetry(state, makePoint(offsetMeters(p0, 4, 0), 2, t0 + 3000), null, t0 + 3000)
    assert.equal(state.motionHint, 'hold')
    assert.equal(state.speedKmh, 0)
    // Next step reaches 18m North from anchor -> smoothly animates!
    state = computeNextTelemetry(state, makePoint(offsetMeters(p0, 18, 0), 3, t0 + 6000), null, t0 + 6000)
    assert.equal(state.motionHint, 'animate')
    assert.equal(state.moving, true)
    assert.ok(state.speedKmh > 5 && state.speedKmh < 40)
  })
})

/* =========================================================
   3. Anti-Snapback / 180° Reversal Guard
   ========================================================= */
describe('Anti-Snapback (180° GPS reversal protection)', () => {
  const t0 = Date.parse('2026-12-06T07:00:00Z')

  it('suppresses 180° heading flip on 45m backward GPS snap-back', () => {
    const p0 = BASE
    const p1 = offsetMeters(p0, 28, 0) // North
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(p1, 2, t0 + 3000), null, t0 + 3000)
    const steadyHeading = state.headingDeg
    assert.ok(steadyHeading < 5 || steadyHeading > 355)

    // Sudden GPS snap-back 45m South (180° opposite)
    const pBack = offsetMeters(p1, -45, 0)
    state = computeNextTelemetry(state, makePoint(pBack, 3, t0 + 6000), null, t0 + 6000)
    assert.equal(state.isSnapback, true)
    assert.equal(state.motionHint, 'hold')
    assert.equal(state.headingDeg, steadyHeading)
    assert.equal(state.speedKmh, 0)
    assert.equal(state.lat, p1.lat) // Anchor did not fly backward
  })

  it('suppresses 155° oblique backward glitch (< 95m)', () => {
    const p0 = BASE
    const p1 = offsetMeters(p0, 0, 30) // Moving East (~90°)
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(p1, 2, t0 + 3000), null, t0 + 3000)
    const eastHeading = state.headingDeg

    // Glitch 65m WSW (~245°, delta 155° > 135°)
    const pGlitch = offsetMeters(p1, -27, -59)
    state = computeNextTelemetry(state, makePoint(pGlitch, 3, t0 + 6000), null, t0 + 6000)
    assert.equal(state.isSnapback, true)
    assert.equal(state.motionHint, 'hold')
    assert.equal(state.headingDeg, eastHeading)
  })

  it('allows normal 90° intersection turns without triggering snap-back', () => {
    const p0 = BASE
    const p1 = offsetMeters(p0, 25, 0) // North (0°)
    const p2 = offsetMeters(p1, 0, 25) // Right turn East (90°)
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(p1, 2, t0 + 3000), null, t0 + 3000)
    state = computeNextTelemetry(state, makePoint(p2, 3, t0 + 6000), null, t0 + 6000)
    assert.equal(state.isSnapback, false)
    assert.equal(state.motionHint, 'animate')
    assert.ok(Math.abs(state.headingDeg - 90) < 3)
  })

  it('does NOT falsely block first real movement when initial route guess pointed opposite lane', () => {
    const southboundRoute = {
      id: 'south-guess',
      coordinates: [
        [BASE.lng, BASE.lat],
        [offsetMeters(BASE, -100, 0).lng, offsetMeters(BASE, -100, 0).lat],
      ],
    }
    const p0 = BASE
    const pNorth = offsetMeters(p0, 30, 0) // Real GPS moves North (0°), opposite to initial South guess (180°)
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), southboundRoute, t0)
    assert.equal(state.headingTrusted, false)
    assert.ok(Math.abs(state.headingDeg - 180) < 3)

    state = computeNextTelemetry(state, makePoint(pNorth, 2, t0 + 3000), southboundRoute, t0 + 3000)
    assert.equal(state.isSnapback, false)
    assert.equal(state.headingTrusted, true)
    assert.equal(state.motionHint, 'animate')
    assert.ok(state.headingDeg < 5 || state.headingDeg > 355)
  })
})

/* =========================================================
   4. Teleport & Impossible-Speed Guard
   ========================================================= */
describe('Teleport & Impossible-Speed Guard', () => {
  const t0 = Date.parse('2026-12-06T07:00:00Z')

  it('snaps instead of flying on 350m jump (> TELEPORT_DIST_M)', () => {
    const p0 = BASE
    const pJump = offsetMeters(p0, 350, 0)
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(pJump, 2, t0 + 3000), null, t0 + 3000)
    assert.equal(state.motionHint, 'snap')
    assert.equal(state.speedKmh, null)
    assert.equal(state.lat, pJump.lat)
  })

  it('snaps on 1400m jump (would have been 1680 km/h flight before fix)', () => {
    const p0 = BASE
    const pJump = offsetMeters(p0, 1400, 0)
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(pJump, 2, t0 + 3000), null, t0 + 3000)
    assert.equal(state.motionHint, 'snap')
    assert.equal(state.speedKmh, null)
  })

  it('snaps on 15 km cross-city jump', () => {
    const p0 = BASE
    const pJump = offsetMeters(p0, 15000, 2000)
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(pJump, 2, t0 + 3000), null, t0 + 3000)
    assert.equal(state.motionHint, 'snap')
    assert.equal(state.speedKmh, null)
  })

  it('snaps on impossible speed (> 105 km/h) even when distance < 280m (e.g. 120m in 1s = 432 km/h)', () => {
    const p0 = BASE
    const pFast = offsetMeters(p0, 120, 0)
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(pFast, 2, t0 + 1000), null, t0 + 1000)
    assert.equal(state.motionHint, 'snap')
    assert.equal(state.speedKmh, null)
  })

  it('accepts realistic city bus motion (25m in 3s = ~30 km/h) with EMA speed smoothing', () => {
    const p0 = BASE
    const p1 = offsetMeters(p0, 25, 0) // 30 km/h
    const p2 = offsetMeters(p1, 35, 0) // 42 km/h -> EMA = 0.65*42 + 0.35*30 = 37.8
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(p1, 2, t0 + 3000), null, t0 + 3000)
    assert.equal(state.motionHint, 'animate')
    assert.ok(Math.abs(state.speedKmh - 30) < 1.5)
    state = computeNextTelemetry(state, makePoint(p2, 3, t0 + 6000), null, t0 + 6000)
    assert.equal(state.motionHint, 'animate')
    assert.ok(state.speedKmh > 35 && state.speedKmh < 40)
  })
})

/* =========================================================
   5. Route-Constrained Motion Path & Direction-Aware Heading
   ========================================================= */
describe('Route-constrained path interpolation & direction-aware heading', () => {
  // L-shaped street corner: goes North 100m, then turns 90° East 100m
  const corner = offsetMeters(BASE, 100, 0)
  const eastEnd = offsetMeters(corner, 0, 100)
  const lRoute = {
    id: 'test-l',
    coordinates: [
      [BASE.lng, BASE.lat],
      [offsetMeters(BASE, 50, 0).lng, offsetMeters(BASE, 50, 0).lat],
      [corner.lng, corner.lat],
      [offsetMeters(corner, 0, 50).lng, offsetMeters(corner, 0, 50).lat],
      [eastEnd.lng, eastEnd.lat],
    ],
  }

  it('follows L-shaped street corner instead of cutting diagonally through buildings', () => {
    const from = offsetMeters(BASE, 40, 0)
    const to = offsetMeters(corner, 0, 60)
    const path = buildMotionPath(from, to, lRoute, 0)

    assert.equal(path.mode, 'route')
    assert.ok(path.points.length >= 3, 'path must include corner vertex')

    // At t = 0.5 along a 120m L-path (60m North + 60m East), sample must be right at the corner!
    const mid = samplePathAt(path, 0.5)
    const distToCorner = haversineMeters(mid, corner)
    const straightMid = { lat: (from.lat + to.lat) / 2, lng: (from.lng + to.lng) / 2 }
    const distCornerToStraight = haversineMeters(corner, straightMid)

    assert.ok(distToCorner < 10, `midpoint should hug corner (got ${distToCorner.toFixed(1)}m)`)
    assert.ok(distCornerToStraight > 30, 'diagonal shortcut would cut >30m inside block')
  })

  it('selects correct lane on a two-way avenue using preferredHeadingDeg', () => {
    // Two-way avenue: Northbound vertices on East lane (+8m), Southbound vertices on West lane (-8m)
    const twoWayRoute = {
      id: 'test-twoway',
      coordinates: [
        [offsetMeters(BASE, 0, 8).lng, offsetMeters(BASE, 0, 8).lat],
        [offsetMeters(BASE, 50, 8).lng, offsetMeters(BASE, 50, 8).lat],
        [offsetMeters(BASE, 100, 8).lng, offsetMeters(BASE, 100, 8).lat],
        [offsetMeters(BASE, 100, -8).lng, offsetMeters(BASE, 100, -8).lat],
        [offsetMeters(BASE, 50, -8).lng, offsetMeters(BASE, 50, -8).lat],
        [offsetMeters(BASE, 0, -8).lng, offsetMeters(BASE, 0, -8).lat],
      ],
    }

    // Point slightly closer to Southbound lane (-3m), but bus is heading North (0°)
    const probe = offsetMeters(BASE, 50, -3)
    const northHeading = estimateRouteHeadingDeg(twoWayRoute, probe.lat, probe.lng, 0)
    const southHeading = estimateRouteHeadingDeg(twoWayRoute, probe.lat, probe.lng, 180)

    assert.ok(northHeading < 15 || northHeading > 345, `expected ~0° North, got ${northHeading}`)
    assert.ok(Math.abs(southHeading - 180) < 15, `expected ~180° South, got ${southHeading}`)
  })

  it('traces seamlessly across loop wrap-around seam (end -> start index)', () => {
    const loopRoute = {
      id: 'test-loop',
      coordinates: [
        [offsetMeters(BASE, 0, 0).lng, offsetMeters(BASE, 0, 0).lat],
        [offsetMeters(BASE, 40, 0).lng, offsetMeters(BASE, 40, 0).lat],
        [offsetMeters(BASE, 40, 40).lng, offsetMeters(BASE, 40, 40).lat],
        [offsetMeters(BASE, 0, 40).lng, offsetMeters(BASE, 0, 40).lat],
      ],
    }
    const from = offsetMeters(BASE, 0, 40) // index 3
    const to = offsetMeters(BASE, 40, 0)   // index 1 (wraps 3 -> 0 -> 1, 80m)
    const path = buildMotionPath(from, to, loopRoute, 270)
    assert.equal(path.mode, 'route')
    assert.ok(path.totalDistM >= 75 && path.totalDistM <= 90)
  })

  it('falls back to linear when points are far off-route (> 65m) and snaps when > 280m', () => {
    const offA = offsetMeters(BASE, 0, 200)
    const offB = offsetMeters(BASE, 40, 200)
    const linear = buildMotionPath(offA, offB, lRoute, 0)
    assert.equal(linear.mode, 'linear')

    const farC = offsetMeters(offA, 400, 0)
    const snap = buildMotionPath(offA, farC, lRoute, 0)
    assert.equal(snap.mode, 'snap')
  })

  it('clamps samplePathAt for t < 0, t = 0, t = 1, t > 1, and handles empty paths', () => {
    const path = buildMotionPath(BASE, offsetMeters(BASE, 50, 0), null, 0)
    const sNeg = samplePathAt(path, -0.5)
    const s0 = samplePathAt(path, 0)
    const s1 = samplePathAt(path, 1)
    const sOver = samplePathAt(path, 2.5)
    assert.equal(sNeg.lat, s0.lat)
    assert.equal(sOver.lat, s1.lat)
    assert.equal(samplePathAt(null, 0.5), null)
    assert.equal(samplePathAt({ points: [] }, 0.5), null)
  })

  it('traces a real ЦУГАЭТ route segment from public/routes-nsk.json', () => {
    const bus8 = realDataset.routes.find(r => r.id === 'bus-8')
    assert.ok(bus8 && bus8.coordinates.length > 100)
    const c1 = bus8.coordinates[50]
    const c2 = bus8.coordinates[52]
    const from = { lat: c1[1], lng: c1[0] }
    const to = { lat: c2[1], lng: c2[0] }
    const dist = haversineMeters(from, to)
    const path = buildMotionPath(from, to, bus8, computeBearingDeg(from, to))
    assert.ok(dist <= TELEPORT_DIST_M ? path.mode === 'route' || path.mode === 'linear' : path.mode === 'snap')
  })

  it('never appends a 180° backward tail when `to` is 10m behind nearest route vertex `toIdx`', () => {
    // Straight Northbound avenue with vertices every 40m: 0m, 40m, 80m, 120m
    const straightNorthRoute = {
      id: 'north-overshoot',
      coordinates: [
        [offsetMeters(BASE, 0, 0).lng, offsetMeters(BASE, 0, 0).lat],
        [offsetMeters(BASE, 40, 0).lng, offsetMeters(BASE, 40, 0).lat],
        [offsetMeters(BASE, 80, 0).lng, offsetMeters(BASE, 80, 0).lat],
        [offsetMeters(BASE, 120, 0).lng, offsetMeters(BASE, 120, 0).lat],
      ],
    }
    // `from` is 10m past V0 (projects to idx 0); `to` is 70m North (10m BEHIND V2 at 80m -> projects to idx 2!)
    const from = offsetMeters(BASE, 10, 0)
    const to = offsetMeters(BASE, 70, 0)
    const path = buildMotionPath(from, to, straightNorthRoute, 0)

    assert.ok(path.mode === 'route' || path.mode === 'linear')
    assert.ok(path.points.length >= 2)
    // Every single segment must point strictly North (~0°), NEVER reversing 180° South!
    for (let i = 0; i < path.points.length - 1; i++) {
      const segBearing = computeBearingDeg(path.points[i], path.points[i + 1])
      assert.ok(
        Math.abs(shortestAngleDeltaDeg(0, segBearing)) < 15,
        `Segment ${i} reversed to ${segBearing}° (expected ~0° North)`
      )
    }
    // Sample across entire animation [0..1] — bearing must stay ~0° at every step including t=0.99!
    for (const t of [0.1, 0.4, 0.7, 0.92, 0.99]) {
      const s = samplePathAt(path, t)
      assert.ok(
        Math.abs(shortestAngleDeltaDeg(0, s.bearingDeg)) < 15,
        `Sample at t=${t} reversed to ${s.bearingDeg}°`
      )
    }
  })
})

/* =========================================================
   6. Out-of-Order Revisions, Clock Skew & Invalid Coordinates
   ========================================================= */
describe('Revision guards, clock skew & invalid coordinates', () => {
  const t0 = Date.parse('2026-12-06T07:00:00Z')

  it('ignores out-of-order older revisions (rev < prev.revision)', () => {
    const p0 = BASE
    const p1 = offsetMeters(p0, 30, 0)
    let state = computeNextTelemetry(null, makePoint(p0, 10, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(p1, 11, t0 + 3000), null, t0 + 3000)

    const stalePacket = computeNextTelemetry(state, makePoint(p0, 9, t0 + 6000), null, t0 + 6000)
    assert.equal(stalePacket.ignored, true)
    assert.equal(stalePacket.motionHint, 'hold')
    assert.equal(stalePacket.revision, 11)
    assert.equal(stalePacket.lat, p1.lat)
  })

  it('ignores duplicate revision with zero movement', () => {
    const p0 = BASE
    const state = computeNextTelemetry(null, makePoint(p0, 5, t0), null, t0)
    const dup = computeNextTelemetry(state, makePoint(p0, 5, t0 + 3000), null, t0 + 3000)
    assert.equal(dup.ignored, true)
    assert.equal(dup.motionHint, 'hold')
  })

  it('handles dt = 0 safely without NaN or Infinity speed', () => {
    const p0 = BASE
    const p1 = offsetMeters(p0, 25, 0)
    let state = computeNextTelemetry(null, makePoint(p0, 1, t0), null, t0)
    state = computeNextTelemetry(state, makePoint(p1, 2, t0), null, t0)
    assert.ok(state.speedKmh === null || Number.isFinite(state.speedKmh))
  })

  it('rejects NaN, out-of-range lat/lng coordinates cleanly', () => {
    assert.equal(isValidCoord(55.03, 82.92), true)
    assert.equal(isValidCoord(95, 82.92), false)
    assert.equal(isValidCoord(-91, 82.92), false)
    assert.equal(isValidCoord(55.03, 181), false)
    assert.equal(isValidCoord(NaN, 82.92), false)

    assert.equal(computeNextTelemetry(null, { latitude: 95, longitude: 82.92, revision: 1 }, null, t0), null)
    const good = computeNextTelemetry(null, makePoint(BASE, 1, t0), null, t0)
    const bad = computeNextTelemetry(good, { latitude: NaN, longitude: 82.92, revision: 2 }, null, t0 + 3000)
    assert.equal(bad.ignored, true)
    assert.equal(bad.lat, BASE.lat)
  })
})

/* =========================================================
   7. Telemetry Lag Classification (fresh / delayed / stale / lost / future)
   ========================================================= */
describe('classifyTelemetryLag (market-standard lag buckets)', () => {
  const now = Date.parse('2026-12-06T07:05:00Z')
  const ago = sec => new Date(now - sec * 1000).toISOString()

  it('clamps future timestamps (+60s clock skew) to 0s ("только что", never negative)', () => {
    const res = classifyTelemetryLag(new Date(now + 60_000).toISOString(), now)
    assert.equal(res.lagState, 'fresh')
    assert.equal(res.seconds, 0)
    assert.equal(res.text, 'только что')
    assert.equal(res.futureSkew, true)
    assert.ok(!res.text.includes('-'))
  })

  it('classifies 0s and 29s as fresh', () => {
    assert.equal(classifyTelemetryLag(ago(0), now).lagState, 'fresh')
    assert.equal(classifyTelemetryLag(ago(29), now).lagState, 'fresh')
    assert.equal(classifyTelemetryLag(ago(29), now).warn, false)
  })

  it('classifies 30s..119s as delayed with readable lag detail', () => {
    const r30 = classifyTelemetryLag(ago(30), now)
    const r119 = classifyTelemetryLag(ago(119), now)
    assert.equal(r30.lagState, 'delayed')
    assert.match(r30.detailText, /Задержка сигнала · 30 сек/)
    assert.equal(r119.lagState, 'delayed')
    assert.match(r119.detailText, /Задержка сигнала · 1 мин/)
  })

  it('classifies 120s..299s as stale with warn = true', () => {
    const r120 = classifyTelemetryLag(ago(120), now)
    const r299 = classifyTelemetryLag(ago(299), now)
    assert.equal(r120.lagState, 'stale')
    assert.equal(r120.warn, true)
    assert.equal(r120.old, false)
    assert.match(r120.detailText, /Устаревший сигнал · 2 мин/)
    assert.equal(r299.lagState, 'stale')
    assert.equal(r299.warn, true)
  })

  it('classifies >= 300s, null, and invalid dates as lost', () => {
    const r300 = classifyTelemetryLag(ago(300), now)
    assert.equal(r300.lagState, 'lost')
    assert.equal(r300.old, true)
    assert.equal(r300.warn, true)

    const rInvalid = classifyTelemetryLag('not-a-date', now)
    assert.equal(rInvalid.lagState, 'lost')
    assert.equal(rInvalid.text, '—')

    const rNull = classifyTelemetryLag(null, now)
    assert.equal(rNull.lagState, 'lost')
  })
})

/* =========================================================
   8. Stop Board ETA Calculation (Edge Cases & Scale)
   ========================================================= */
describe('computeStopEtaForVehicles (ETA edge cases)', () => {
  // Square 400m loop route with 4 vertices (100m each side)
  const v0 = BASE
  const v1 = offsetMeters(BASE, 100, 0)
  const v2 = offsetMeters(BASE, 100, 100)
  const v3 = offsetMeters(BASE, 0, 100)
  const squareRoute = {
    id: 'bus-test',
    ref: '8',
    kind: 'bus',
    speed_kmh: 30,
    coordinates: [
      [v0.lng, v0.lat],
      [v1.lng, v1.lat],
      [v2.lng, v2.lat],
      [v3.lng, v3.lat],
    ],
    stops: [
      { id: 's1', name: 'Пл. Ленина', lat: v2.lat, lng: v2.lng, coord_index: 2 },
    ],
  }
  const cumMap = new Map([[squareRoute.id, buildRouteCumDist(squareRoute)]])

  it('marks vehicle at 0m from stop as arriving = true', () => {
    const { arrivals } = computeStopEtaForVehicles({
      anchorStop: squareRoute.stops[0],
      routesList: [squareRoute],
      routeCumDistById: cumMap,
      vehicles: [{ vehicle_id: 1, latitude: v2.lat, longitude: v2.lng }],
      getRouteForVehicle: () => squareRoute,
    })
    assert.equal(arrivals.length, 1)
    assert.equal(arrivals[0].arriving, true)
    assert.equal(arrivals[0].forwardM, 0)
  })

  it('wraps around the loop when vehicle just passed stop (> 120m past)', () => {
    // Stop is at v0 (index 0); vehicle is at v2 (index 2, 200m past -> 200m forward to wrap back to v0)
    const routeWrap = {
      ...squareRoute,
      stops: [{ id: 's0', name: 'Старт', lat: v0.lat, lng: v0.lng, coord_index: 0 }],
    }
    const { arrivals } = computeStopEtaForVehicles({
      anchorStop: routeWrap.stops[0],
      routesList: [routeWrap],
      routeCumDistById: cumMap,
      vehicles: [{ vehicle_id: 1, latitude: v2.lat, longitude: v2.lng }],
      getRouteForVehicle: () => routeWrap,
    })
    assert.equal(arrivals.length, 1)
    assert.ok(arrivals[0].forwardM > 180 && arrivals[0].forwardM < 220)
    assert.ok(Number.isFinite(arrivals[0].etaMin) && arrivals[0].etaMin > 0)
  })

  it('falls back to route speed when vehicle live speed is 0 km/h (no Infinity ETA)', () => {
    const { arrivals } = computeStopEtaForVehicles({
      anchorStop: squareRoute.stops[0],
      routesList: [squareRoute],
      routeCumDistById: cumMap,
      vehicles: [{ vehicle_id: 1, latitude: v0.lat, longitude: v0.lng }],
      getRouteForVehicle: () => squareRoute,
      getTelemetry: () => ({ speedKmh: 0, moving: false, headingDeg: 0 }),
    })
    assert.equal(arrivals.length, 1)
    assert.ok(Number.isFinite(arrivals[0].etaMin) && arrivals[0].etaMin < 5)
  })

  it('works when stop is missing coord_index by projecting onto route', () => {
    const routeNoIdx = {
      ...squareRoute,
      stops: [{ id: 'sx', name: 'Без индекса', lat: v2.lat, lng: v2.lng }],
    }
    const { arrivals } = computeStopEtaForVehicles({
      anchorStop: routeNoIdx.stops[0],
      routesList: [routeNoIdx],
      routeCumDistById: cumMap,
      vehicles: [{ vehicle_id: 1, latitude: v1.lat, longitude: v1.lng }],
      getRouteForVehicle: () => routeNoIdx,
    })
    assert.equal(arrivals.length, 1)
    assert.ok(arrivals[0].forwardM > 90 && arrivals[0].forwardM < 110)
  })

  it('handles empty vehicle list and invalid stop coordinates gracefully', () => {
    const empty = computeStopEtaForVehicles({
      anchorStop: squareRoute.stops[0],
      routesList: [squareRoute],
      routeCumDistById: cumMap,
      vehicles: [],
      getRouteForVehicle: () => squareRoute,
    })
    assert.equal(empty.routes.length, 1)
    assert.equal(empty.arrivals.length, 0)

    const invalid = computeStopEtaForVehicles({
      anchorStop: { name: 'Bad', lat: NaN, lng: 82.9 },
      routesList: [squareRoute],
      routeCumDistById: cumMap,
      vehicles: [{ vehicle_id: 1, latitude: v0.lat, longitude: v0.lng }],
      getRouteForVehicle: () => squareRoute,
    })
    assert.equal(invalid.routes.length, 0)
    assert.equal(invalid.arrivals.length, 0)
  })

  it('sorts 100 vehicles by soonest ETA and caps output to maxResults (10)', () => {
    const vehicles = Array.from({ length: 100 }, (_, i) => {
      const p = [v0, v1, v2, v3][i % 4]
      return { vehicle_id: i + 1, latitude: p.lat, longitude: p.lng }
    })
    const { arrivals } = computeStopEtaForVehicles({
      anchorStop: squareRoute.stops[0],
      routesList: [squareRoute],
      routeCumDistById: cumMap,
      vehicles,
      getRouteForVehicle: () => squareRoute,
      maxResults: 10,
    })
    assert.equal(arrivals.length, 10)
    for (let i = 1; i < arrivals.length; i++) {
      assert.ok(arrivals[i].etaMin >= arrivals[i - 1].etaMin)
    }
  })

  it('computes real ETA on official ЦУГАЭТ routes-nsk.json dataset', () => {
    const bus8 = realDataset.routes.find(r => r.id === 'bus-8')
    const stop = bus8.stops[Math.floor(bus8.stops.length / 2)]
    const prevCoord = bus8.coordinates[Math.max(0, stop.coord_index - 5)]
    const { routes, arrivals } = computeStopEtaForVehicles({
      anchorStop: stop,
      routesList: realDataset.routes,
      routeCumDistById: new Map(realDataset.routes.map(r => [r.id, buildRouteCumDist(r)])),
      vehicles: [{ vehicle_id: 1, latitude: prevCoord[1], longitude: prevCoord[0] }],
      getRouteForVehicle: () => bus8,
    })
    assert.ok(routes.some(r => r.id === 'bus-8'))
    assert.equal(arrivals.length, 1)
    assert.ok(arrivals[0].forwardM > 0 && arrivals[0].forwardM < 5000)
  })

  it('filters out absurd >12 km / >45 min ETAs for vehicles that just departed a 63 km loop', () => {
    const bus8 = realDataset.routes.find(r => r.id === 'bus-8')
    // Pick a stop visited only once near an endpoint so a bus just past it faces ~60 km around the loop
    const stop = bus8.stops[0]
    const departedCoord = bus8.coordinates[Math.min(bus8.coordinates.length - 1, stop.coord_index + 20)]
    const approachingCoord = bus8.coordinates[Math.max(0, bus8.coordinates.length - 6)]

    const { arrivals } = computeStopEtaForVehicles({
      anchorStop: stop,
      routesList: [bus8],
      routeCumDistById: new Map([[bus8.id, buildRouteCumDist(bus8)]]),
      vehicles: [
        { vehicle_id: 101, latitude: departedCoord[1], longitude: departedCoord[0] },
        { vehicle_id: 102, latitude: approachingCoord[1], longitude: approachingCoord[0] },
      ],
      getRouteForVehicle: () => bus8,
    })

    // Departed bus (~60km / ~140min away) MUST be excluded; approaching bus MUST remain!
    assert.ok(!arrivals.some(a => a.vehicleId === 101), 'Departed bus with >12km/>45min ETA must be filtered out')
    assert.ok(arrivals.every(a => a.forwardM <= 12_000 && a.etaMin <= 45))
    assert.ok(arrivals.some(a => a.vehicleId === 102), 'Approaching bus must be kept')
  })
})

/* =========================================================
   9. Predictive Warnings, Russian Pluralization, XSS & Stop Names
   ========================================================= */
describe('getAdmissionWarning, pluralRu, esc, normalizeStopName', () => {
  const now = Date.parse('2026-12-06T12:00:00Z')

  it('flags expired, expiring-within-30-days, and safe admission dates', () => {
    assert.equal(getAdmissionWarning('2026-12-01', now)?.tone, 'danger')
    assert.equal(getAdmissionWarning('2026-12-06', now)?.tone, 'warn')
    assert.equal(getAdmissionWarning('2026-12-20', now)?.tone, 'warn')
    assert.equal(getAdmissionWarning('2027-01-04', now)?.tone, 'warn')
    assert.equal(getAdmissionWarning('2027-02-01', now), null)
    assert.equal(getAdmissionWarning(null, now), null)
    assert.equal(getAdmissionWarning('bad-date', now), null)
  })

  it('pluralizes Russian nouns accurately across all edge numbers', () => {
    const f = n => pluralRu(n, 'маршрут', 'маршрута', 'маршрутов')
    assert.equal(f(0), 'маршрутов')
    assert.equal(f(1), 'маршрут')
    assert.equal(f(2), 'маршрута')
    assert.equal(f(4), 'маршрута')
    assert.equal(f(5), 'маршрутов')
    assert.equal(f(11), 'маршрутов')
    assert.equal(f(12), 'маршрутов')
    assert.equal(f(14), 'маршрутов')
    assert.equal(f(21), 'маршрут')
    assert.equal(f(22), 'маршрута')
    assert.equal(f(25), 'маршрутов')
    assert.equal(f(111), 'маршрутов')
  })

  it('escapes XSS payloads completely via esc()', () => {
    const payload = '<img src=x onerror="window.__xss=1"> & \'quote\''
    const out = esc(payload)
    assert.ok(!out.includes('<img'))
    assert.ok(!out.includes('"'))
    assert.ok(out.includes('&lt;img'))
    assert.ok(out.includes('&quot;'))
    assert.ok(out.includes('&#39;'))
    assert.equal(esc(null), '')
    assert.equal(esc(undefined), '')
  })

  it('normalizes Russian stop names (ё->е, quotes, (т) tram suffix, spaces)', () => {
    assert.equal(normalizeStopName('  М. «Речной вокзал»  '), 'м. речной вокзал')
    assert.equal(normalizeStopName('Гусинобродское шоссе (т)'), 'гусинобродское шоссе')
    assert.equal(normalizeStopName('Берёзовая   роща'), 'березовая роща')
  })

  it('computeForwardDistanceM guards negative/out-of-bounds indices safely', () => {
    const cum = new Float64Array([0, 100, 200, 300])
    assert.equal(computeForwardDistanceM(cum, 400, 1, 3), 200)
    assert.equal(computeForwardDistanceM(cum, 400, 3, 1), 200) // wraps 3->0->1
    assert.equal(computeForwardDistanceM(cum, 400, -1, 1), Infinity)
    assert.equal(computeForwardDistanceM([], 0, 0, 0), Infinity)
  })
})
