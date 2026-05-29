import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const isDev = !app.isPackaged

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1120,
    minHeight: 760,
    title: 'Map Studio',
    backgroundColor: '#101417',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  if (isDev) {
    win.loadURL('http://127.0.0.1:5173')
    return
  }

  win.loadFile(path.join(__dirname, '../dist/index.html'))
}

ipcMain.handle('map-studio:fetch-image-data-url', async (_event, url: string) => {
  const response = await fetch(url)

  if (!response.ok) {
    throw new Error(`NASA image request failed with ${response.status}`)
  }

  const contentType = response.headers.get('content-type') ?? 'image/jpeg'
  const buffer = Buffer.from(await response.arrayBuffer())

  return {
    contentType,
    dataUrl: `data:${contentType};base64,${buffer.toString('base64')}`,
  }
})

ipcMain.handle(
  'map-studio:save-data-url',
  async (_event, dataUrl: string, suggestedName: string) => {
    const match = dataUrl.match(/^data:(?<mime>[^;]+);base64,(?<data>.+)$/)

    if (!match?.groups) {
      throw new Error('Unsupported export payload')
    }

    const extension = match.groups.mime.includes('jpeg')
      ? 'jpg'
      : match.groups.mime.includes('tiff')
        ? 'tif'
        : 'png'
    const defaultPath = path.join(app.getPath('pictures'), suggestedName)
    const result = await dialog.showSaveDialog({
      defaultPath,
      filters: [
        { name: extension.toUpperCase(), extensions: [extension] },
        { name: 'All files', extensions: ['*'] },
      ],
    })

    if (result.canceled || !result.filePath) {
      return { canceled: true }
    }

    await mkdir(path.dirname(result.filePath), { recursive: true })
    await writeFile(result.filePath, Buffer.from(match.groups.data, 'base64'))

    return { canceled: false, filePath: result.filePath }
  },
)

app.whenReady().then(() => {
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
