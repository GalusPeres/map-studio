import { geoEquirectangular, geoPath, type GeoPermissibleObjects } from 'd3-geo'

export type ViewState = {
  offsetX: number
  offsetY: number
  stretchX: number
  stretchY: number
  zoom: number
}

export type WaterStyle = {
  coastFeather: number
  color: string
  opacity: number
  reveal: number
}

export type ImageAdjustments = {
  brightness: number
  contrast: number
  hue: number
  saturation: number
  vibrance: number
}

export type OverlayStyle = {
  borders: boolean
  coastlines: boolean
}

export type ReliefStyle = {
  enabled: boolean
  strength: number
}

export type RenderMode = 'styled' | 'land-only' | 'heightmap'
export type ExportFormat = 'png' | 'tiff'
export type RenderQuality = 'export' | 'final' | 'preview'

export type LakePaths = {
  detail?: Path2D
  preview: Path2D
}

export type SceneOptions = {
  adjustments: ImageAdjustments
  coastlineGeo: GeoPermissibleObjects
  countryGeo: GeoPermissibleObjects
  frame?: Rect
  image: HTMLImageElement
  lakePaths: LakePaths
  landGeo: GeoPermissibleObjects
  mode: RenderMode
  overlays: OverlayStyle
  quality?: RenderQuality
  relief: ReliefStyle
  transparentWater?: boolean
  view: ViewState
  water: WaterStyle
}

type Size = {
  height: number
  width: number
}

export type Rect = Size & {
  x: number
  y: number
}

let reusableOverlay: HTMLCanvasElement | null = null
const landMaskCache = new Map<string, HTMLCanvasElement>()
const coastMaskCache = new Map<string, HTMLCanvasElement>()
const overlayCache = new Map<string, HTMLCanvasElement>()
const worldLandMaskCache = new Map<string, HTMLCanvasElement>()
const worldPreviewMaskCache = new Map<string, HTMLCanvasElement>()

const MIN_MASK_WIDTH = 2048
const MAX_MASK_WIDTH = 8192

function rememberCanvas(cache: Map<string, HTMLCanvasElement>, key: string, canvas: HTMLCanvasElement, maxItems = 10) {
  cache.set(key, canvas)

  while (cache.size > maxItems) {
    const oldestKey = cache.keys().next().value
    if (!oldestKey) {
      break
    }
    cache.delete(oldestKey)
  }
}

function getCachedCanvas(cache: Map<string, HTMLCanvasElement>, key: string) {
  const canvas = cache.get(key)

  if (!canvas) {
    return null
  }

  cache.delete(key)
  cache.set(key, canvas)
  return canvas
}

function createSizedCanvas(size: Size) {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  return canvas
}

function getReusableOverlay(width: number, height: number) {
  if (!reusableOverlay) {
    reusableOverlay = document.createElement('canvas')
  }

  if (reusableOverlay.width !== width || reusableOverlay.height !== height) {
    reusableOverlay.width = width
    reusableOverlay.height = height
  }

  const ctx = reusableOverlay.getContext('2d')
  if (!ctx) {
    return null
  }

  ctx.clearRect(0, 0, width, height)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.filter = 'none'

  return {
    canvas: reusableOverlay,
    ctx,
  }
}

function getImageTransform(canvas: Size, image: HTMLImageElement, view: ViewState, frame?: Rect) {
  const renderFrame = frame ?? { x: 0, y: 0, width: canvas.width, height: canvas.height }
  const fitScale = Math.min(
    renderFrame.width / image.naturalWidth,
    renderFrame.height / image.naturalHeight,
  )
  const scale = fitScale * view.zoom
  const drawWidth = image.naturalWidth * scale * view.stretchX
  const drawHeight = image.naturalHeight * scale * view.stretchY

  return {
    drawHeight,
    drawWidth,
    scale,
    x: renderFrame.x + renderFrame.width / 2 - drawWidth / 2 + view.offsetX,
    y: renderFrame.y + renderFrame.height / 2 - drawHeight / 2 + view.offsetY,
  }
}

type ImageTransform = ReturnType<typeof getImageTransform>

