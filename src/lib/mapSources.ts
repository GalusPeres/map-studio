export type MapSource = {
  description: string
  format: 'image/jpeg' | 'image/png'
  id: string
  layer: string
  name: string
  timed: boolean
}

export type ResolutionOption = {
  height: number
  label: string
  tileColumns?: number
  tileRows?: number
  width: number
}

export const mapSources: MapSource[] = [
  {
    id: 'bmng-base',
    name: 'Blue Marble monthly map',
    description: 'True-color monthly composite from 2004',
    layer: 'BlueMarble_NextGeneration',
    format: 'image/jpeg',
    timed: true,
  },
  {
    id: 'bmng-relief',
    name: 'Blue Marble Relief',
    description: 'Shaded relief as a robust base map',
    layer: 'BlueMarble_ShadedRelief',
    format: 'image/jpeg',
    timed: false,
  },
  {
    id: 'bmng-bathymetry',
    name: 'Relief + Bathymetry',
    description: 'Land relief plus ocean-floor shading',
    layer: 'BlueMarble_ShadedRelief_Bathymetry',
    format: 'image/jpeg',
    timed: false,
  },
]

export const resolutionOptions: ResolutionOption[] = [
  { label: 'Preview 2048 x 1024', width: 2048, height: 1024 },
  { label: 'Studio 4096 x 2048', width: 4096, height: 2048 },
  { label: 'Detail 8192 x 4096', width: 8192, height: 4096 },
  { label: 'Large tiled 12288 x 6144', width: 12288, height: 6144, tileColumns: 3, tileRows: 2 },
  { label: 'Ultra tiled 16384 x 8192', width: 16384, height: 8192, tileColumns: 4, tileRows: 2 },
]

export const exportSizes = [
  { label: 'HD 1920 x 1080', width: 1920, height: 1080 },
  { label: 'QHD 2560 x 1440', width: 2560, height: 1440 },
  { label: '4K 3840 x 2160', width: 3840, height: 2160 },
  { label: '8K 7680 x 4320', width: 7680, height: 4320 },
]

export const monthOptions = [
  { label: 'January', value: '01' },
  { label: 'February', value: '02' },
  { label: 'March', value: '03' },
  { label: 'April', value: '04' },
  { label: 'May', value: '05' },
  { label: 'June', value: '06' },
  { label: 'July', value: '07' },
  { label: 'August', value: '08' },
  { label: 'September', value: '09' },
  { label: 'October', value: '10' },
  { label: 'November', value: '11' },
  { label: 'December', value: '12' },
]

type GeoBbox = {
  maxLat: number
  maxLon: number
  minLat: number
  minLon: number
}

export function buildGibsWmsUrl(
  source: MapSource,
  width: number,
  height: number,
  month: string,
  bbox: GeoBbox = {
    maxLat: 90,
    maxLon: 180,
    minLat: -90,
    minLon: -180,
  },
) {
  const params = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.3.0',
    REQUEST: 'GetMap',
    LAYERS: source.layer,
    STYLES: '',
    FORMAT: source.format,
    TRANSPARENT: 'false',
    CRS: 'EPSG:4326',
    BBOX: `${bbox.minLat},${bbox.minLon},${bbox.maxLat},${bbox.maxLon}`,
    WIDTH: String(width),
    HEIGHT: String(height),
  })

  if (source.timed) {
    params.set('TIME', `2004-${month}-01`)
  }

  return `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?${params.toString()}`
}
