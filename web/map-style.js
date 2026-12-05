const LIBERTY_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'

const RU_TEXT_FIELD = [
  'coalesce',
  ['get', 'name:ru'],
  ['get', 'name'],
  ['get', 'name:nonlatin'],
  ['get', 'name:latin'],
]

export const FALLBACK_MAP_STYLE = {
  version: 8,
  name: 'Offline fallback',
  sources: {},
  layers: [
    {
      id: 'background',
      type: 'background',
      paint: {
        'background-color': '#eef2f6',
      },
    },
  ],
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

function tuneLibertyStyle(style) {
  const layers = []
  let hasHousenumberLayer = false

  for (const rawLayer of style.layers || []) {
    const layer = structuredClone(rawLayer)

    if (layer.id === 'housenumber') {
      hasHousenumberLayer = true
    }

    if (layer.id === 'background' && layer.paint) {
      layer.paint['background-color'] = '#f4f3ef'
    }

    if (layer.id === 'building') {
      delete layer.maxzoom
      layer.minzoom = 13
      layer.paint = {
        ...layer.paint,
        'fill-color': '#e7e4dc',
        'fill-outline-color': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13,
          'rgba(186, 179, 166, 0.35)',
          15,
          '#cfc9bd',
        ],
      }
    }

    if (layer.id === 'building-3d') {
      layer.minzoom = 13.5
      layer.paint = {
        ...layer.paint,
        'fill-extrusion-color': [
          'interpolate',
          ['linear'],
          ['coalesce', ['get', 'render_height'], 10],
          0,
          '#ece9e2',
          16,
          '#e4e0d7',
          40,
          '#d9d4c9',
          85,
          '#ccc6b9',
        ],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-height': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13.5,
          0,
          14.2,
          ['coalesce', ['get', 'render_height'], 6],
        ],
        'fill-extrusion-opacity': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13.5,
          0,
          14.3,
          0.9,
          16,
          0.94,
        ],
        'fill-extrusion-vertical-gradient': true,
      }
    }

    if (layer.type === 'symbol' && layer.layout?.['text-field']) {
      if (usesMultilingualName(layer.layout['text-field'])) {
        layer.layout['text-field'] = RU_TEXT_FIELD
      }

      if (layer.id === 'highway-name-major' || layer.id === 'highway-name-minor') {
        layer.paint = {
          ...layer.paint,
          'text-color': '#2b3848',
          'text-halo-color': 'rgba(255, 255, 255, 0.94)',
          'text-halo-width': 1.4,
        }
      }

      if (layer.id === 'poi_transit') {
        layer.paint = {
          ...layer.paint,
          'text-color': '#184b96',
          'text-halo-color': 'rgba(255, 255, 255, 0.94)',
          'text-halo-width': 1.35,
        }
      }
    }

    layers.push(layer)

    if (layer.id === 'building-3d' && !hasHousenumberLayer && style.sources?.openmaptiles) {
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
          'text-color': '#6f6b63',
          'text-halo-color': 'rgba(255, 255, 255, 0.88)',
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
      color: '#ffffff',
      intensity: 0.32,
      position: [1.25, 210, 38],
    },
    layers,
  }
}

export async function loadRussianVectorStyle(timeoutMs = 7000) {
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
    const style = await res.json()
    return {
      style: tuneLibertyStyle(style),
      offline: false,
    }
  } catch {
    return {
      style: FALLBACK_MAP_STYLE,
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