function getRepeatOffsets(canvas: Size, transform: ImageTransform) {
  if (!Number.isFinite(transform.drawWidth) || transform.drawWidth <= 0) {
    return [0]
  }

  const first = Math.floor((0 - transform.x) / transform.drawWidth) - 1
  const last = Math.ceil((canvas.width - transform.x) / transform.drawWidth) + 1
  const offsets: number[] = []

  for (let index = first; index <= last; index += 1) {
    offsets.push(index * transform.drawWidth)
  }

  return offsets
}

function getCacheKey(
  canvas: Size,
  image: HTMLImageElement,
  view: ViewState,
  suffix: string,
  frame?: Rect,
) {
  return [
    canvas.width,
    canvas.height,
    image.naturalWidth,
    image.naturalHeight,
    Math.round(view.offsetX),
    Math.round(view.offsetY),
    Math.round(view.stretchX * 1000),
    Math.round(view.stretchY * 1000),
    Math.round(view.zoom * 1000),
    frame ? `${Math.round(frame.x)},${Math.round(frame.y)},${Math.round(frame.width)},${Math.round(frame.height)}` : 'full',
    suffix,
  ].join(':')
}

function getMapProjection(
  canvas: Size,
  image: HTMLImageElement,
  view: ViewState,
  frame?: Rect,
  repeatOffsetX = 0,
) {
  const transform = getImageTransform(canvas, image, view, frame)
  const projectedHeight = Math.max(1, transform.drawWidth / 2)
  const yScale = transform.drawHeight / projectedHeight
  const projectedY = transform.y + transform.drawHeight / 2 - projectedHeight / 2
  const projection = geoEquirectangular()
    .scale(transform.drawWidth / (2 * Math.PI))
    .translate([
      transform.x + repeatOffsetX + transform.drawWidth / 2,
      projectedY + projectedHeight / 2,
    ])
    .precision(0.1)

  return {
    path: geoPath(projection),
    projectedY,
    transform,
    yScale,
  }
}

function strokeGeo(
  ctx: CanvasRenderingContext2D,
  canvas: Size,
  image: HTMLImageElement,
  view: ViewState,
  geo: GeoPermissibleObjects,
  frame?: Rect,
) {
  const transform = getImageTransform(canvas, image, view, frame)
  const lineWidth = ctx.lineWidth

  getRepeatOffsets(canvas, transform).forEach((repeatOffsetX) => {
    const { path, projectedY, yScale } = getMapProjection(canvas, image, view, frame, repeatOffsetX)

    ctx.save()
    ctx.translate(0, transform.y)
    ctx.scale(1, yScale)
    ctx.translate(0, -projectedY)
    ctx.lineWidth = lineWidth / Math.max(0.1, Math.sqrt(Math.abs(yScale)))
    ctx.beginPath()
    path.context(ctx)(geo)
    ctx.stroke()
    ctx.restore()
  })
}

function selectLakePath(options: SceneOptions) {
  return options.quality !== 'preview' && options.lakePaths.detail
    ? { id: 'detail', path: options.lakePaths.detail }
    : { id: 'preview', path: options.lakePaths.preview }
}

function strokeMapPath(
  ctx: CanvasRenderingContext2D,
  canvas: Size,
  image: HTMLImageElement,
  view: ViewState,
  path: Path2D,
  frame?: Rect,
) {
  const transform = getImageTransform(canvas, image, view, frame)
  const lineWidth = ctx.lineWidth
  const strokeScale = Math.sqrt(Math.max(1, Math.abs(transform.drawWidth * transform.drawHeight)))

  getRepeatOffsets(canvas, transform).forEach((repeatOffsetX) => {
    ctx.save()
    ctx.translate(transform.x + repeatOffsetX, transform.y)
    ctx.scale(transform.drawWidth, transform.drawHeight)
    ctx.lineWidth = lineWidth / strokeScale
    ctx.stroke(path)
    ctx.restore()
  })
}

function drawBaseImage(ctx: CanvasRenderingContext2D, options: SceneOptions, canvas: Size) {
  const transform = getImageTransform(canvas, options.image, options.view, options.frame)

  ctx.save()
  ctx.filter = getAdjustmentFilter(options.adjustments)
  getRepeatOffsets(canvas, transform).forEach((repeatOffsetX) => {
    const x = transform.x + repeatOffsetX

    ctx.drawImage(
      options.image,
      x,
      transform.y,
      transform.drawWidth,
      transform.drawHeight,
    )
  })
  ctx.restore()
}

