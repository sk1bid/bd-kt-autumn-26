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
          'background-color': isDark ? '#121820' : '#eef1f5',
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

export function tuneLibertyStyle(style, isDark = false) {
  const layers = []
  let hasHousenumberLayer = false

  for (const rawLayer of style.layers || []) {
    const layer = structuredClone(rawLayer)
    const id = layer.id || ''

    if (id === 'housenumber') {
      hasHousenumberLayer = true
    }

    // Muted Apple Maps / 2GIS emphasis palette (light & dark)
    if (id === 'background' && layer.paint) {
      layer.paint['background-color'] = isDark ? '#121820' : '#f3f2ee'
    }

    if (isDark && layer.type === 'fill') {
      if (layer.paint?.['fill-pattern']) {
        delete layer.paint['fill-pattern']
        layer.paint['fill-color'] = '#16202a'
        layer.paint['fill-opacity'] = 0.65
      }
      if (id.includes('water')) {
        layer.paint = { ...layer.paint, 'fill-color': '#122436' }
      } else if (id.includes('park') || id.includes('grass') || id.includes('wood') || id.includes('landcover')) {
        layer.paint = { ...layer.paint, 'fill-color': '#16241f', 'fill-opacity': 0.85 }
      } else if (id.includes('landuse') || id.includes('residential') || id.includes('industrial')) {
        layer.paint = { ...layer.paint, 'fill-color': '#171e28', 'fill-opacity': 0.65 }
      }
    }

    if (isDark && layer.type === 'line') {
      if (id.includes('water')) {
        layer.paint = { ...layer.paint, 'line-color': '#162b40' }
      } else if (id.includes('casing')) {
        layer.paint = { ...layer.paint, 'line-color': '#10161e' }
      } else if (id.includes('motorway') || id.includes('trunk') || id.includes('primary')) {
        layer.paint = { ...layer.paint, 'line-color': '#313f52' }
      } else if (id.includes('secondary') || id.includes('tertiary') || id.includes('road') || id.includes('street') || id.includes('highway')) {
        layer.paint = { ...layer.paint, 'line-color': '#232e3d' }
      } else if (id.includes('rail')) {
        layer.paint = { ...layer.paint, 'line-color': '#2c394b' }
      }
    }

    if (id === 'building') {
      delete layer.maxzoom
      layer.minzoom = 13
      layer.paint = {
        ...layer.paint,
        'fill-color': isDark ? '#1b232e' : '#e8e5de',
        'fill-outline-color': isDark
          ? 'rgba(56, 70, 88, 0.55)'
          : [
              'interpolate',
              ['linear'],
              ['zoom'],
              13,
              'rgba(186, 179, 166, 0.35)',
              15,
              '#d2ccc1',
            ],
      }
    }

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
              '#1c2531',
              18,
              '#222d3c',
              45,
              '#283546',
              85,
              '#304054',
            ]
          : [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'render_height'], 10],
              0,
              '#edeae3',
              16,
              '#e5e1d8',
              40,
              '#dbd6cc',
              85,
              '#cfc9bd',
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

    if (layer.type === 'symbol') {
      if (layer.layout?.['text-field'] && usesMultilingualName(layer.layout['text-field'])) {
        layer.layout['text-field'] = RU_TEXT_FIELD
      }

      // Silence competing blue bus-stop icons from OSM so live fleet pins stand out unmistakably
      if (id === 'poi_transit') {
        if (layer.layout) {
          delete layer.layout['icon-image']
          layer.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 14, 10, 17, 11.5]
        }
        layer.minzoom = Math.max(layer.minzoom || 14, 14.5)
        layer.paint = {
          ...layer.paint,
          'text-color': isDark ? '#7c8ea3' : '#64748b',
          'text-opacity': 0.78,
          'text-halo-color': isDark ? 'rgba(18, 24, 32, 0.9)' : 'rgba(255, 255, 255, 0.92)',
          'text-halo-width': 1.2,
        }
      } else if (id.startsWith('poi_')) {
        // Muted POI icons & text (Apple HIG: muted map emphasis)
        layer.paint = {
          ...layer.paint,
          'icon-opacity': isDark ? 0.55 : 0.62,
          'text-opacity': isDark ? 0.72 : 0.78,
          ...(isDark
            ? {
                'text-color': '#94a3b8',
                'text-halo-color': 'rgba(18, 24, 32, 0.9)',
                'text-halo-width': 1.2,
              }
            : {}),
        }
      } else if (id === 'highway-name-major' || id === 'highway-name-minor') {
        layer.paint = {
          ...layer.paint,
          'text-color': isDark ? '#cbd5e1' : '#334155',
          'text-halo-color': isDark ? 'rgba(18, 24, 32, 0.92)' : 'rgba(255, 255, 255, 0.94)',
          'text-halo-width': 1.4,
        }
      } else if (isDark && layer.layout?.['text-field']) {
        layer.paint = {
          ...layer.paint,
          'text-color': '#cbd5e1',
          'text-halo-color': 'rgba(18, 24, 32, 0.92)',
          'text-halo-width': 1.3,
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
          'text-color': isDark ? '#7c8ca1' : '#78716c',
          'text-halo-color': isDark ? 'rgba(18, 24, 32, 0.88)' : 'rgba(255, 255, 255, 0.88)',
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
      intensity: isDark ? 0.28 : 0.32,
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

export function estimateRouteHeadingDeg(route, lat, lng) {
  const coords = route?.coordinates
  if (!Array.isArray(coords) || coords.length < 2) return null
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
  const nextIdx = (bestIdx + 1) % coords.length
  const a = { lat: coords[bestIdx][1], lng: coords[bestIdx][0] }
  const b = { lat: coords[nextIdx][1], lng: coords[nextIdx][0] }
  if (Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lng - b.lng) < 1e-7) {
    return null
  }
  return computeBearingDeg(a, b)
}

