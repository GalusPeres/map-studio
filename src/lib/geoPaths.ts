import type { FeatureCollection, Geometry } from 'geojson'
import { feature, mesh } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import countriesAtlas from 'world-atlas/countries-50m.json'
import landAtlas from 'world-atlas/land-50m.json'
import lakesPreviewPathData from '../data/lakesPreview10m.path.json'

type PathChunkPayload = {
  chunks: string[]
}

const landTopology = landAtlas as unknown as Topology
const countryTopology = countriesAtlas as unknown as Topology

const landObject = landTopology.objects.land as GeometryCollection
const countryObject = countryTopology.objects.countries as GeometryCollection

export const landGeo = feature(landTopology, landObject) as FeatureCollection
export const coastlineGeo = mesh(landTopology, landObject) as Geometry
export const countryBordersGeo = mesh(
  countryTopology,
  countryObject,
  (left, right) => left !== right,
) as Geometry

function createPathFromChunks(payload: PathChunkPayload) {
  const path = new Path2D()

  payload.chunks.forEach((chunk) => {
    path.addPath(new Path2D(chunk))
  })

  return path
}

export const lakesPreviewPath = createPathFromChunks(lakesPreviewPathData as PathChunkPayload)

let lakesDetailPath: Path2D | null = null
let lakesDetailRequest: Promise<Path2D> | null = null

export function getLakePaths() {
  return {
    detail: lakesDetailPath ?? undefined,
    preview: lakesPreviewPath,
  }
}

export function warmHighResolutionLakePath() {
  if (lakesDetailPath) {
    return Promise.resolve(lakesDetailPath)
  }

  if (!lakesDetailRequest) {
    lakesDetailRequest = import('../data/lakesDetail10m.path.json').then((module) => {
      lakesDetailPath = createPathFromChunks(module.default as PathChunkPayload)
      return lakesDetailPath
    })
  }

  return lakesDetailRequest
}