function drawTransformedCanvas(
  ctx: CanvasRenderingContext2D,
  canvas: Size,
  image: HTMLImageElement,
  view: ViewState,
  source: HTMLCanvasElement,
  frame?: Rect,
) {
  const transform = getImageTransform(canvas, image, view, frame)

  getRepeatOffsets(canvas, transform).forEach((repeatOffsetX) => {
    ctx.drawImage(
      source,
      transform.x + repeatOffsetX,
      transform.y,
      transform.drawWidth,
      transform.drawHeight,
    )
  })
}

function drawMapBackdrop(ctx: CanvasRenderingContext2D, options: SceneOptions, canvas: Size) {
  if (options.transparentWater) {
    return
  }

  const base = [12, 17, 18]
  const color = [
    Number.parseInt(options.water.color.slice(1, 3), 16),
    Number.parseInt(options.water.color.slice(3, 5), 16),
    Number.parseInt(options.water.color.slice(5, 7), 16),
  ]
  const tint = Math.min(Math.max(options.water.opacity, 0), 1)
  const mixed = base.map((channel, index) =>
    Math.round(channel + ((color[index] ?? channel) - channel) * tint),
  )
  ctx.fillStyle = `rgb(${mixed.join(' ')})`
  ctx.fillRect(0, 0, canvas.width, canvas.height)
}

function drawMaskedBaseImage(
  ctx: CanvasRenderingContext2D,
  options: SceneOptions,
  canvas: Size,
  mask: HTMLCanvasElement,
  opacity: number,
) {
  const overlay = getReusableOverlay(canvas.width, canvas.height)
  if (!overlay) {
    return
  }

  const overlayCtx = overlay.ctx
  drawBaseImage(overlayCtx, options, canvas)

  overlayCtx.globalCompositeOperation = 'destination-in'
  overlayCtx.drawImage(mask, 0, 0)
  overlayCtx.globalCompositeOperation = 'source-over'

  ctx.save()
  ctx.globalAlpha = opacity
  ctx.drawImage(overlay.canvas, 0, 0)
  ctx.restore()
}

function drawLandOnly(ctx: CanvasRenderingContext2D, options: SceneOptions, canvas: Size) {
  drawBaseImage(ctx, options, canvas)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(getLandMask(options, canvas, 0), 0, 0)
  ctx.globalCompositeOperation = 'source-over'
}

function getWorldMaskSize(canvas: Size) {
  const width = Math.min(
    MAX_MASK_WIDTH,
    Math.max(MIN_MASK_WIDTH, Math.round(canvas.width)),
  )
  return {
    height: Math.max(1, Math.round(width * (canvas.height / Math.max(canvas.width, 1)))),
    width,
  }
}

function getWorldLandMask(
  options: SceneOptions,
  lakeSelection: ReturnType<typeof selectLakePath>,
  canvas: Size,
) {
  const maskSize = getWorldMaskSize(canvas)
  const key = `world:land-v2:${lakeSelection.id}:${maskSize.width}x${maskSize.height}`
  const cached = worldLandMaskCache.get(key)

  if (cached) {
    return cached
  }

  const mask = createSizedCanvas(maskSize)
  const maskCtx = mask.getContext('2d')
  if (!maskCtx) {
    throw new Error('World mask canvas could not be created')
  }

  const projection = geoEquirectangular()
    .scale(maskSize.width / (2 * Math.PI))
    .translate([maskSize.width / 2, maskSize.height / 2])
    .precision(0.1)

  maskCtx.fillStyle = '#fff'
  maskCtx.fillRect(0, 0, maskSize.width, maskSize.height)
  maskCtx.globalCompositeOperation = 'destination-out'
  maskCtx.beginPath()
  geoPath(projection).context(maskCtx)(options.landGeo)
  maskCtx.fill('evenodd')
  maskCtx.save()
  maskCtx.scale(maskSize.width, maskSize.height)
  maskCtx.fill(lakeSelection.path, 'evenodd')
  maskCtx.restore()
  maskCtx.globalCompositeOperation = 'source-over'
  worldLandMaskCache.set(key, mask)

  return mask
}

