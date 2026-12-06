const LIBERTY_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'

const RU_TEXT_FIELD = [
  'coalesce',
  ['get', 'name:ru'],
  ['get', 'name'],
  ['get', 'name:nonlatin'],
  ['get', 'name:latin'],
]

let cachedRawStyle = null

export function createFallbackStyle(isDark = false) {
  return {
    version: 8,
    name: 'Offline fallback',
    sources: {},
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': isDark ? '#161a21' : '#f4f5f4',
        },
      },
    ],
  }
}

function usesMultilingualName(textField) {
  if (!textField) return false
  const serialized = JSON.stringify(textField)
  return (
    serialized.includes('name:nonlatin') ||
    serialized.includes('name_en') ||
    serialized.includes('name:latin')
  )
}

function isRoadLineLayer(layer) {
  const id = layer.id || ''
  if (id.includes('rail') || id.includes('boundary') || id.includes('water') || id.includes('aeroway')) {
    return false
  }
  if (layer['source-layer'] === 'transportation') {
    return true
  }
  return /motorway|trunk|primary|secondary|tertiary|minor|street|road|highway|bridge|tunnel|link|service|track|path|pedestrian/.test(
    id
  )
}

function isMinorRoadId(id) {
  return /minor|service|track|path|pedestrian/.test(id)
}

