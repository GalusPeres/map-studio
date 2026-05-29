import { contextBridge, ipcRenderer } from 'electron'

const api = {
  fetchImageDataUrl: (url: string) =>
    ipcRenderer.invoke('map-studio:fetch-image-data-url', url) as Promise<{
      contentType: string
      dataUrl: string
    }>,
  saveDataUrl: (dataUrl: string, suggestedName: string) =>
    ipcRenderer.invoke('map-studio:save-data-url', dataUrl, suggestedName) as Promise<{
      canceled: boolean
      filePath?: string
    }>,
}

contextBridge.exposeInMainWorld('mapStudio', api)