function getWorldPreviewMask(options: SceneOptions, canvas: Size) {
  const lakeSelection = selectLakePath(options)
  const maskSize = getWorldMaskSize(canvas)
  const scaledFeather = Math.max(
    0,
    options.water.coastFeather * (maskSize.width / Math.max(canvas.width, 1)),
  )
  const key =
    `land-v2:${lakeSelection.id}:${maskSize.width}x${maskSize.height}:` +
    `${scaledFeather.toFixed(2)}:${options.water.reveal.toFixed(3)}`
  const cached = getCachedCanvas(worldPreviewMaskCache, key)

  if (cached) {
    return cached
  }

  const hardMask = getWorldLandMask(options, lakeSelection, canvas)
  const mask = createSizedCanvas(maskSize)
  const maskCtx = mask.getContext('2d')
  if (!maskCtx) {
    throw new Error('World preview mask canvas could not be created')
  }

  if (options.mode === 'styled' && options.water.reveal > 0 && scaledFeather > 0) {
    maskCtx.globalAlpha = options.water.reveal
    maskCtx.filter = `blur(${scaledFeather}px)`
    maskCtx.drawImage(hardMask, 0, 0)
    maskCtx.filter = 'none'
  }

  maskCtx.globalAlpha = 1
  maskCtx.drawImage(hardMask, 0, 0)
  rememberCanvas(worldPreviewMaskCache, key, mask, 8)
  return mask
}

function getLandMask(options: SceneOptions, canvas: Size, feather: number) {
  const roundedFeather = Math.round(feather)
  const lakeSelection = selectLakePath(options)
  const key = getCacheKey(canvas, options.image, options.view, `land:${roundedFeather}:${lakeSelection.id}`, options.frame)
  const cached = getCachedCanvas(landMaskCache, key)

  if (cached) {
    return cached
  }

  const mask = createSizedCanvas(canvas)
  const maskCtx = mask.getContext('2d')
  if (!maskCtx) {
    throw new Error('Mask canvas could not be created')
  }

  maskCtx.clearRect(0, 0, canvas.width, canvas.height)
  maskCtx.globalAlpha = 1
  maskCtx.globalCompositeOperation = 'source-over'

  if (roundedFeather > 0) {
    const hardMask = getLandMask(options, canvas, 0)
    maskCtx.filter = `blur(${roundedFeather}px)`
    maskCtx.drawImage(hardMask, 0, 0)
    maskCtx.filter = 'none'
    rememberCanvas(landMaskCache, key, mask, 6)
    return mask
  }

  maskCtx.fillStyle = '#fff'
  drawTransformedCanvas(
    maskCtx,
    canvas,
    options.image,
    options.view,
    getWorldLandMask(options, lakeSelection, canvas),
    options.frame,
  )
  maskCtx.filter = 'none'
  rememberCanvas(landMaskCache, key, mask, 6)

  return mask
}

function getCoastRevealMask(options: SceneOptions, canvas: Size, feather: number) {
  const roundedFeather = Math.round(feather)
  const key = getCacheKey(canvas, options.image, options.view, `coast:${roundedFeather}`, options.frame)
  const cached = getCachedCanvas(coastMaskCache, key)

  if (cached) {
    return cached
  }

  const softLand = getLandMask(options, canvas, roundedFeather)
  const hardLand = getLandMask(options, canvas, 0)
  const mask = createSizedCanvas(canvas)
  const maskCtx = mask.getContext('2d')

  if (!maskCtx) {
    throw new Error('Coast mask canvas could not be created')
  }

  maskCtx.clearRect(0, 0, canvas.width, canvas.height)
  maskCtx.drawImage(softLand, 0, 0)
  maskCtx.globalCompositeOperation = 'destination-out'
  maskCtx.drawImage(hardLand, 0, 0)
  maskCtx.globalCompositeOperation = 'source-over'
  rememberCanvas(coastMaskCache, key, mask, 6)

  return mask
}