export function tuneLibertyStyle(style, isDark = false) {
  const layers = []
  let hasHousenumberLayer = false

  for (const rawLayer of style.layers || []) {
    const layer = structuredClone(rawLayer)
    const id = layer.id || ''

    if (id === 'housenumber') {
      hasHousenumberLayer = true
    }

    // Background / Land base — Yandex Maps clean neutral light or crisp dark slate
    if (id === 'background' && layer.paint) {
      layer.paint['background-color'] = isDark ? '#161a21' : '#f4f5f4'
    }

    // Fill layers (parks, water, landuse, road area)
    if (layer.type === 'fill') {
      if (isDark) {
        if (layer.paint?.['fill-pattern']) {
          delete layer.paint['fill-pattern']
          layer.paint['fill-color'] = '#19212c'
          layer.paint['fill-opacity'] = 0.6
        }
        if (id.includes('water')) {
          layer.paint = { ...layer.paint, 'fill-color': '#14263a' }
        } else if (
          id.includes('park') ||
          id.includes('grass') ||
          id.includes('wood') ||
          id.includes('pitch') ||
          id.includes('track') ||
          id.includes('cemetery')
        ) {
          layer.paint = { ...layer.paint, 'fill-color': '#1b2b22', 'fill-opacity': 0.85 }
        } else if (id.includes('road_area')) {
          layer.paint = { ...layer.paint, 'fill-color': '#232934', 'fill-opacity': 1 }
        } else if (id.includes('landuse') || id.includes('landcover') || id.includes('aeroway')) {
          layer.paint = { ...layer.paint, 'fill-color': '#191f28', 'fill-opacity': 0.65 }
        }
      } else {
        // Light Yandex Maps palette — zero warm beige/yellow landuse
        if (id.includes('water')) {
          layer.paint = { ...layer.paint, 'fill-color': '#aad8ff' }
        } else if (id === 'park' || id.includes('grass')) {
          layer.paint = { ...layer.paint, 'fill-color': '#d4efc2', 'fill-opacity': 0.92 }
        } else if (id.includes('wood')) {
          layer.paint = { ...layer.paint, 'fill-color': '#c9eab6', 'fill-opacity': 0.82 }
        } else if (id.includes('pitch') || id.includes('track')) {
          layer.paint = { ...layer.paint, 'fill-color': '#d8f0c8', 'fill-opacity': 0.9 }
        } else if (id.includes('cemetery')) {
          layer.paint = { ...layer.paint, 'fill-color': '#d8ead0', 'fill-opacity': 0.82 }
        } else if (id.includes('residential')) {
          layer.paint = { ...layer.paint, 'fill-color': '#eff1f2', 'fill-opacity': 0.6 }
        } else if (id.includes('school')) {
          layer.paint = { ...layer.paint, 'fill-color': '#edf0f3', 'fill-opacity': 0.78 }
        } else if (id.includes('hospital')) {
          layer.paint = { ...layer.paint, 'fill-color': '#f6eef0', 'fill-opacity': 0.8 }
        } else if (id.includes('sand')) {
          layer.paint = { ...layer.paint, 'fill-color': '#eeece6', 'fill-opacity': 0.7 }
        } else if (id.includes('aeroway')) {
          layer.paint = { ...layer.paint, 'fill-color': '#e9ecf0' }
        } else if (id.includes('road_area')) {
          if (layer.paint?.['fill-pattern']) delete layer.paint['fill-pattern']
          layer.paint = { ...layer.paint, 'fill-color': '#ffffff', 'fill-opacity': 1 }
        }
      }
    }

    // Line layers (roads, casings, bridges, tunnels, rail, water)
    if (layer.type === 'line') {
      if (id.includes('water')) {
        layer.paint = {
          ...layer.paint,
          'line-color': isDark ? '#14263a' : '#aad8ff',
        }
      } else if (id.includes('rail')) {
        layer.paint = {
          ...layer.paint,
          'line-color': isDark ? '#323c4d' : '#c4cbd6',
        }
      } else if (isRoadLineLayer(layer)) {
        const isCasing = id.includes('casing')
        const isMinor = isMinorRoadId(id)
        if (isDark) {
          if (isCasing) {
            layer.paint = { ...layer.paint, 'line-color': '#11161f' }
          } else if (isMinor) {
            layer.paint = { ...layer.paint, 'line-color': '#1f2530' }
          } else {
            layer.paint = { ...layer.paint, 'line-color': '#272f3d' }
          }
        } else {
          // Pure Yandex Maps white roads + cool gray casings — ZERO yellow/orange!
          if (isCasing) {
            layer.paint = {
              ...layer.paint,
              'line-color': isMinor ? '#dce1e8' : '#cfd5de',
            }
          } else if (isMinor) {
            layer.paint = { ...layer.paint, 'line-color': '#f8f9fb' }
          } else {
            layer.paint = { ...layer.paint, 'line-color': '#ffffff' }
          }
        }
      }
    }

    // 2D Buildings
    if (id === 'building') {
      delete layer.maxzoom
      layer.minzoom = 13
      layer.paint = {
        ...layer.paint,
        'fill-color': isDark ? '#1e2430' : '#e6e8ec',
        'fill-outline-color': isDark
          ? 'rgba(52, 64, 82, 0.58)'
          : [
              'interpolate',
              ['linear'],
              ['zoom'],
              13,
              'rgba(196, 203, 214, 0.55)',
              15,
              '#d4d8e0',
            ],
      }
    }

    // 3D Extruded Buildings — clean light gray ramp like Yandex Maps 3D
    if (id === 'building-3d') {
      layer.minzoom = 13.2
      layer.paint = {
        ...layer.paint,
        'fill-extrusion-color': isDark
          ? [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'render_height'], 10],
              0,
              '#1e2532',
              18,
              '#232b3a',
              45,
              '#293345',
              85,
              '#303c50',
            ]
          : [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'render_height'], 10],
              0,
              '#eceef2',
              16,
              '#e6e9ef',
              40,
              '#dfe3eb',
              85,
              '#d8dde6',
            ],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-height': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13.2,
          0,
          13.9,
          ['coalesce', ['get', 'render_height'], 6],
        ],
        'fill-extrusion-opacity': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13.2,
          0,
          14.0,
          0.9,
          16,
          0.94,
        ],
        'fill-extrusion-vertical-gradient': true,
      }
    }

    // Symbol layers (Russian names, clean muted POIs, crisp street names)
    if (layer.type === 'symbol') {
      if (layer.layout?.['text-field'] && usesMultilingualName(layer.layout['text-field'])) {
        layer.layout['text-field'] = RU_TEXT_FIELD
      }

      if (id === 'poi_transit') {
        if (layer.layout) {
          delete layer.layout['icon-image']
          layer.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 14.5, 10, 17, 11.5]
        }
        layer.minzoom = Math.max(layer.minzoom || 14.5, 14.8)
        layer.paint = {
          ...layer.paint,
          'text-color': isDark ? '#7c8ea3' : '#64748b',
          'text-opacity': 0.72,
          'text-halo-color': isDark ? 'rgba(22, 26, 33, 0.92)' : 'rgba(255, 255, 255, 0.95)',
          'text-halo-width': 1.3,
        }
      } else if (id.startsWith('poi_')) {
        layer.paint = {
          ...layer.paint,
          'icon-opacity': isDark ? 0.52 : 0.62,
          'text-opacity': isDark ? 0.7 : 0.76,
          ...(isDark
            ? {
                'text-color': '#94a3b8',
                'text-halo-color': 'rgba(22, 26, 33, 0.92)',
                'text-halo-width': 1.3,
              }
            : {
                'text-halo-color': 'rgba(255, 255, 255, 0.94)',
                'text-halo-width': 1.3,
              }),
        }
      } else if (id.startsWith('highway-name-')) {
        layer.paint = {
          ...layer.paint,
          'text-color': isDark ? '#cbd5e1' : '#475569',
          'text-halo-color': isDark ? 'rgba(22, 26, 33, 0.94)' : 'rgba(255, 255, 255, 0.96)',
          'text-halo-width': 1.6,
        }
      } else if (isDark && layer.layout?.['text-field']) {
        layer.paint = {
          ...layer.paint,
          'text-color': '#cbd5e1',
          'text-halo-color': 'rgba(22, 26, 33, 0.94)',
          'text-halo-width': 1.4,
        }
      }
    }

    layers.push(layer)

    if (id === 'building-3d' && !hasHousenumberLayer && style.sources?.openmaptiles) {
      layers.push({
        id: 'housenumber',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'housenumber',
        minzoom: 16.2,
        layout: {
          'text-field': ['to-string', ['get', 'housenumber']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 16.2, 9.5, 18, 11.5],
          'text-allow-overlap': false,
          'text-padding': 4,
        },
        paint: {
          'text-color': isDark ? '#7c8ca1' : '#858e9b',
          'text-halo-color': isDark ? 'rgba(22, 26, 33, 0.9)' : 'rgba(255, 255, 255, 0.9)',
          'text-halo-width': 1.2,
          'text-opacity': ['interpolate', ['linear'], ['zoom'], 16.2, 0, 16.8, 0.85],
        },
      })
      hasHousenumberLayer = true
    }
  }

  return {
    ...style,
    light: {
      anchor: 'viewport',
      color: isDark ? '#9db4d0' : '#ffffff',
      intensity: isDark ? 0.26 : 0.3,
      position: [1.25, 210, 38],
    },
    layers,
  }
}

