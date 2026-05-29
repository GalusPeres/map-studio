declare module 'world-atlas/*.json' {
  const value: unknown
  export default value
}

interface Window {
  mapStudio?: {
    fetchImageDataUrl: (url: string) => Promise<{
      contentType: string
      dataUrl: string
    }>
    saveDataUrl: (
      dataUrl: string,
      suggestedName: string,
    ) => Promise<{
      canceled: boolean
      filePath?: string
    }>
  }
}