function getOverlayCanvas(options: SceneOptions, canvas: Size) {
  if (!options.overlays.coastlines && !options.overlays.borders) {
    return null
  }

  const lakeSelection = selectLakePath(options)
  const key = getCacheKey(
    canvas,
    options.image,
    options.view,
    `overlays:${Number(options.overlays.coastlines)}:${Number(options.overlays.borders)}:${lakeSelection.id}`,
    options.frame,
  )

  const cached = getCachedCanvas(overlayCache, key)

  if (cached) {
    return cached
  }

  const overlay = createSizedCanvas(canvas)
  const overlayCtx = overlay.getContext('2d')
  if (!overlayCtx) {
    return null
  }

  overlayCtx.clearRect(0, 0, canvas.width, canvas.height)
  overlayCtx.lineCap = 'round'
  overlayCtx.lineJoin = 'round'
  const transform = getImageTransform(canvas, options.image, options.view, options.frame)

  if (options.overlays.coastlines) {
    overlayCtx.strokeStyle = 'rgba(247, 252, 246, 0.34)'
    overlayCtx.lineWidth = Math.max(0.35, 0.72 * Math.min(transform.scale, 1))
    strokeGeo(overlayCtx, canvas, options.image, options.view, options.coastlineGeo, options.frame)
    strokeMapPath(overlayCtx, canvas, options.image, options.view, lakeSelection.path, options.frame)
  }

  if (options.overlays.borders) {
    overlayCtx.strokeStyle = 'rgba(18, 24, 20, 0.38)'
    overlayCtx.lineWidth = Math.max(0.32, 0.58 * Math.min(transform.scale, 1))
    strokeGeo(overlayCtx, canvas, options.image, options.view, options.countryGeo, options.frame)
  }

  rememberCanvas(overlayCache, key, overlay, 4)

  return overlay
}

function convertToHeightmap(ctx: CanvasRenderingContext2D, canvas: Size) {
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const data = imageData.data

  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3] ?? 0

    if (alpha === 0) {
      continue
    }

    const red = data[index] ?? 0
    const green = data[index + 1] ?? 0
    const blue = data[index + 2] ?? 0
    const value = Math.round(red * 0.299 + green * 0.587 + blue * 0.114)

    data[index] = value
    data[index + 1] = value
    data[index + 2] = value
  }

  ctx.putImageData(imageData, 0, 0)
}

function applyReliefShading(ctx: CanvasRenderingContext2D, canvas: Size, strength: number) {
  if (strength <= 0) {
    return
  }

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const data = imageData.data
  const width = canvas.width
  const height = canvas.height
  const luminance = new Uint8ClampedArray(width * height)

  for (let pixel = 0, index = 0; index < data.length; pixel += 1, index += 4) {
    luminance[pixel] = Math.round(
      (data[index] ?? 0) * 0.299 + (data[index + 1] ?? 0) * 0.587 + (data[index + 2] ?? 0) * 0.114,
    )
  }

  const shadeStrength = strength / 100

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const pixel = y * width + x
      const left = luminance[pixel - 1] ?? 0
      const right = luminance[pixel + 1] ?? 0
      const up = luminance[pixel - width] ?? 0
      const down = luminance[pixel + width] ?? 0
      const slope = (left - right + up - down) * shadeStrength
      const light = Math.max(0.72, Math.min(1.28, 1 + slope / 128))
      const index = pixel * 4

      data[index] = Math.max(0, Math.min(255, Math.round((data[index] ?? 0) * light)))
      data[index + 1] = Math.max(0, Math.min(255, Math.round((data[index + 1] ?? 0) * light)))
      data[index + 2] = Math.max(0, Math.min(255, Math.round((data[index + 2] ?? 0) * light)))
    }
  }

  ctx.putImageData(imageData, 0, 0)
}

function getAdjustmentFilter(adjustments: ImageAdjustments) {
  const vividSaturation = adjustments.saturation + adjustments.vibrance * 1.8
  const vividContrast = adjustments.contrast + adjustments.vibrance * 0.22

  return [
    `brightness(${adjustments.brightness}%)`,
    `contrast(${vividContrast}%)`,
    `saturate(${vividSaturation}%)`,
    `hue-rotate(${adjustments.hue}deg)`,
  ].join(' ')
}

