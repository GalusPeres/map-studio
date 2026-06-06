import type {
  ImageAdjustments,
  ExportFormat,
  OverlayStyle,
  ReliefStyle,
  RenderMode,
  ViewState,
  WaterStyle,
} from './canvasRenderer'

export type SavedStudioState = {
  adjustments?: Partial<ImageAdjustments>
  cameraView?: ViewState
  editorMode?: 'navigate' | 'camera'
  exportFormat?: ExportFormat
  exportIndex: number
  imageKind?: 'local' | 'nasa' | 'none'
  imageLabel: string
  inspectView?: ViewState
  month: string
  overlays: OverlayStyle
  relief?: Partial<ReliefStyle>
  renderMode: RenderMode
  resolutionIndex: number
  sourceId: string
  savedAt: string
  version: 6
  /** @deprecated use cameraView */
  view: ViewState
  viewMode: 'map' | 'globe'
  water: Partial<WaterStyle>
}

const STATE_KEY = 'map-studio-state'
const DB_NAME = 'map-studio-assets'
const STORE_NAME = 'assets'
const IMAGE_KEY = 'current-image'

export type CachedImage = {
  cacheKey: string | null
  url: string
}

function openAssetsDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)

    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
    request.onupgradeneeded = () => {
      const db = request.result

      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME)
      }
    }
  })
}

export function loadStudioState() {
  const payload = localStorage.getItem(STATE_KEY)

  if (!payload) {
    return null
  }

  try {
    return JSON.parse(payload) as SavedStudioState
  } catch {
    return null
  }
}

export function saveStudioState(state: SavedStudioState) {
  localStorage.setItem(STATE_KEY, JSON.stringify(state))
}

export async function loadCurrentImage(expectedCacheKey?: string) {
  const db = await openAssetsDb()

  return new Promise<CachedImage | null>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(IMAGE_KEY)

    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const value = request.result as
        | { blob?: Blob; cacheKey?: string; dataUrl?: string }
        | undefined
      const cacheKey = value?.cacheKey ?? null

      const isLegacyLocalImage = expectedCacheKey === 'local' && cacheKey === null
      if (expectedCacheKey && cacheKey !== expectedCacheKey && !isLegacyLocalImage) {
        resolve(null)
        return
      }

      if (value?.blob) {
        resolve({ cacheKey, url: URL.createObjectURL(value.blob) })
        return
      }

      if (value?.dataUrl) {
        resolve({ cacheKey, url: value.dataUrl })
        return
      }

      resolve(null)
    }
  }).finally(() => db.close())
}

export async function saveCurrentImage(imageUrl: string, cacheKey: string) {
  const response = await fetch(imageUrl)
  if (!response.ok) {
    throw new Error('Cached image could not be read')
  }
  const blob = await response.blob()
  const db = await openAssetsDb()

  return new Promise<void>((resolve, reject) => {
    const request = db
      .transaction(STORE_NAME, 'readwrite')
      .objectStore(STORE_NAME)
      .put({ blob, cacheKey, savedAt: new Date().toISOString() }, IMAGE_KEY)

    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve()
  }).finally(() => db.close())
}

export async function clearCurrentImage() {
  const db = await openAssetsDb()

  return new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(IMAGE_KEY)

    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve()
  }).finally(() => db.close())
}