export async function loadRussianVectorStyle({ isDark = false, timeoutMs = 7000 } = {}) {
  if (cachedRawStyle) {
    return {
      style: tuneLibertyStyle(cachedRawStyle, isDark),
      offline: false,
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(LIBERTY_STYLE_URL, {
      signal: controller.signal,
      mode: 'cors',
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    cachedRawStyle = await res.json()
    return {
      style: tuneLibertyStyle(cachedRawStyle, isDark),
      offline: false,
    }
  } catch {
    return {
      style: createFallbackStyle(isDark),
      offline: true,
    }
  } finally {
    clearTimeout(timer)
  }
}

export function createCircleGeoJSON(center, radiusKm, steps = 72) {
  const latRad = (center.lat * Math.PI) / 180
  const kmPerDegLat = 110.574
  const kmPerDegLng = Math.max(0.0001, 111.32 * Math.cos(latRad))
  const dLat = radiusKm / kmPerDegLat
  const dLng = radiusKm / kmPerDegLng

  const coords = []
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2
    coords.push([
      center.lng + Math.cos(angle) * dLng,
      center.lat + Math.sin(angle) * dLat,
    ])
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Polygon',
          coordinates: [coords],
        },
      },
    ],
  }
}

export function getCircleBounds(center, radiusKm) {
  const latRad = (center.lat * Math.PI) / 180
  const dLat = radiusKm / 110.574
  const dLng = radiusKm / Math.max(0.0001, 111.32 * Math.cos(latRad))
  return [
    [center.lng - dLng, center.lat - dLat],
    [center.lng + dLng, center.lat + dLat],
  ]
}

export function haversineMeters(a, b) {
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

export function findNearestStop(route, lat, lng) {
  if (!route?.stops?.length || !Number.isFinite(lat) || !Number.isFinite(lng)) {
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

export function findNearestCoordIndex(route, lat, lng) {
  const coords = route?.coordinates
  if (!Array.isArray(coords) || !coords.length) return -1
  let bestIdx = 0
  let bestDistSq = Infinity
  for (let i = 0; i < coords.length; i++) {
    const dx = coords[i][0] - lng
    const dy = coords[i][1] - lat
    const dSq = dx * dx + dy * dy
    if (dSq < bestDistSq) {
      bestDistSq = dSq
      bestIdx = i
    }
  }
  return bestIdx
}

export function buildRouteCumDist(route) {
  const coords = route?.coordinates
  if (!Array.isArray(coords) || !coords.length) {
    return { cumDistM: [], totalDistM: 0 }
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

export function estimateRouteHeadingDeg(route, lat, lng) {
  const coords = route?.coordinates
  if (!Array.isArray(coords) || coords.length < 2) return null
  const bestIdx = findNearestCoordIndex(route, lat, lng)
  if (bestIdx < 0) return null
  const nextIdx = (bestIdx + 1) % coords.length
  const a = { lat: coords[bestIdx][1], lng: coords[bestIdx][0] }
  const b = { lat: coords[nextIdx][1], lng: coords[nextIdx][0] }
  if (Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lng - b.lng) < 1e-7) {
    return null
  }
  return computeBearingDeg(a, b)
}
