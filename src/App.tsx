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
import { GlobeView } from './components/GlobeView'
import {
  createCroppedExportDataUrl,
  imagePointFromScreen,
  renderScene,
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
  clearCurrentImage,
  loadCurrentImage,
  loadStudioState,
  saveCurrentImage,
  saveStudioState,
} from './lib/persistence'

type LoadState = 'idle' | 'loading' | 'ready' | 'error'
type ImageKind = 'local' | 'nasa' | 'none'
type EditorMode = 'navigate' | 'camera'
type ViewMode = 'map' | 'globe'
type IdleWindow = Window & {
  cancelIdleCallback?: (handle: number) => void
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
}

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

function getLiveCanvasTransform(
  stage: { width: number; height: number },
  image: { naturalHeight: number; naturalWidth: number } | null,
  renderedView: ViewState,
  liveView: ViewState,
) {
  if (!image || stage.width <= 1 || stage.height <= 1) {
    return 'none'
  }

  const rendered = getDrawTransform(stage, image, renderedView)
  const live = getDrawTransform(stage, image, liveView)
  const scaleX = live.drawWidth / Math.max(rendered.drawWidth, 1)
  const scaleY = live.drawHeight / Math.max(rendered.drawHeight, 1)
  const translateX = live.x - rendered.x * scaleX
  const translateY = live.y - rendered.y * scaleY

  if (
    Math.abs(scaleX - 1) < 0.0001 &&
    Math.abs(scaleY - 1) < 0.0001 &&
    Math.abs(translateX) < 0.1 &&
    Math.abs(translateY) < 0.1
  ) {
    return 'none'
  }

  return `translate(${translateX}px, ${translateY}px) scale(${scaleX}, ${scaleY})`
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawFrameRef = useRef<number | null>(null)
  const renderCommitTimeoutRef = useRef<number | null>(null)
  const globeExportRef = useRef<{
    exportFrame: (width: number, height: number, frame: Rect, format: ExportFormat) => string | null
  } | null>(null)
  const imageSaveFrameRef = useRef<number | null>(null)
  const textureFrameRef = useRef<number | null>(null)
  const stateSaveFrameRef = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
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
  const [imageSize, setImageSize] = useState<{ naturalHeight: number; naturalWidth: number } | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('idle')
  const [status, setStatus] = useState('Load a NASA map or import a local image.')
  const [cameraView, setCameraView] = useState<ViewState>(initialView)
  const [inspectView, setInspectView] = useState<ViewState>(initialInspectView)
  const [editorMode, setEditorMode] = useState<EditorMode>('camera')
  const [viewMode, setViewMode] = useState<ViewMode>('map')
  const [renderMode, setRenderMode] = useState<RenderMode>('styled')
  const [water, setWater] = useState<WaterStyle>(initialWater)
  const [adjustments, setAdjustments] = useState<ImageAdjustments>(initialAdjustments)
  const [overlays, setOverlays] = useState<OverlayStyle>(initialOverlays)
  const [relief, setRelief] = useState<ReliefStyle>(initialRelief)
  const [frameRect, setFrameRect] = useState<Rect | null>(null)
  const [stageSize, setStageSize] = useState({ height: 1, width: 1 })
  const [globeTextureUrl, setGlobeTextureUrl] = useState<string | null>(null)
  const [hasRestored, setHasRestored] = useState(false)
  const [lakePaths, setLakePaths] = useState(() => getLakePaths())
  const [renderedCameraView, setRenderedCameraView] = useState<ViewState>(initialView)

  const selectedSource = useMemo(
    () => mapSources.find((source) => source.id === sourceId) ?? mapSources[0],
    [sourceId],
  )
  const selectedResolution = resolutionOptions[resolutionIndex] ?? resolutionOptions[0]
  const selectedExportSize = exportSizes[exportIndex] ?? exportSizes[0]
  const mapCanvasStyle = useMemo(
    () => ({
      transform: getLiveCanvasTransform(stageSize, imageSize, renderedCameraView, cameraView),
      transformOrigin: '0 0',
    }),
    [cameraView, imageSize, renderedCameraView, stageSize],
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

      return {
        x: (x - centerX - inspectView.offsetX) / inspectView.zoom + centerX,
        y: (y - centerY - inspectView.offsetY) / inspectView.zoom + centerY,
      }
    },
    [inspectView],
  )

  const scheduleRenderCommit = useCallback(() => {
    if (renderCommitTimeoutRef.current !== null) {
      window.clearTimeout(renderCommitTimeoutRef.current)
    }

    renderCommitTimeoutRef.current = window.setTimeout(() => {
      setRenderedCameraView((current) => {
        if (
          current.offsetX === cameraView.offsetX &&
          current.offsetY === cameraView.offsetY &&
          current.stretchX === cameraView.stretchX &&
          current.stretchY === cameraView.stretchY &&
          current.zoom === cameraView.zoom
        ) {
          return current
        }

        return cameraView
      })
      renderCommitTimeoutRef.current = null
    }, 260)
  }, [cameraView])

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
        setWater(normalizeWater(savedState.water))
        setAdjustments(normalizeAdjustments(savedState.adjustments))
        setOverlays(savedState.overlays)
        setRelief(normalizeRelief(savedState.relief))
        setImageKind(restoredKind)

        if (restoredKind === 'nasa') {
          const source = mapSources.find((item) => item.id === savedState.sourceId) ?? mapSources[0]
          const resolution = resolutionOptions[savedState.resolutionIndex] ?? resolutionOptions[0]
          setLoadState('loading')
          setStatus('Restoring NASA image...')

          try {
            const dataUrl = await fetchNasaMapDataUrl(source, resolution, savedState.month, setStatus)

            if (!active) {
              return
            }

            setImageUrl(dataUrl)
            setLoadState('ready')
            setStatus('Last session restored.')
            clearCurrentImage().catch(() => undefined)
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

      const savedImage = savedState?.imageKind === 'local' || !savedState ? await loadCurrentImage() : null

      if (!active) {
        return
      }

      if (savedImage) {
        setImageUrl(savedImage)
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
    if (!hasRestored || loadState !== 'ready') {
      return
    }

    let active = true
    let timer: number | null = null
    let idleHandle: number | null = null
    const idleWindow = window as IdleWindow
    const warmDetailMask = () => {
      warmHighResolutionLakePath()
        .then(() => {
          if (active) {
            setLakePaths(getLakePaths())
          }
        })
        .catch(() => undefined)
    }

    if (idleWindow.requestIdleCallback) {
      idleHandle = idleWindow.requestIdleCallback(warmDetailMask)
    } else {
      timer = window.setTimeout(warmDetailMask, 3500)
    }

    return () => {
      active = false
      if (idleHandle !== null) {
        idleWindow.cancelIdleCallback?.(idleHandle)
      }
      if (timer !== null) {
        window.clearTimeout(timer)
      }
    }
  }, [hasRestored, loadState])

  useEffect(() => {
    if (!imageUrl) {
      return
    }

    scheduleRenderCommit()

    return () => {
      if (renderCommitTimeoutRef.current !== null) {
        window.clearTimeout(renderCommitTimeoutRef.current)
        renderCommitTimeoutRef.current = null
      }
    }
  }, [cameraView, imageUrl, scheduleRenderCommit])

  useEffect(() => {
    if (!hasRestored || !imageUrl || imageKind !== 'local') {
      return
    }

    if (imageSaveFrameRef.current !== null) {
      window.clearTimeout(imageSaveFrameRef.current)
    }

    imageSaveFrameRef.current = window.setTimeout(() => {
      saveCurrentImage(imageUrl).catch(() => {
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
  }, [hasRestored, imageKind, imageUrl])

  const loadNasaMap = useCallback(async () => {
    setLoadState('loading')
    setStatus('Loading NASA image...')

    try {
      const dataUrl = await fetchTiledNasaMap()
      setImageUrl(dataUrl)
      setImageKind('nasa')
      clearCurrentImage().catch(() => undefined)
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
  }, [fetchTiledNasaMap, resolutionIndex, selectedSource])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    const stage = stageRef.current
    const image = imageRef.current
    if (!canvas || !stage || !image || !image.complete) {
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

    renderScene(ctx, {
      adjustments,
      coastlineGeo,
      countryGeo: countryBordersGeo,
      image,
      lakePaths,
      landGeo,
      mode: renderMode,
      overlays,
      quality: 'final',
      relief,
      view: {
        offsetX: renderedCameraView.offsetX * pixelRatio,
        offsetY: renderedCameraView.offsetY * pixelRatio,
        stretchX: renderedCameraView.stretchX,
        stretchY: renderedCameraView.stretchY,
        zoom: renderedCameraView.zoom,
      },
      water,
    })
  }, [adjustments, lakePaths, overlays, relief, renderedCameraView, renderMode, water])

  const scheduleDraw = useCallback(() => {
    if (drawFrameRef.current !== null) {
      cancelAnimationFrame(drawFrameRef.current)
    }

    drawFrameRef.current = requestAnimationFrame(() => {
      drawFrameRef.current = null
      draw()
    })
  }, [draw])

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
    const stage = stageRef.current
    if (!stage) {
      return
    }

    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      const height = entry.contentRect.height
      setStageSize({ height, width })
      setFrameRect(computeExportFrame(width, height))
      draw()
    })
    observer.observe(stage)

    return () => observer.disconnect()
  }, [draw])

  const handleImageLoaded = useCallback(() => {
    const nextImage = new Image()
    imageRef.current = nextImage
    nextImage.onload = () => {
      setImageSize({
        naturalHeight: nextImage.naturalHeight,
        naturalWidth: nextImage.naturalWidth,
      })
      setImageRevision((current) => current + 1)
      draw()
    }
    nextImage.src = imageUrl ?? ''
  }, [draw, imageUrl])

  useEffect(() => {
    if (imageUrl) {
      handleImageLoaded()
    }
  }, [handleImageLoaded, imageUrl])

  useEffect(() => {
    const image = imageRef.current
    if (!image || !image.complete || viewMode !== 'globe') {
      return
    }

    if (textureFrameRef.current !== null) {
      window.clearTimeout(textureFrameRef.current)
    }

    textureFrameRef.current = window.setTimeout(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 2048
      canvas.height = 1024
      const ctx = canvas.getContext('2d')

      if (!ctx) {
        return
      }

      renderScene(ctx, {
        adjustments,
        coastlineGeo,
        countryGeo: countryBordersGeo,
        image,
        lakePaths,
        landGeo,
        mode: renderMode,
        overlays,
        relief,
        view: initialView,
        water,
      })

      setGlobeTextureUrl(canvas.toDataURL('image/png'))
      textureFrameRef.current = null
    }, 180)

    return () => {
      if (textureFrameRef.current !== null) {
        window.clearTimeout(textureFrameRef.current)
        textureFrameRef.current = null
      }
    }
  }, [adjustments, imageRevision, imageUrl, lakePaths, overlays, relief, renderMode, viewMode, water])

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

      const rect = stage.getBoundingClientRect()
      const centerX = rect.width / 2
      const centerY = rect.height / 2
      const nextZoom = clamp(inspectView.zoom * (event.deltaY > 0 ? 0.88 : 1.14), 0.2, 8)
      const stageX = event.clientX - rect.left
      const stageY = event.clientY - rect.top
      const worldX = (stageX - centerX - inspectView.offsetX) / inspectView.zoom
      const worldY = (stageY - centerY - inspectView.offsetY) / inspectView.zoom

      setInspectView({
        offsetX: stageX - centerX - worldX * nextZoom,
        offsetY: stageY - centerY - worldY * nextZoom,
        stretchX: inspectView.stretchX,
        stretchY: inspectView.stretchY,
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
    const point = imagePointFromScreen(screenX, screenY, stageSize, image, cameraView)
    const nextZoom = clamp(cameraView.zoom * (event.deltaY > 0 ? 0.88 : 1.14), 0.05, 20)
    const nextOffset = screenOffsetForImagePoint(
      point.x,
      point.y,
      screenX,
      screenY,
      stageSize,
      image,
      nextZoom,
      cameraView.stretchX,
      cameraView.stretchY,
    )

    setCameraView({
      offsetX: nextOffset.offsetX,
      offsetY: nextOffset.offsetY,
      stretchX: cameraView.stretchX,
      stretchY: cameraView.stretchY,
      zoom: nextZoom,
    })
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (viewMode === 'globe' && editorMode === 'camera') {
      return
    }

    event.currentTarget.setPointerCapture(event.pointerId)
    draggingRef.current = {
      cameraView,
      editorMode,
      inspectView,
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
      setInspectView({
        ...drag.inspectView,
        offsetX: drag.inspectView.offsetX + deltaX,
        offsetY: drag.inspectView.offsetY + deltaY,
      })
      return
    }

    setCameraView({
      ...drag.cameraView,
      offsetX: drag.cameraView.offsetX + deltaX / inspectView.zoom,
      offsetY: drag.cameraView.offsetY + deltaY / inspectView.zoom,
    })
  }

  const stopDragging = () => {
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
              onClick={() => setViewMode('map')}
            >
              <Map size={17} />
              2D
            </button>
            <button
              className={viewMode === 'globe' ? 'active' : ''}
              type="button"
              onClick={() => setViewMode('globe')}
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
          <div className="viewer-layer" style={{ transform: viewerTransform }}>
            {viewMode === 'map' ? (
              <canvas
                ref={canvasRef}
                aria-label="Map editor canvas"
                className="map-canvas"
                style={mapCanvasStyle}
              />
            ) : (
              <GlobeView
                controlsEnabled={editorMode === 'camera'}
                imageUrl={globeTextureUrl ?? imageUrl}
                ref={globeExportRef}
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
              onChange={(event) => setWater((current) => ({ ...current, color: event.target.value }))}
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
              value={water.coastFeather}
              onChange={(event) =>
                setWater((current) => ({ ...current, coastFeather: Number(event.target.value) }))
              }
            />
          </label>
          <label>
            Shallow reveal
            <input
              max="0.6"
              min="0"
              step="0.01"
              type="range"
              value={water.reveal}
              onChange={(event) =>
                setWater((current) => ({ ...current, reveal: Number(event.target.value) }))
              }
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
