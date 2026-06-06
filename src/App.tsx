import {
  Download,
  FileDown,
  Globe2,
  ImagePlus,
  Loader2,
  LocateFixed,
  Map,
  RefreshCw,
  Waves,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import {
  GlobeView,
  GLOBE_MAX_DISTANCE,
  GLOBE_MIN_DISTANCE,
  GLOBE_ORTHO_VIEW_HEIGHT,
  type GlobeOrientation,
  type GlobeViewHandle,
} from './components/GlobeView'
import {
  createCroppedExportDataUrl,
  imagePointFromScreen,
  renderWorldTexture,
  screenOffsetForImagePoint,
  type ExportFormat,
  type ImageAdjustments,
  type OverlayStyle,
  type Rect,
  type ReliefStyle,
  type RenderMode,
  type ViewState,
  type WaterStyle,
} from './lib/canvasRenderer'
import {
  coastlineGeo,
  countryBordersGeo,
  getLakePaths,
  landGeo,
  warmHighResolutionLakePath,
} from './lib/geoPaths'
import {
  buildGibsWmsUrl,
  exportSizes,
  mapSources,
  monthOptions,
  resolutionOptions,
  type MapSource,
  type ResolutionOption,
} from './lib/mapSources'
import {
  loadCurrentImage,
  loadStudioState,
  saveCurrentImage,
  saveStudioState,
} from './lib/persistence'

type LoadState = 'idle' | 'loading' | 'ready' | 'error'
type ImageKind = 'local' | 'nasa' | 'none'
type EditorMode = 'navigate' | 'camera'
type ViewMode = 'map' | 'globe'

const initialWater: WaterStyle = {
  coastFeather: 8,
  color: '#1d5f78',
  opacity: 0.42,
  reveal: 0.12,
}

const initialOverlays: OverlayStyle = {
  borders: false,
  coastlines: true,
}

const initialRelief: ReliefStyle = {
  enabled: false,
  strength: 28,
}

const initialView: ViewState = {
  offsetX: 0,
  offsetY: 0,
  stretchX: 1,
  stretchY: 1,
  zoom: 1,
}

const initialInspectView: ViewState = {
  offsetX: 0,
  offsetY: 0,
  stretchX: 1,
  stretchY: 1,
  zoom: 1,
}

const initialAdjustments: ImageAdjustments = {
  brightness: 100,
  contrast: 100,
  hue: 0,
  saturation: 100,
  vibrance: 0,
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

function mixHexColors(base: string, target: string, amount: number) {
  const parse = (color: string) => [
    Number.parseInt(color.slice(1, 3), 16),
    Number.parseInt(color.slice(3, 5), 16),
    Number.parseInt(color.slice(5, 7), 16),
  ]
  const baseRgb = parse(base)
  const targetRgb = parse(target)
  const mixed = baseRgb.map((channel, index) =>
    Math.round(channel + ((targetRgb[index] ?? channel) - channel) * clamp(amount, 0, 1)),
  )

  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}

function normalizeAdjustments(saved: Partial<ImageAdjustments> | undefined): ImageAdjustments {
  return {
    ...initialAdjustments,
    ...saved,
  }
}

function normalizeWater(saved: Partial<WaterStyle> | undefined): WaterStyle {
  const water = {
    ...initialWater,
    ...saved,
  }

  return {
    coastFeather: clamp(water.coastFeather, 0, 80),
    color: water.color,
    opacity: clamp(water.opacity, 0, 1),
    reveal: clamp(water.reveal, 0, 0.6),
  }
}

function normalizeView(saved: Partial<ViewState> | undefined): ViewState {
  return {
    ...initialView,
    ...saved,
  }
}

function normalizeRelief(saved: Partial<ReliefStyle> | undefined): ReliefStyle {
  return {
    ...initialRelief,
    ...saved,
  }
}

function getNasaImageLabel(sourceId: string, resolutionIndex: number) {
  const source = mapSources.find((item) => item.id === sourceId) ?? mapSources[0]
  const resolution = resolutionOptions[resolutionIndex] ?? resolutionOptions[0]

  return `${source.name} - ${resolution.label}`
}

function getNasaCacheKey(sourceId: string, resolutionIndex: number, month: string) {
  return `nasa:${sourceId}:${resolutionIndex}:${month}`
}

function computeExportFrame(width: number, height: number): Rect {
  const availableWidth = Math.max(240, width - 64)
  const availableHeight = Math.max(160, height - 64)
  const frameWidth = Math.min(availableWidth, availableHeight * (16 / 9))
  const frameHeight = frameWidth * (9 / 16)

  return {
    height: frameHeight,
    width: frameWidth,
    x: (width - frameWidth) / 2,
    y: (height - frameHeight) / 2,
  }
}

function getBaseDrawSize(stage: Rect | { width: number; height: number }, image: HTMLImageElement) {
  const fitScale = Math.min(stage.width / image.naturalWidth, stage.height / image.naturalHeight)

  return {
    height: image.naturalHeight * fitScale,
    width: image.naturalWidth * fitScale,
  }
}

function fitCameraToFrame(
  image: HTMLImageElement,
  stage: { width: number; height: number },
  frame: Rect,
  mode: 'contain' | 'cover',
  stretchX: number,
  stretchY: number,
): ViewState {
  const base = getBaseDrawSize(stage, image)
  const scaledWidth = base.width * stretchX
  const scaledHeight = base.height * stretchY
  const zoom =
    mode === 'contain'
      ? Math.min(frame.width / scaledWidth, frame.height / scaledHeight)
      : Math.max(frame.width / scaledWidth, frame.height / scaledHeight)

  return {
    offsetX: frame.x + frame.width / 2 - stage.width / 2,
    offsetY: frame.y + frame.height / 2 - stage.height / 2,
    stretchX,
    stretchY,
    zoom: clamp(zoom, 0.05, 20),
  }
}

function getDrawTransform(
  stage: { width: number; height: number },
  image: { naturalHeight: number; naturalWidth: number },
  view: ViewState,
) {
  const fitScale = Math.min(stage.width / image.naturalWidth, stage.height / image.naturalHeight)
  const drawWidth = image.naturalWidth * fitScale * view.zoom * view.stretchX
  const drawHeight = image.naturalHeight * fitScale * view.zoom * view.stretchY

  return {
    drawHeight,
    drawWidth,
    x: stage.width / 2 - drawWidth / 2 + view.offsetX,
    y: stage.height / 2 - drawHeight / 2 + view.offsetY,
  }
}

// Keep the image content framed by the export rect fixed when the stage resizes.
function rescaleViewForStage(
  image: { naturalHeight: number; naturalWidth: number },
  oldStage: { width: number; height: number },
  newStage: { width: number; height: number },
  oldFrame: Rect,
  newFrame: Rect,
  view: ViewState,
): ViewState {
  const oldDraw = getDrawTransform(oldStage, image, view)
  if (oldDraw.drawWidth <= 0 || oldDraw.drawHeight <= 0) {
    return view
  }

  const contentLeft = (oldFrame.x - oldDraw.x) / oldDraw.drawWidth
  const contentTop = (oldFrame.y - oldDraw.y) / oldDraw.drawHeight
  const contentWidth = oldFrame.width / oldDraw.drawWidth
  const contentHeight = oldFrame.height / oldDraw.drawHeight
  if (contentWidth <= 0 || contentHeight <= 0) {
    return view
  }

  const newDrawWidth = newFrame.width / contentWidth
  const newDrawHeight = newFrame.height / contentHeight
  const fitScale = Math.min(newStage.width / image.naturalWidth, newStage.height / image.naturalHeight)
  const zoomX = newDrawWidth / Math.max(image.naturalWidth * fitScale * view.stretchX, 1e-6)
  const zoomY = newDrawHeight / Math.max(image.naturalHeight * fitScale * view.stretchY, 1e-6)
  const newDrawX = newFrame.x - contentLeft * newDrawWidth
  const newDrawY = newFrame.y - contentTop * newDrawHeight

  return {
    offsetX: newDrawX - newStage.width / 2 + newDrawWidth / 2,
    offsetY: newDrawY - newStage.height / 2 + newDrawHeight / 2,
    stretchX: view.stretchX,
    stretchY: view.stretchY,
    zoom: clamp((zoomX + zoomY) / 2, 0.05, 20),
  }
}

// Shared geographic framing so the 2D and globe views can hand position/zoom to each other.
type GeoView = { lat: number; latSpan: number; lon: number }

function normalizeLon(lon: number) {
  return (((lon + 180) % 360) + 360) % 360 - 180
}

function viewToGeo(
  image: { naturalHeight: number; naturalWidth: number },
  stage: { width: number; height: number },
  frame: Rect,
  view: ViewState,
): GeoView {
  const draw = getDrawTransform(stage, image, view)
  const centerX = frame.x + frame.width / 2
  const centerY = frame.y + frame.height / 2
  const u = (centerX - draw.x) / Math.max(draw.drawWidth, 1e-6)
  const v = (centerY - draw.y) / Math.max(draw.drawHeight, 1e-6)
  return {
    lat: 90 - v * 180,
    latSpan: clamp((frame.height / Math.max(draw.drawHeight, 1e-6)) * 180, 1, 180),
    lon: normalizeLon(u * 360 - 180),
  }
}

function geoToView(
  image: { naturalHeight: number; naturalWidth: number },
  stage: { width: number; height: number },
  frame: Rect,
  stretchX: number,
  stretchY: number,
  geo: GeoView,
): ViewState {
  const drawHeight = (frame.height * 180) / clamp(geo.latSpan, 1, 180)
  const fitScale = Math.min(stage.width / image.naturalWidth, stage.height / image.naturalHeight)
  const zoom = clamp(drawHeight / Math.max(image.naturalHeight * fitScale * stretchY, 1e-6), 0.05, 20)
  const drawWidth = image.naturalWidth * fitScale * zoom * stretchX
  const resolvedHeight = image.naturalHeight * fitScale * zoom * stretchY
  const u = (geo.lon + 180) / 360
  const v = (90 - geo.lat) / 180
  const drawX = frame.x + frame.width / 2 - u * drawWidth
  const drawY = frame.y + frame.height / 2 - v * resolvedHeight

  return {
    offsetX: drawX - stage.width / 2 + drawWidth / 2,
    offsetY: drawY - stage.height / 2 + resolvedHeight / 2,
    stretchX,
    stretchY,
    zoom,
  }
}

function geoToOrientation(
  stage: { width: number; height: number },
  frame: Rect,
  geo: GeoView,
): GlobeOrientation {
  const frameRatio = frame.height / Math.max(stage.height, 1)
  const psi = (clamp(geo.latSpan, 1, 180) / 2) * (Math.PI / 180)
  const projectedHalfExtent = Math.max(Math.sin(psi), 1e-6)
  const distance = clamp(
    (2 * projectedHalfExtent) /
      Math.max(frameRatio * GLOBE_ORTHO_VIEW_HEIGHT, 1e-6),
    GLOBE_MIN_DISTANCE,
    GLOBE_MAX_DISTANCE,
  )
  return {
    azimuth: (geo.lon * Math.PI) / 180 + Math.PI / 2,
    distance,
    polar: Math.PI / 2 - (geo.lat * Math.PI) / 180,
  }
}

function orientationToGeo(
  stage: { width: number; height: number },
  frame: Rect,
  orientation: GlobeOrientation,
): GeoView {
  const frameRatio = frame.height / Math.max(stage.height, 1)
  const projectedHalfExtent = clamp(
    (frameRatio * GLOBE_ORTHO_VIEW_HEIGHT * orientation.distance) / 2,
    0,
    1,
  )
  const psi = Math.asin(projectedHalfExtent)
  return {
    lat: ((Math.PI / 2 - orientation.polar) * 180) / Math.PI,
    latSpan: clamp((2 * psi * 180) / Math.PI, 1, 180),
    lon: normalizeLon(((orientation.azimuth - Math.PI / 2) * 180) / Math.PI),
  }
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const worldTextureRef = useRef<HTMLCanvasElement | null>(null)
  const drawFrameRef = useRef<number | null>(null)
  const scheduleDrawRef = useRef<() => void>(() => undefined)
  const globeExportRef = useRef<GlobeViewHandle | null>(null)
  const worldTextureFrameRef = useRef<number | null>(null)
  const imageSaveFrameRef = useRef<number | null>(null)
  const stateSaveFrameRef = useRef<number | null>(null)
  const cameraStateCommitRef = useRef<number | null>(null)
  const inspectStateCommitRef = useRef<number | null>(null)
  const resizeCommitRef = useRef<number | null>(null)
  const resizeSessionRef = useRef<{
    cameraView: ViewState
    frame: Rect
    globeOrientation: GlobeOrientation | null
    renderedCameraView: ViewState
    stage: { height: number; width: number }
  } | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const viewerLayerRef = useRef<HTMLDivElement | null>(null)
  const stageSizeRef = useRef({ height: 1, width: 1 })
  const frameRectRef = useRef<Rect | null>(null)
  const viewModeRef = useRef<ViewMode>('map')
  const cameraViewRef = useRef<ViewState>(initialView)
  const renderedCameraViewRef = useRef<ViewState>(initialView)
  const inspectViewRef = useRef<ViewState>(initialInspectView)
  const draggingRef = useRef<{
    editorMode: EditorMode
    inspectView: ViewState
    cameraView: ViewState
    startX: number
    startY: number
  } | null>(null)

  const [sourceId, setSourceId] = useState(mapSources[0].id)
  const [month, setMonth] = useState('07')
  const [resolutionIndex, setResolutionIndex] = useState(0)
  const [exportIndex, setExportIndex] = useState(0)
  const [exportFormat, setExportFormat] = useState<ExportFormat>('png')
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [imageKind, setImageKind] = useState<ImageKind>('none')
  const [imageLabel, setImageLabel] = useState('No map loaded')
  const [imageRevision, setImageRevision] = useState(0)
  const [worldTextureSource, setWorldTextureSource] = useState<HTMLCanvasElement | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('idle')
  const [status, setStatus] = useState('Load a NASA map or import a local image.')
  const [cameraView, setCameraView] = useState<ViewState>(initialView)
  const [inspectView, setInspectView] = useState<ViewState>(initialInspectView)
  const [editorMode, setEditorMode] = useState<EditorMode>('camera')
  const [viewMode, setViewMode] = useState<ViewMode>('map')
  const [renderMode, setRenderMode] = useState<RenderMode>('styled')
  const [water, setWater] = useState<WaterStyle>(initialWater)
  const [coastBlurDraft, setCoastBlurDraft] = useState(initialWater.coastFeather)
  const [shallowRevealDraft, setShallowRevealDraft] = useState(initialWater.reveal)
  const [adjustments, setAdjustments] = useState<ImageAdjustments>(initialAdjustments)
  const [overlays, setOverlays] = useState<OverlayStyle>(initialOverlays)
  const [relief, setRelief] = useState<ReliefStyle>(initialRelief)
  const [frameRect, setFrameRect] = useState<Rect | null>(null)
  const [stageSize, setStageSize] = useState({ height: 1, width: 1 })
  const [globeInitialOrientation, setGlobeInitialOrientation] = useState<GlobeOrientation | null>(null)
  const [hasRestored, setHasRestored] = useState(false)
  const [lakePaths, setLakePaths] = useState(() => getLakePaths())
  const [renderedCameraView, setRenderedCameraView] = useState<ViewState>(initialView)

  const selectedSource = useMemo(
    () => mapSources.find((source) => source.id === sourceId) ?? mapSources[0],
    [sourceId],
  )
  const selectedResolution = resolutionOptions[resolutionIndex] ?? resolutionOptions[0]
  const selectedExportSize = exportSizes[exportIndex] ?? exportSizes[0]
  const seaDisplayColor = useMemo(
    () => mixHexColors('#0c1112', water.color, water.opacity),
    [water.color, water.opacity],
  )
  const mapAdjustmentFilter = useMemo(() => {
    const vividSaturation = adjustments.saturation + adjustments.vibrance * 1.8
    const vividContrast = adjustments.contrast + adjustments.vibrance * 0.22

    return [
      `brightness(${adjustments.brightness}%)`,
      `contrast(${vividContrast}%)`,
      `saturate(${vividSaturation}%)`,
      `hue-rotate(${adjustments.hue}deg)`,
    ].join(' ')
  }, [adjustments])
  const previewWater = useMemo<WaterStyle>(
    () => ({
      coastFeather: water.coastFeather,
      color: '#000000',
      opacity: initialWater.opacity,
      reveal: water.reveal,
    }),
    [water.coastFeather, water.reveal],
  )
  const viewerTransform = useMemo(
    () =>
      `translate(calc(-50% + ${inspectView.offsetX}px), calc(-50% + ${inspectView.offsetY}px)) scale(${inspectView.zoom})`,
    [inspectView],
  )
  const frameStyle = frameRect
    ? {
        height: `${frameRect.height}px`,
        left: `${frameRect.x}px`,
        top: `${frameRect.y}px`,
        width: `${frameRect.width}px`,
      }
    : undefined

  const getLogicalStagePoint = useCallback(
    (clientX: number, clientY: number) => {
      const stage = stageRef.current
      if (!stage) {
        return null
      }

      const rect = stage.getBoundingClientRect()
      const x = clientX - rect.left
      const y = clientY - rect.top
      const centerX = rect.width / 2
      const centerY = rect.height / 2

      const liveInspectView = inspectViewRef.current

      return {
        x: (x - centerX - liveInspectView.offsetX) / liveInspectView.zoom + centerX,
        y: (y - centerY - liveInspectView.offsetY) / liveInspectView.zoom + centerY,
      }
    },
    [],
  )

  const applyLiveCameraView = useCallback((nextView: ViewState, commitImmediately = false) => {
    cameraViewRef.current = nextView
    scheduleDrawRef.current()

    if (cameraStateCommitRef.current !== null) {
      window.clearTimeout(cameraStateCommitRef.current)
    }

    if (commitImmediately) {
      cameraStateCommitRef.current = null
      setCameraView(nextView)
      return
    }

    cameraStateCommitRef.current = window.setTimeout(() => {
      setCameraView(cameraViewRef.current)
      cameraStateCommitRef.current = null
    }, 90)
  }, [])

  const applyLiveInspectView = useCallback((nextView: ViewState, commitImmediately = false) => {
    inspectViewRef.current = nextView

    const viewerLayer = viewerLayerRef.current
    if (viewerLayer) {
      viewerLayer.style.transform =
        `translate(calc(-50% + ${nextView.offsetX}px), calc(-50% + ${nextView.offsetY}px)) scale(${nextView.zoom})`
    }

    if (inspectStateCommitRef.current !== null) {
      window.clearTimeout(inspectStateCommitRef.current)
    }

    if (commitImmediately) {
      inspectStateCommitRef.current = null
      setInspectView(nextView)
      return
    }

    inspectStateCommitRef.current = window.setTimeout(() => {
      setInspectView(inspectViewRef.current)
      inspectStateCommitRef.current = null
    }, 90)
  }, [])

  useLayoutEffect(() => {
    cameraViewRef.current = cameraView
    scheduleDrawRef.current()
  }, [cameraView])

  useEffect(() => {
    renderedCameraViewRef.current = renderedCameraView
  }, [renderedCameraView])

  useEffect(() => {
    inspectViewRef.current = inspectView
  }, [inspectView])

  useEffect(() => {
    return () => {
      if (cameraStateCommitRef.current !== null) {
        window.clearTimeout(cameraStateCommitRef.current)
      }
      if (inspectStateCommitRef.current !== null) {
        window.clearTimeout(inspectStateCommitRef.current)
      }
    }
  }, [])

  const fetchImageAsDataUrl = useCallback(async (url: string) => {
    if (window.mapStudio) {
      return window.mapStudio.fetchImageDataUrl(url)
    }

    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`Image request failed with ${response.status}`)
    }

    const blob = await response.blob()
    return {
      contentType: blob.type,
      dataUrl: await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
      }),
    }
  }, [])

  const loadImageElement = useCallback((dataUrl: string) => {
    return new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('Tile image could not be decoded.'))
      image.src = dataUrl
    })
  }, [])

  const canvasToObjectUrl = useCallback((canvas: HTMLCanvasElement, type = 'image/jpeg', quality = 0.96) => {
    return new Promise<string>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Large map image could not be encoded.'))
            return
          }

          resolve(URL.createObjectURL(blob))
        },
        type,
        quality,
      )
    })
  }, [])

  const fetchNasaMapDataUrl = useCallback(
    async (
      source: MapSource,
      resolution: ResolutionOption,
      requestedMonth: string,
      onProgress?: (message: string) => void,
    ) => {
      const columns = resolution.tileColumns ?? 1
      const rows = resolution.tileRows ?? 1

      if (columns === 1 && rows === 1) {
        const url = buildGibsWmsUrl(source, resolution.width, resolution.height, requestedMonth)

        return fetchImageAsDataUrl(url).then((result) => result.dataUrl)
      }

      const canvas = document.createElement('canvas')
      canvas.width = resolution.width
      canvas.height = resolution.height
      const ctx = canvas.getContext('2d')

      if (!ctx) {
        throw new Error('Large map canvas could not be created.')
      }

      type TileJob = {
        column: number
        row: number
      }
      const tileJobs: TileJob[] = []
      const tileWidth = Math.floor(resolution.width / columns)
      const tileHeight = Math.floor(resolution.height / rows)
      const tileCount = columns * rows

      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          tileJobs.push({ column, row })
        }
      }

      let completedTiles = 0
      let nextTile = 0
      const loadTile = async ({ column, row }: TileJob) => {
          const x = column * tileWidth
          const y = row * tileHeight
          const width = column === columns - 1 ? resolution.width - x : tileWidth
          const height = row === rows - 1 ? resolution.height - y : tileHeight
          const minLon = -180 + (360 / columns) * column
          const maxLon = -180 + (360 / columns) * (column + 1)
          const maxLat = 90 - (180 / rows) * row
          const minLat = 90 - (180 / rows) * (row + 1)
          const url = buildGibsWmsUrl(source, width, height, requestedMonth, {
            maxLat,
            maxLon,
            minLat,
            minLon,
          })
          const result = await fetchImageAsDataUrl(url)
          const tile = await loadImageElement(result.dataUrl)

          ctx.drawImage(tile, x, y, width, height)
          completedTiles += 1
          onProgress?.(`Loaded tile ${completedTiles}/${tileCount}...`)
      }

      const workerCount = Math.min(3, tileCount)
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (nextTile < tileJobs.length) {
            const tile = tileJobs[nextTile]
            nextTile += 1
            if (tile) {
              await loadTile(tile)
            }
          }
        }),
      )

      return canvasToObjectUrl(canvas, 'image/jpeg', 0.96)
    },
    [canvasToObjectUrl, fetchImageAsDataUrl, loadImageElement],
  )

  useEffect(() => {
    return () => {
      if (imageUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(imageUrl)
      }
    }
  }, [imageUrl])

  const fetchTiledNasaMap = useCallback(
    () => fetchNasaMapDataUrl(selectedSource, selectedResolution, month, setStatus),
    [fetchNasaMapDataUrl, month, selectedResolution, selectedSource],
  )

  useEffect(() => {
    let active = true

    async function restoreSession() {
      const savedState = loadStudioState()

      if (!active) {
        return
      }

      if (savedState) {
        const restoredKind = savedState.imageKind ?? 'nasa'
        const isCurrentState = savedState.version >= 5

        setSourceId(savedState.sourceId)
        setMonth(savedState.month)
        setResolutionIndex(savedState.resolutionIndex)
        setExportIndex(savedState.exportIndex)
        setExportFormat(savedState.exportFormat ?? 'png')
        setImageLabel(
          restoredKind === 'nasa'
            ? getNasaImageLabel(savedState.sourceId, savedState.resolutionIndex)
            : savedState.imageLabel,
        )
        const restoredView = isCurrentState ? normalizeView(savedState.cameraView ?? savedState.view) : initialView
        setCameraView(restoredView)
        setRenderedCameraView(restoredView)
        setInspectView(initialInspectView)
        setEditorMode('camera')
        setViewMode('map')
        setRenderMode(savedState.renderMode === 'heightmap' ? 'styled' : savedState.renderMode)
        const restoredWater = normalizeWater(savedState.water)
        setWater(restoredWater)
        setCoastBlurDraft(restoredWater.coastFeather)
        setShallowRevealDraft(restoredWater.reveal)
        setAdjustments(normalizeAdjustments(savedState.adjustments))
        setOverlays(savedState.overlays)
        setRelief(normalizeRelief(savedState.relief))
        setImageKind(restoredKind)

        if (restoredKind === 'nasa') {
          const source = mapSources.find((item) => item.id === savedState.sourceId) ?? mapSources[0]
          const resolution = resolutionOptions[savedState.resolutionIndex] ?? resolutionOptions[0]
          const cacheKey = getNasaCacheKey(
            savedState.sourceId,
            savedState.resolutionIndex,
            savedState.month,
          )
          setLoadState('loading')
          setStatus('Restoring cached NASA image...')

          try {
            const cachedImage = await loadCurrentImage(cacheKey)
            const dataUrl =
              cachedImage?.url ??
              (await fetchNasaMapDataUrl(source, resolution, savedState.month, setStatus))

            if (!active) {
              return
            }

            setImageUrl(dataUrl)
            setLoadState('ready')
            setStatus(cachedImage ? 'Last session restored from local cache.' : 'Last session restored.')

            if (!cachedImage) {
              saveCurrentImage(dataUrl, cacheKey).catch(() => undefined)
            }
          } catch {
            if (!active) {
              return
            }

            setLoadState('error')
            setStatus('NASA image could not be restored automatically.')
          }

          setHasRestored(true)
          return
        }
      }

      const savedImage =
        savedState?.imageKind === 'local' || !savedState
          ? await loadCurrentImage(savedState ? 'local' : undefined)
          : null

      if (!active) {
        return
      }

      if (savedImage) {
        setImageUrl(savedImage.url)
        setImageKind('local')
        setLoadState('ready')
        setStatus('Last session restored.')
      } else if (savedState) {
        setStatus('Settings restored. Reload the map if needed.')
      }

      setHasRestored(true)
    }

    restoreSession().catch(() => {
      if (active) {
        setHasRestored(true)
        setStatus('Saved session could not be read.')
      }
    })

    return () => {
      active = false
    }
  }, [fetchNasaMapDataUrl])

  useEffect(() => {
    if (!hasRestored) {
      return
    }

    if (stateSaveFrameRef.current !== null) {
      window.clearTimeout(stateSaveFrameRef.current)
    }

    stateSaveFrameRef.current = window.setTimeout(() => {
      saveStudioState({
        adjustments,
        cameraView,
        exportIndex,
        exportFormat,
        imageKind,
        imageLabel,
        month,
        overlays,
        renderMode,
        relief,
        resolutionIndex,
        savedAt: new Date().toISOString(),
        sourceId,
        version: 6,
        view: cameraView,
        viewMode,
        water,
      })
      stateSaveFrameRef.current = null
    }, 250)

    return () => {
      if (stateSaveFrameRef.current !== null) {
        window.clearTimeout(stateSaveFrameRef.current)
        stateSaveFrameRef.current = null
      }
    }
  }, [
    adjustments,
    cameraView,
    exportIndex,
    exportFormat,
    hasRestored,
    imageKind,
    imageLabel,
    month,
    overlays,
    renderMode,
    relief,
    resolutionIndex,
    sourceId,
    viewMode,
    water,
  ])

  useEffect(() => {
    if (!hasRestored || !imageUrl || imageKind === 'none') {
      return
    }

    if (imageSaveFrameRef.current !== null) {
      window.clearTimeout(imageSaveFrameRef.current)
    }

    imageSaveFrameRef.current = window.setTimeout(() => {
      const cacheKey =
        imageKind === 'nasa'
          ? getNasaCacheKey(sourceId, resolutionIndex, month)
          : 'local'
      saveCurrentImage(imageUrl, cacheKey).catch(() => {
        setStatus('Image could not be saved locally.')
      })
      imageSaveFrameRef.current = null
    }, 350)

    return () => {
      if (imageSaveFrameRef.current !== null) {
        window.clearTimeout(imageSaveFrameRef.current)
        imageSaveFrameRef.current = null
      }
    }
  }, [hasRestored, imageKind, imageUrl, month, resolutionIndex, sourceId])

  const loadNasaMap = useCallback(async () => {
    setLoadState('loading')
    setStatus('Loading NASA image...')

    try {
      const dataUrl = await fetchTiledNasaMap()
      setImageUrl(dataUrl)
      setImageKind('nasa')
      saveCurrentImage(
        dataUrl,
        getNasaCacheKey(selectedSource.id, resolutionIndex, month),
      ).catch(() => undefined)
      setImageLabel(getNasaImageLabel(selectedSource.id, resolutionIndex))
      setLoadState('ready')
      setCameraView(initialView)
      setRenderedCameraView(initialView)
      setInspectView(initialInspectView)
      setStatus(`Loaded: ${selectedSource.name}`)
    } catch (error) {
      setLoadState('error')
      setStatus(error instanceof Error ? error.message : 'Map could not be loaded.')
    }
  }, [fetchTiledNasaMap, month, resolutionIndex, selectedSource])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    const stage = stageRef.current
    const image = imageRef.current
    const worldTexture = worldTextureRef.current
    if (!canvas || !stage || !image || !image.complete || !worldTexture) {
      return
    }

    const rect = stage.getBoundingClientRect()
    const pixelRatio = 1
    const width = Math.max(1, Math.round(rect.width * pixelRatio))
    const height = Math.max(1, Math.round(rect.height * pixelRatio))

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return
    }

    const liveView = cameraViewRef.current
    const transform = getDrawTransform(
      { height, width },
      { naturalHeight: image.naturalHeight, naturalWidth: image.naturalWidth },
      {
        offsetX: liveView.offsetX * pixelRatio,
        offsetY: liveView.offsetY * pixelRatio,
        stretchX: liveView.stretchX,
        stretchY: liveView.stretchY,
        zoom: liveView.zoom,
      },
    )

    ctx.clearRect(0, 0, width, height)

    if (transform.drawWidth > 0) {
      const firstRepeat = Math.floor((0 - transform.x) / transform.drawWidth) - 1
      const lastRepeat = Math.ceil((width - transform.x) / transform.drawWidth) + 1

      for (let repeat = firstRepeat; repeat <= lastRepeat; repeat += 1) {
        ctx.drawImage(
          worldTexture,
          transform.x + repeat * transform.drawWidth,
          transform.y,
          transform.drawWidth,
          transform.drawHeight,
        )
      }
    }

    renderedCameraViewRef.current = liveView
  }, [])

  const scheduleDraw = useCallback(() => {
    if (drawFrameRef.current !== null) {
      cancelAnimationFrame(drawFrameRef.current)
    }

    drawFrameRef.current = requestAnimationFrame(() => {
      drawFrameRef.current = null
      draw()
    })
  }, [draw])

  useEffect(() => {
    scheduleDrawRef.current = scheduleDraw
  }, [scheduleDraw])

  useLayoutEffect(() => {
    scheduleDraw()

    return () => {
      if (drawFrameRef.current !== null) {
        cancelAnimationFrame(drawFrameRef.current)
        drawFrameRef.current = null
      }
    }
  }, [scheduleDraw, imageUrl])

  useEffect(() => {
    viewModeRef.current = viewMode
  }, [viewMode])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) {
      return
    }

    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      const height = entry.contentRect.height
      const newStage = { height, width }
      const newFrame = computeExportFrame(width, height)
      const oldStage = stageSizeRef.current
      const oldFrame = frameRectRef.current

      stageSizeRef.current = newStage
      frameRectRef.current = newFrame
      setStageSize(newStage)
      setFrameRect(newFrame)

      if (!oldFrame || oldStage.width <= 1 || oldStage.height <= 1) {
        scheduleDrawRef.current()
        return
      }

      if (!resizeSessionRef.current) {
        resizeSessionRef.current = {
          cameraView: cameraViewRef.current,
          frame: oldFrame,
          globeOrientation:
            viewModeRef.current === 'globe'
              ? globeExportRef.current?.getOrientation() ?? null
              : null,
          renderedCameraView: renderedCameraViewRef.current,
          stage: oldStage,
        }
      }

      if (resizeCommitRef.current !== null) {
        window.clearTimeout(resizeCommitRef.current)
      }

      resizeCommitRef.current = window.setTimeout(() => {
        const session = resizeSessionRef.current
        const image = imageRef.current
        const latestStage = stageSizeRef.current
        const latestFrame = frameRectRef.current

        if (session && image && latestFrame) {
          const dims = { naturalHeight: image.naturalHeight, naturalWidth: image.naturalWidth }
          const nextCamera = rescaleViewForStage(
            dims,
            session.stage,
            latestStage,
            session.frame,
            latestFrame,
            session.cameraView,
          )
          const nextRenderedCamera = rescaleViewForStage(
            dims,
            session.stage,
            latestStage,
            session.frame,
            latestFrame,
            session.renderedCameraView,
          )

          cameraViewRef.current = nextCamera
          renderedCameraViewRef.current = nextRenderedCamera
          setCameraView(nextCamera)
          setRenderedCameraView(nextRenderedCamera)

          if (session.globeOrientation) {
            const oldFrameRatio = session.frame.height / Math.max(session.stage.height, 1)
            const newFrameRatio = latestFrame.height / Math.max(latestStage.height, 1)
            globeExportRef.current?.setOrientation({
              ...session.globeOrientation,
              distance: clamp(
                session.globeOrientation.distance *
                  (oldFrameRatio / Math.max(newFrameRatio, 1e-6)),
                GLOBE_MIN_DISTANCE,
                GLOBE_MAX_DISTANCE,
              ),
            })
          }
        }

        resizeSessionRef.current = null
        resizeCommitRef.current = null
      }, 140)
    })
    observer.observe(stage)

    return () => {
      observer.disconnect()
      if (resizeCommitRef.current !== null) {
        window.clearTimeout(resizeCommitRef.current)
        resizeCommitRef.current = null
      }
    }
  }, [])

  const handleImageLoaded = useCallback(() => {
    const nextImage = new Image()
    imageRef.current = nextImage
    nextImage.onload = () => {
      setImageRevision((current) => current + 1)
      scheduleDrawRef.current()
    }
    nextImage.src = imageUrl ?? ''
  }, [imageUrl])

  useEffect(() => {
    if (imageUrl) {
      handleImageLoaded()
    }
  }, [handleImageLoaded, imageUrl])

  useEffect(() => {
    if (imageRevision === 0 || lakePaths.detail) {
      return
    }

    let active = true
    warmHighResolutionLakePath()
      .then(() => {
        if (active) {
          setLakePaths(getLakePaths())
        }
      })
      .catch(() => undefined)

    return () => {
      active = false
    }
  }, [imageRevision, lakePaths.detail])

  useEffect(() => {
    const image = imageRef.current
    if (!image || !image.complete || imageRevision === 0) {
      return
    }

    if (worldTextureFrameRef.current !== null) {
      window.clearTimeout(worldTextureFrameRef.current)
    }

    worldTextureFrameRef.current = window.setTimeout(() => {
      const texture = document.createElement('canvas')
      texture.width = image.naturalWidth
      texture.height = image.naturalHeight
      const ctx = texture.getContext('2d')
      if (!ctx) {
        return
      }

      renderWorldTexture(ctx, {
        adjustments: initialAdjustments,
        coastlineGeo,
        countryGeo: countryBordersGeo,
        image,
        lakePaths,
        landGeo,
        mode: renderMode,
        overlays,
        quality: 'final',
        relief,
        transparentWater: true,
        view: initialView,
        water: previewWater,
      })

      worldTextureRef.current = texture
      setWorldTextureSource(texture)
      scheduleDrawRef.current()
      worldTextureFrameRef.current = null
    }, 100)

    return () => {
      if (worldTextureFrameRef.current !== null) {
        window.clearTimeout(worldTextureFrameRef.current)
        worldTextureFrameRef.current = null
      }
    }
  }, [
    imageRevision,
    lakePaths,
    overlays,
    previewWater,
    relief,
    renderMode,
  ])

  const updateWaterColor = useCallback((color: string) => {
    setWater((current) => (current.color === color ? current : { ...current, color }))
  }, [])

  const commitCoastBlur = useCallback((value: number) => {
    setCoastBlurDraft(value)
    setWater((current) =>
      current.coastFeather === value
        ? current
        : { ...current, coastFeather: value },
    )
  }, [])

  const commitShallowReveal = useCallback((value: number) => {
    setShallowRevealDraft(value)
    setWater((current) =>
      current.reveal === value
        ? current
        : { ...current, reveal: value },
    )
  }, [])

  const handleFileSelected = (file: File | undefined) => {
    if (!file) {
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      setImageUrl(String(reader.result))
      setImageKind('local')
      setImageLabel(file.name)
      setLoadState('ready')
      setCameraView(initialView)
      setRenderedCameraView(initialView)
      setInspectView(initialInspectView)
      setStatus(`Local image loaded: ${file.name}`)
    }
    reader.readAsDataURL(file)
  }

  const enterGlobeView = () => {
    if (viewMode === 'globe') {
      return
    }
    const image = imageRef.current
    const frame = frameRect ?? computeExportFrame(stageSize.width, stageSize.height)
    if (image && stageSize.width > 1 && stageSize.height > 1) {
      const dims = { naturalHeight: image.naturalHeight, naturalWidth: image.naturalWidth }
      const geo = viewToGeo(dims, stageSize, frame, cameraView)
      setGlobeInitialOrientation(geoToOrientation(stageSize, frame, geo))
    }
    setViewMode('globe')
  }

  const enterMapView = () => {
    if (viewMode === 'map') {
      return
    }
    const image = imageRef.current
    const orientation = globeExportRef.current?.getOrientation()
    const frame = frameRect ?? computeExportFrame(stageSize.width, stageSize.height)
    if (image && orientation && stageSize.width > 1 && stageSize.height > 1) {
      const dims = { naturalHeight: image.naturalHeight, naturalWidth: image.naturalWidth }
      const geo = orientationToGeo(stageSize, frame, orientation)
      const nextView = geoToView(dims, stageSize, frame, cameraView.stretchX, cameraView.stretchY, geo)
      setCameraView(nextView)
      setRenderedCameraView(nextView)
    }
    setViewMode('map')
  }

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const image = imageRef.current
    if (viewMode === 'globe' && editorMode === 'camera') {
      return
    }

    event.preventDefault()
    const logicalPoint = getLogicalStagePoint(event.clientX, event.clientY)

    if (!logicalPoint) {
      return
    }

    if (editorMode === 'navigate') {
      const stage = stageRef.current
      if (!stage) {
        return
      }

      const liveInspectView = inspectViewRef.current
      const rect = stage.getBoundingClientRect()
      const centerX = rect.width / 2
      const centerY = rect.height / 2
      const nextZoom = clamp(liveInspectView.zoom * (event.deltaY > 0 ? 0.88 : 1.14), 0.2, 8)
      const stageX = event.clientX - rect.left
      const stageY = event.clientY - rect.top
      const worldX = (stageX - centerX - liveInspectView.offsetX) / liveInspectView.zoom
      const worldY = (stageY - centerY - liveInspectView.offsetY) / liveInspectView.zoom

      applyLiveInspectView({
        offsetX: stageX - centerX - worldX * nextZoom,
        offsetY: stageY - centerY - worldY * nextZoom,
        stretchX: liveInspectView.stretchX,
        stretchY: liveInspectView.stretchY,
        zoom: nextZoom,
      })
      return
    }

    const stage = stageRef.current
    if (!image || !stage) {
      return
    }

    const stageRect = stage.getBoundingClientRect()
    const screenX = logicalPoint.x
    const screenY = logicalPoint.y
    const stageSize = {
      width: stageRect.width,
      height: stageRect.height,
    }
    const liveCameraView = cameraViewRef.current
    const point = imagePointFromScreen(screenX, screenY, stageSize, image, liveCameraView)
    const nextZoom = clamp(liveCameraView.zoom * (event.deltaY > 0 ? 0.88 : 1.14), 0.05, 20)
    const nextOffset = screenOffsetForImagePoint(
      point.x,
      point.y,
      screenX,
      screenY,
      stageSize,
      image,
      nextZoom,
      liveCameraView.stretchX,
      liveCameraView.stretchY,
    )

    applyLiveCameraView({
      offsetX: nextOffset.offsetX,
      offsetY: nextOffset.offsetY,
      stretchX: liveCameraView.stretchX,
      stretchY: liveCameraView.stretchY,
      zoom: nextZoom,
    })
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (viewMode === 'globe' && editorMode === 'camera') {
      return
    }

    event.currentTarget.setPointerCapture(event.pointerId)
    draggingRef.current = {
      cameraView: cameraViewRef.current,
      editorMode,
      inspectView: inspectViewRef.current,
      startX: event.clientX,
      startY: event.clientY,
    }
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = draggingRef.current
    if (!drag) {
      return
    }

    const deltaX = event.clientX - drag.startX
    const deltaY = event.clientY - drag.startY

    if (drag.editorMode === 'navigate') {
      applyLiveInspectView({
        ...drag.inspectView,
        offsetX: drag.inspectView.offsetX + deltaX,
        offsetY: drag.inspectView.offsetY + deltaY,
      })
      return
    }

    applyLiveCameraView({
      ...drag.cameraView,
      offsetX: drag.cameraView.offsetX + deltaX / inspectViewRef.current.zoom,
      offsetY: drag.cameraView.offsetY + deltaY / inspectViewRef.current.zoom,
    })
  }

  const stopDragging = () => {
    const drag = draggingRef.current
    if (drag?.editorMode === 'navigate') {
      applyLiveInspectView(inspectViewRef.current, true)
    } else if (drag) {
      applyLiveCameraView(cameraViewRef.current, true)
    }
    draggingRef.current = null
  }

  const getStageFitContext = () => {
    const image = imageRef.current
    const stageBounds = stageRef.current?.getBoundingClientRect()

    if (!image || !stageBounds) {
      setStatus('Load a map first.')
      return null
    }

    const stageSize = {
      height: stageBounds.height,
      width: stageBounds.width,
    }

    return {
      frame: frameRect ?? computeExportFrame(stageSize.width, stageSize.height),
      image,
      stageSize,
    }
  }

  const fitMapInsideFrame = () => {
    const fit = getStageFitContext()
    if (!fit) {
      return
    }

    setCameraView((current) =>
      fitCameraToFrame(fit.image, fit.stageSize, fit.frame, 'contain', current.stretchX, current.stretchY),
    )
    setStatus('Map fitted inside the 16:9 frame.')
  }

  const fillCameraFrame = () => {
    const fit = getStageFitContext()
    if (!fit) {
      return
    }

    setCameraView((current) =>
      fitCameraToFrame(fit.image, fit.stageSize, fit.frame, 'cover', current.stretchX, current.stretchY),
    )
    setStatus('Map snapped to fill the 16:9 frame.')
  }

  const stretchToFrameRatio = () => {
    const fit = getStageFitContext()
    if (!fit) {
      return
    }

    const imageRatio = fit.image.naturalWidth / fit.image.naturalHeight
    const frameRatio = fit.frame.width / fit.frame.height
    const stretchY = imageRatio / frameRatio

    setCameraView(
      fitCameraToFrame(fit.image, fit.stageSize, fit.frame, 'contain', 1, clamp(stretchY, 0.25, 4)),
    )
    setStatus('Map stretched exactly to the 16:9 frame.')
  }

  const exportImage = async () => {
    const image = imageRef.current
    if (!image) {
      setStatus('Load a map before exporting.')
      return
    }

    const stageBounds = stageRef.current?.getBoundingClientRect()
    const stageSize = {
      height: stageBounds?.height ?? 720,
      width: stageBounds?.width ?? 1280,
    }
    const exportFrame = frameRect ?? computeExportFrame(stageSize.width, stageSize.height)

    if (viewMode === 'globe') {
      const dataUrl = globeExportRef.current?.exportFrame(
        selectedExportSize.width,
        selectedExportSize.height,
        exportFrame,
        exportFormat,
      )

      if (!dataUrl) {
        setStatus('Globe is not ready for export yet.')
        return
      }

      const extension = exportFormat === 'tiff' ? 'tif' : 'png'
      const filename = `map-studio-globe-${selectedExportSize.width}x${selectedExportSize.height}.${extension}`

      if (window.mapStudio) {
        const result = await window.mapStudio.saveDataUrl(dataUrl, filename)
        setStatus(result.canceled ? 'Export canceled.' : `Export saved: ${result.filePath}`)
        return
      }

      const link = document.createElement('a')
      link.href = dataUrl
      link.download = filename
      link.click()
      setStatus(`Export created: ${filename}`)
      return
    }

    let exportLakePaths = lakePaths
    try {
      await warmHighResolutionLakePath()
      exportLakePaths = getLakePaths()
      setLakePaths(exportLakePaths)
    } catch {
      setStatus('High resolution lakes could not be loaded; using the fast lake mask.')
    }

    const dataUrl = createCroppedExportDataUrl(
      {
        adjustments,
        coastlineGeo,
        countryGeo: countryBordersGeo,
        image,
        lakePaths: exportLakePaths,
        landGeo,
        mode: renderMode,
        overlays,
        relief,
        view: {
          offsetX: cameraView.offsetX,
          offsetY: cameraView.offsetY,
          stretchX: cameraView.stretchX,
          stretchY: cameraView.stretchY,
          zoom: cameraView.zoom,
        },
        water,
      },
      stageSize,
      exportFrame,
      selectedExportSize.width,
      selectedExportSize.height,
      exportFormat,
    )

    const suffix = renderMode === 'styled' ? 'styled' : renderMode
    const extension = exportFormat === 'tiff' ? 'tif' : 'png'
    const filename = `map-studio-${suffix}-${selectedExportSize.width}x${selectedExportSize.height}.${extension}`

    if (window.mapStudio) {
      const result = await window.mapStudio.saveDataUrl(dataUrl, filename)
      setStatus(result.canceled ? 'Export canceled.' : `Export saved: ${result.filePath}`)
      return
    }

    const link = document.createElement('a')
    link.href = dataUrl
    link.download = filename
    link.click()
    setStatus(`Export created: ${filename}`)
  }

  return (
    <main className="app-shell">
      <aside className="sidebar sidebar-left">
        <div className="brand">
          <Map size={24} />
          <div>
            <h1>Map Studio</h1>
            <p>NASA Blue Marble Editor</p>
          </div>
        </div>

        <section className="panel">
          <h2>Map</h2>
          <label>
            Source
            <select value={sourceId} onChange={(event) => setSourceId(event.target.value)}>
              {mapSources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name}
                </option>
              ))}
            </select>
          </label>
          <p className="hint">{selectedSource.description}</p>

          <label>
            Month
            <select
              disabled={!selectedSource.timed}
              value={month}
              onChange={(event) => setMonth(event.target.value)}
            >
              {monthOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label>
            Load resolution
            <select
              value={resolutionIndex}
              onChange={(event) => setResolutionIndex(Number(event.target.value))}
            >
              {resolutionOptions.map((option, index) => (
                <option key={option.label} value={index}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <button className="primary-action" type="button" onClick={loadNasaMap}>
            {loadState === 'loading' ? <Loader2 className="spin" size={18} /> : <Download size={18} />}
            Load
          </button>

          <button type="button" onClick={() => fileInputRef.current?.click()}>
            <ImagePlus size={18} />
            Local image
          </button>
          <input
            ref={fileInputRef}
            accept="image/*"
            hidden
            type="file"
            onChange={(event) => handleFileSelected(event.target.files?.[0])}
          />
        </section>

        <section className="panel">
          <h2>View</h2>
          <div className="segmented">
            <button
              className={editorMode === 'navigate' ? 'active' : ''}
              type="button"
              onClick={() => setEditorMode('navigate')}
            >
              Pan view
            </button>
            <button
              className={editorMode === 'camera' ? 'active' : ''}
              type="button"
              onClick={() => setEditorMode('camera')}
            >
              Camera
            </button>
          </div>
          <div className="segmented">
            <button
              className={viewMode === 'map' ? 'active' : ''}
              type="button"
              onClick={enterMapView}
            >
              <Map size={17} />
              2D
            </button>
            <button
              className={viewMode === 'globe' ? 'active' : ''}
              type="button"
              onClick={enterGlobeView}
            >
              <Globe2 size={17} />
              Globe
            </button>
          </div>
          <label>
            Camera zoom
            <input
              max="20"
              min="0.05"
              step="0.05"
              type="range"
              value={cameraView.zoom}
              onChange={(event) =>
                setCameraView((current) => ({ ...current, zoom: Number(event.target.value) }))
              }
            />
          </label>
          <div className="segmented">
            <button type="button" onClick={fitMapInsideFrame}>
              Fit inside
            </button>
            <button type="button" onClick={fillCameraFrame}>
              Fill frame
            </button>
          </div>
          <button type="button" onClick={stretchToFrameRatio}>
            <LocateFixed size={18} />
            Stretch to 16:9
          </button>
          <label>
            Stretch X
            <input
              max="2.5"
              min="0.4"
              step="0.01"
              type="range"
              value={cameraView.stretchX}
              onChange={(event) =>
                setCameraView((current) => ({ ...current, stretchX: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Stretch Y
            <input
              max="2.5"
              min="0.4"
              step="0.01"
              type="range"
              value={cameraView.stretchY}
              onChange={(event) =>
                setCameraView((current) => ({ ...current, stretchY: Number(event.target.value) }))
              }
            />
          </label>
          <button
            type="button"
            onClick={() => setCameraView((current) => ({ ...current, stretchX: 1, stretchY: 1 }))}
          >
            <RefreshCw size={18} />
            Reset stretch
          </button>
          <button type="button" onClick={() => setCameraView(normalizeView({ zoom: 1 }))}>
            <LocateFixed size={18} />
            Reset camera
          </button>
          <button type="button" onClick={() => setInspectView(initialInspectView)}>
            <LocateFixed size={18} />
            Center view
          </button>
        </section>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <span>{imageLabel}</span>
            <strong>{Math.round(cameraView.zoom * 100)}%</strong>
          </div>
          <p>{status}</p>
        </header>

        <div
          className={`stage-frame ${editorMode === 'camera' ? 'camera-mode' : 'navigate-mode'}`}
          onPointerCancel={stopDragging}
          onPointerDown={handlePointerDown}
          onPointerLeave={stopDragging}
          onPointerMove={handlePointerMove}
          onPointerUp={stopDragging}
          onWheel={handleWheel}
          ref={stageRef}
        >
          <div className="viewer-layer" ref={viewerLayerRef} style={{ transform: viewerTransform }}>
            {viewMode === 'map' ? (
              <div className="map-render-layer" style={{ filter: mapAdjustmentFilter }}>
                <div
                  className="water-layer"
                  style={{ backgroundColor: seaDisplayColor }}
                />
                <canvas
                  ref={canvasRef}
                  aria-label="Map editor canvas"
                  className="map-canvas"
                  style={{ transformOrigin: '0 0' }}
                />
              </div>
            ) : (
              <GlobeView
                adjustmentFilter={mapAdjustmentFilter}
                controlsEnabled={editorMode === 'camera'}
                initialOrientation={globeInitialOrientation}
                ref={globeExportRef}
                textureSource={worldTextureSource}
                waterColor={seaDisplayColor}
              />
            )}
            {frameStyle && <div className="export-frame" style={frameStyle} />}
          </div>
          {!imageUrl && (
            <div className="empty-state">
              <Waves size={32} />
              <span>Load NASA map</span>
            </div>
          )}
        </div>
      </section>

      <aside className="sidebar sidebar-right">
        <section className="panel">
          <h2>Map look</h2>
          <label>
            Brightness
            <input
              max="180"
              min="20"
              step="1"
              type="range"
              value={adjustments.brightness}
              onChange={(event) =>
                setAdjustments((current) => ({ ...current, brightness: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Contrast
            <input
              max="200"
              min="20"
              step="1"
              type="range"
              value={adjustments.contrast}
              onChange={(event) =>
                setAdjustments((current) => ({ ...current, contrast: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Saturation
            <input
              max="500"
              min="0"
              step="1"
              type="range"
              value={adjustments.saturation}
              onChange={(event) =>
                setAdjustments((current) => ({ ...current, saturation: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Vibrance
            <input
              max="100"
              min="0"
              step="1"
              type="range"
              value={adjustments.vibrance}
              onChange={(event) =>
                setAdjustments((current) => ({ ...current, vibrance: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Hue
            <input
              max="180"
              min="-180"
              step="1"
              type="range"
              value={adjustments.hue}
              onChange={(event) =>
                setAdjustments((current) => ({ ...current, hue: Number(event.target.value) }))
              }
            />
          </label>
          <button type="button" onClick={() => setAdjustments(initialAdjustments)}>
            <RefreshCw size={18} />
            Reset
          </button>
        </section>

        <section className="panel">
          <h2>Water</h2>
          <label>
            Sea color
            <input
              type="color"
              value={water.color}
              onInput={(event) => updateWaterColor(event.currentTarget.value)}
            />
          </label>
          <label>
            Sea tint
            <input
              max="1"
              min="0"
              step="0.01"
              type="range"
              value={water.opacity}
              onChange={(event) =>
                setWater((current) => ({ ...current, opacity: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Coast blur
            <input
              max="80"
              min="0"
              step="1"
              type="range"
              value={coastBlurDraft}
              onBlur={(event) => commitCoastBlur(Number(event.currentTarget.value))}
              onChange={(event) => setCoastBlurDraft(Number(event.target.value))}
              onKeyUp={(event) => commitCoastBlur(Number(event.currentTarget.value))}
              onPointerCancel={(event) => commitCoastBlur(Number(event.currentTarget.value))}
              onPointerUp={(event) => commitCoastBlur(Number(event.currentTarget.value))}
            />
          </label>
          <label>
            Shallow reveal
            <input
              max="0.6"
              min="0"
              step="0.01"
              type="range"
              value={shallowRevealDraft}
              onBlur={(event) => commitShallowReveal(Number(event.currentTarget.value))}
              onChange={(event) => setShallowRevealDraft(Number(event.target.value))}
              onKeyUp={(event) => commitShallowReveal(Number(event.currentTarget.value))}
              onPointerCancel={(event) => commitShallowReveal(Number(event.currentTarget.value))}
              onPointerUp={(event) => commitShallowReveal(Number(event.currentTarget.value))}
            />
          </label>
        </section>

        <section className="panel">
          <h2>Layer</h2>
          <label className="check-row">
            <input
              checked={overlays.coastlines}
              type="checkbox"
              onChange={(event) =>
                setOverlays((current) => ({ ...current, coastlines: event.target.checked }))
              }
            />
            Coastlines
          </label>
          <label className="check-row">
            <input
              checked={overlays.borders}
              type="checkbox"
              onChange={(event) =>
                setOverlays((current) => ({ ...current, borders: event.target.checked }))
              }
            />
            Country borders
          </label>
          <label className="check-row">
            <input
              checked={relief.enabled}
              type="checkbox"
              onChange={(event) =>
                setRelief((current) => ({ ...current, enabled: event.target.checked }))
              }
            />
            Height shading
          </label>
          <label>
            Shading strength
            <input
              max="100"
              min="0"
              step="1"
              type="range"
              value={relief.strength}
              onChange={(event) =>
                setRelief((current) => ({ ...current, strength: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Render output
            <select value={renderMode} onChange={(event) => setRenderMode(event.target.value as RenderMode)}>
              <option value="styled">Styled color map</option>
              <option value="land-only">Land mask only</option>
            </select>
          </label>
        </section>

        <section className="panel">
          <h2>Export</h2>
          <label>
            Size
            <select
              value={exportIndex}
              onChange={(event) => setExportIndex(Number(event.target.value))}
            >
              {exportSizes.map((option, index) => (
                <option key={option.label} value={index}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            File type
            <select
              value={exportFormat}
              onChange={(event) => setExportFormat(event.target.value as ExportFormat)}
            >
              <option value="png">PNG</option>
              <option value="tiff">TIFF</option>
            </select>
          </label>
          <button className="primary-action" type="button" onClick={exportImage}>
            <FileDown size={18} />
            Export {exportFormat.toUpperCase()}
          </button>
          <button type="button" onClick={draw}>
            <RefreshCw size={18} />
            Redraw
          </button>
        </section>
      </aside>
    </main>
  )
}

export default App
