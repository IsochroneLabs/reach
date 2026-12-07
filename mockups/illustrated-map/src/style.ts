/** The "illustrated" MapLibre style: paper ground, watercolour land, warm relief, cream houses. */
import type { StyleSpecification } from 'maplibre-gl'

export const TERRAIN_EXAGGERATION = 2.0
/** Buildings are drawn taller than they are, so they still read next to the 2× relief. */
export const BUILDING_SCALE = 1.5

const DATA = `${import.meta.env.BASE_URL}data/`

export function illustratedStyle(demTiles: string): StyleSpecification {
  const kind = (k: string) => ['==', ['get', 'kind'], k] as ['==', ['get', string], string]
  const road = (c: string) => ['all', kind('road'), ['==', ['get', 'class'], c]] as unknown as ['all']
  const w = (z11: number, z13: number, z15: number, z17: number) =>
    ['interpolate', ['exponential', 1.6], ['zoom'], 11, z11, 13, z13, 15, z15, 17, z17] as unknown as number
  return {
    version: 8,
    name: 'reach illustrated (mockup)',
    sources: {
      dem: { type: 'raster-dem', tiles: [demTiles], tileSize: 512, encoding: 'terrarium', minzoom: 8, maxzoom: 12 },
      base: { type: 'geojson', data: `${DATA}base.geojson` },
    },
    sky: {
      'sky-color': '#F3F0E8',
      'horizon-color': '#EDE6D6',
      'fog-color': '#F3F0E8',
      'sky-horizon-blend': 0.8,
      'horizon-fog-blend': 0.6,
      'fog-ground-blend': 0.55,
      'atmosphere-blend': 0,
    },
    light: { anchor: 'map', position: [1.4, 220, 35], color: '#FFF4E2', intensity: 0.32 },
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-pattern': 'wash-paper' } },
      { id: 'farmland', type: 'fill', source: 'base', filter: kind('farmland'), paint: { 'fill-pattern': 'wash-farmland' } },
      { id: 'meadow', type: 'fill', source: 'base', filter: kind('meadow'), paint: { 'fill-pattern': 'wash-meadow' } },
      { id: 'orchard', type: 'fill', source: 'base', filter: kind('orchard'), paint: { 'fill-pattern': 'wash-orchard' } },
      { id: 'park', type: 'fill', source: 'base', filter: kind('park'), paint: { 'fill-pattern': 'wash-meadow' } },
      { id: 'residential', type: 'fill', source: 'base', filter: kind('residential'), paint: { 'fill-pattern': 'wash-residential' } },
      { id: 'forest', type: 'fill', source: 'base', filter: kind('forest'), paint: { 'fill-pattern': 'wash-forest' } },
      {
        id: 'forest-edge',
        type: 'line',
        source: 'base',
        filter: kind('forest'),
        paint: { 'line-color': '#8EA077', 'line-width': 1.2, 'line-blur': 1.5, 'line-opacity': 0.5 },
      },
      // water: soft lighter rim, then the river body
      {
        id: 'water-rim',
        type: 'line',
        source: 'base',
        filter: kind('water'),
        paint: { 'line-color': '#DCE3E4', 'line-width': w(1, 3, 6, 10), 'line-blur': w(1, 2, 4, 6) },
      },
      { id: 'water', type: 'fill', source: 'base', filter: kind('water'), paint: { 'fill-color': '#C9D3D8' } },
      {
        id: 'waterway',
        type: 'line',
        source: 'base',
        filter: kind('waterway'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#BFCBD1',
          'line-width': [
            'interpolate', ['exponential', 1.6], ['zoom'],
            11, ['match', ['get', 'class'], 'river', 2, 0.4],
            13, ['match', ['get', 'class'], 'river', 4, 0.8],
            15, ['match', ['get', 'class'], 'river', 10, 1.6],
            17, ['match', ['get', 'class'], 'river', 24, 3],
          ] as unknown as number,
          'line-blur': 0.6,
        },
      },
      // fit wash and relief are inserted here by main.ts (they need runtime images)
      {
        id: 'hillshade',
        type: 'hillshade',
        source: 'dem',
        paint: {
          'hillshade-shadow-color': '#6E5B47',
          'hillshade-highlight-color': '#FFF8EA',
          'hillshade-accent-color': '#8C7A62',
          'hillshade-exaggeration': 0.5,
          'hillshade-illumination-direction': 300,
        },
      },
      {
        id: 'path',
        type: 'line',
        source: 'base',
        filter: road('path'),
        minzoom: 13.5,
        paint: { 'line-color': '#B8AE9C', 'line-width': 0.8, 'line-dasharray': [2, 2] },
      },
      {
        id: 'rail',
        type: 'line',
        source: 'base',
        filter: kind('rail'),
        paint: { 'line-color': '#9D9486', 'line-width': w(0.6, 1, 1.6, 2.4), 'line-dasharray': [3, 2] },
      },
      {
        id: 'road-casing-minor',
        type: 'line',
        source: 'base',
        filter: road('minor'),
        minzoom: 12.5,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#BDB4A5', 'line-width': w(0.6, 1.4, 4.2, 9), 'line-opacity': 0.9 },
      },
      {
        id: 'road-casing-major',
        type: 'line',
        source: 'base',
        filter: road('major'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#AFA595', 'line-width': w(1.2, 2.6, 7, 14) },
      },
      {
        id: 'road-minor',
        type: 'line',
        source: 'base',
        filter: road('minor'),
        minzoom: 12.5,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ECE8E0', 'line-width': w(0.3, 0.8, 3, 7) },
      },
      {
        id: 'road-major',
        type: 'line',
        source: 'base',
        filter: road('major'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#F1EEE8', 'line-width': w(0.7, 1.8, 5.6, 11.5) },
      },
    ],
  }
}