export function renderScene(ctx: CanvasRenderingContext2D, options: SceneOptions) {
  const canvas = {
    width: ctx.canvas.width,
    height: ctx.canvas.height,
  }
  const isPreview = options.quality === 'preview'

  ctx.clearRect(0, 0, canvas.width, canvas.height)

  if (options.mode === 'heightmap') {
    drawBaseImage(ctx, options, canvas)
    if (!isPreview) {
      convertToHeightmap(ctx, canvas)
    }
    return
  }

  if (options.mode === 'land-only') {
    drawLandOnly(ctx, options, canvas)
  } else {
    drawMapBackdrop(ctx, options, canvas)
    if (!isPreview && options.water.reveal > 0 && options.water.coastFeather > 0) {
      drawMaskedBaseImage(
        ctx,
        options,
        canvas,
        getCoastRevealMask(options, canvas, options.water.coastFeather),
        options.water.reveal,
      )
    }
    drawMaskedBaseImage(ctx, options, canvas, getLandMask(options, canvas, 0), 1)
    if (options.relief.enabled && !isPreview) {
      applyReliefShading(ctx, canvas, options.relief.strength)
    }
  }

  const overlay = isPreview ? null : getOverlayCanvas(options, canvas)
  if (overlay) {
    ctx.drawImage(overlay, 0, 0)
  }
}

export function renderWorldTexture(ctx: CanvasRenderingContext2D, options: SceneOptions) {
  const canvas = {
    width: ctx.canvas.width,
    height: ctx.canvas.height,
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height)
  drawBaseImage(ctx, options, canvas)

  if (options.mode === 'heightmap') {
    convertToHeightmap(ctx, canvas)
    return
  }

  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(getWorldPreviewMask(options, canvas), 0, 0, canvas.width, canvas.height)
  ctx.globalCompositeOperation = 'source-over'

  if (options.relief.enabled) {
    applyReliefShading(ctx, canvas, options.relief.strength)
  }

  const transform = getImageTransform(canvas, options.image, options.view, options.frame)
  const lakeSelection = selectLakePath(options)

  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (options.overlays.coastlines) {
    ctx.strokeStyle = 'rgba(247, 252, 246, 0.34)'
    ctx.lineWidth = Math.max(0.35, 0.72 * Math.min(transform.scale, 1))
    strokeGeo(ctx, canvas, options.image, options.view, options.coastlineGeo, options.frame)
    strokeMapPath(ctx, canvas, options.image, options.view, lakeSelection.path, options.frame)
  }

  if (options.overlays.borders) {
    ctx.strokeStyle = 'rgba(18, 24, 20, 0.38)'
    ctx.lineWidth = Math.max(0.32, 0.58 * Math.min(transform.scale, 1))
    strokeGeo(ctx, canvas, options.image, options.view, options.countryGeo, options.frame)
  }
}

function writeAscii(view: DataView, offset: number, value: string) {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index))
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...chunk)
  }

  return btoa(binary)
}

function canvasToTiffDataUrl(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    throw new Error('TIFF canvas could not be read')
  }

  const width = canvas.width
  const height = canvas.height
  const imageData = ctx.getImageData(0, 0, width, height).data
  const tagCount = 12
  const ifdOffset = 8
  const ifdSize = 2 + tagCount * 12 + 4
  const bitsOffset = ifdOffset + ifdSize
  const xResolutionOffset = bitsOffset + 6
  const yResolutionOffset = xResolutionOffset + 8
  const pixelOffset = yResolutionOffset + 8
  const pixelByteCount = width * height * 3
  const buffer = new ArrayBuffer(pixelOffset + pixelByteCount)
  const view = new DataView(buffer)

  writeAscii(view, 0, 'II')
  view.setUint16(2, 42, true)
  view.setUint32(4, ifdOffset, true)
  view.setUint16(ifdOffset, tagCount, true)

  let entryOffset = ifdOffset + 2
  const writeEntry = (tag: number, type: number, count: number, value: number) => {
    view.setUint16(entryOffset, tag, true)
    view.setUint16(entryOffset + 2, type, true)
    view.setUint32(entryOffset + 4, count, true)
    if (type === 3 && count === 1) {
      view.setUint16(entryOffset + 8, value, true)
      view.setUint16(entryOffset + 10, 0, true)
    } else {
      view.setUint32(entryOffset + 8, value, true)
    }
    entryOffset += 12
  }

  writeEntry(256, 4, 1, width)
  writeEntry(257, 4, 1, height)
  writeEntry(258, 3, 3, bitsOffset)
  writeEntry(259, 3, 1, 1)
  writeEntry(262, 3, 1, 2)
  writeEntry(273, 4, 1, pixelOffset)
  writeEntry(277, 3, 1, 3)
  writeEntry(278, 4, 1, height)
  writeEntry(279, 4, 1, pixelByteCount)
  writeEntry(282, 5, 1, xResolutionOffset)
  writeEntry(283, 5, 1, yResolutionOffset)
  writeEntry(296, 3, 1, 2)

  view.setUint32(ifdOffset + 2 + tagCount * 12, 0, true)
  view.setUint16(bitsOffset, 8, true)
  view.setUint16(bitsOffset + 2, 8, true)
  view.setUint16(bitsOffset + 4, 8, true)
  view.setUint32(xResolutionOffset, 72, true)
  view.setUint32(xResolutionOffset + 4, 1, true)
  view.setUint32(yResolutionOffset, 72, true)
  view.setUint32(yResolutionOffset + 4, 1, true)

  const pixels = new Uint8Array(buffer, pixelOffset, pixelByteCount)
  for (let source = 0, target = 0; source < imageData.length; source += 4, target += 3) {
    pixels[target] = imageData[source] ?? 0
    pixels[target + 1] = imageData[source + 1] ?? 0
    pixels[target + 2] = imageData[source + 2] ?? 0
  }

  return `data:image/tiff;base64,${arrayBufferToBase64(buffer)}`
}

