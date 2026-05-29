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

export async function loadCurrentImage() {
  const db = await openAssetsDb()

  return new Promise<string | null>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(IMAGE_KEY)

    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const value = request.result as { dataUrl?: string } | undefined
      resolve(value?.dataUrl ?? null)
    }
  }).finally(() => db.close())
}

export async function saveCurrentImage(dataUrl: string) {
  const db = await openAssetsDb()

  return new Promise<void>((resolve, reject) => {
    const request = db
      .transaction(STORE_NAME, 'readwrite')
      .objectStore(STORE_NAME)
      .put({ dataUrl, savedAt: new Date().toISOString() }, IMAGE_KEY)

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