export function canvasToExportDataUrl(canvas: HTMLCanvasElement, format: ExportFormat) {
  if (format === 'tiff') {
    return canvasToTiffDataUrl(canvas)
  }

  return canvas.toDataURL('image/png')
}

export function createExportDataUrl(
  options: SceneOptions,
  width: number,
  height: number,
  format: ExportFormat = 'png',
) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height

  const ctx = canvas.getContext('2d', {
    willReadFrequently: options.quality !== 'preview',
  })
  if (!ctx) {
    throw new Error('Export canvas could not be created')
  }

  renderScene(ctx, {
    ...options,
    quality: options.quality ?? 'export',
  })
  return canvasToExportDataUrl(canvas, format)
}

export function createCroppedExportDataUrl(
  options: SceneOptions,
  stage: Size,
  crop: Rect,
  width: number,
  height: number,
  format: ExportFormat = 'png',
) {
  const scale = width / crop.width
  const previewCanvas = document.createElement('canvas')
  previewCanvas.width = Math.max(1, Math.round(stage.width * scale))
  previewCanvas.height = Math.max(1, Math.round(stage.height * scale))

  const previewCtx = previewCanvas.getContext('2d', {
    willReadFrequently: options.quality !== 'preview',
  })
  if (!previewCtx) {
    throw new Error('Export preview canvas could not be created')
  }

  renderScene(previewCtx, {
    ...options,
    frame: undefined,
    quality: options.quality ?? 'export',
    view: {
      offsetX: options.view.offsetX * scale,
      offsetY: options.view.offsetY * scale,
      stretchX: options.view.stretchX,
      stretchY: options.view.stretchY,
      zoom: options.view.zoom,
    },
  })

  const outputCanvas = document.createElement('canvas')
  outputCanvas.width = width
  outputCanvas.height = height
  const outputCtx = outputCanvas.getContext('2d')
  if (!outputCtx) {
    throw new Error('Export output canvas could not be created')
  }

  outputCtx.drawImage(
    previewCanvas,
    crop.x * scale,
    crop.y * scale,
    crop.width * scale,
    crop.height * scale,
    0,
    0,
    width,
    height,
  )

  return canvasToExportDataUrl(outputCanvas, format)
}

export function imagePointFromScreen(
  screenX: number,
  screenY: number,
  canvas: Size,
  image: HTMLImageElement,
  view: ViewState,
) {
  const transform = getImageTransform(canvas, image, view)

  return {
    x: (screenX - transform.x) / transform.drawWidth,
    y: (screenY - transform.y) / transform.drawHeight,
  }
}

export function screenOffsetForImagePoint(
  pointX: number,
  pointY: number,
  screenX: number,
  screenY: number,
  canvas: Size,
  image: HTMLImageElement,
  zoom: number,
  stretchX: number,
  stretchY: number,
) {
  const fitScale = Math.min(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight)
  const drawWidth = image.naturalWidth * fitScale * zoom * stretchX
  const drawHeight = image.naturalHeight * fitScale * zoom * stretchY

  return {
    offsetX: screenX - canvas.width / 2 + drawWidth / 2 - pointX * drawWidth,
    offsetY: screenY - canvas.height / 2 + drawHeight / 2 - pointY * drawHeight,
  }
}
