import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { canvasToExportDataUrl, type ExportFormat, type Rect } from '../lib/canvasRenderer'

type GlobeViewProps = {
  controlsEnabled: boolean
  imageUrl: string | null
}

export type GlobeViewHandle = {
  exportFrame: (width: number, height: number, frame: Rect, format: ExportFormat) => string | null
}

export const GlobeView = forwardRef<GlobeViewHandle, GlobeViewProps>(function GlobeView(
  { controlsEnabled, imageUrl },
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host || !imageUrl) {
      return
    }

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    })
    rendererRef.current = renderer
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    host.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
    camera.position.set(0, 0, 3.45)

    const texture = new THREE.TextureLoader().load(imageUrl)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 8

    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(1, 96, 64),
      new THREE.MeshBasicMaterial({
        map: texture,
      }),
    )
    scene.add(sphere)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enabled = controlsEnabled
    controls.enableDamping = true
    controls.enablePan = false
    controls.minDistance = 2.15
    controls.maxDistance = 6

    let frame = 0
    const resize = () => {
      const rect = host.getBoundingClientRect()
      renderer.setSize(rect.width, rect.height, false)
      camera.aspect = Math.max(rect.width, 1) / Math.max(rect.height, 1)
      camera.updateProjectionMatrix()
    }

    const animate = () => {
      frame = requestAnimationFrame(animate)
      controls.update()
      renderer.render(scene, camera)
    }

    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()
    animate()

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      controls.dispose()
      texture.dispose()
      sphere.geometry.dispose()
      if (Array.isArray(sphere.material)) {
        sphere.material.forEach((material) => material.dispose())
      } else {
        sphere.material.dispose()
      }
      renderer.dispose()
      rendererRef.current = null
      renderer.domElement.remove()
    }
  }, [controlsEnabled, imageUrl])

  useImperativeHandle(ref, () => ({
    exportFrame(width: number, height: number, frame: Rect, format: ExportFormat) {
      const renderer = rendererRef.current
      const host = hostRef.current

      if (!renderer || !host) {
        return null
      }

      const source = renderer.domElement
      const rect = host.getBoundingClientRect()
      const scaleX = source.width / Math.max(rect.width, 1)
      const scaleY = source.height / Math.max(rect.height, 1)
      const output = document.createElement('canvas')
      output.width = width
      output.height = height
      const ctx = output.getContext('2d')

      if (!ctx) {
        return null
      }

      ctx.drawImage(
        source,
        frame.x * scaleX,
        frame.y * scaleY,
        frame.width * scaleX,
        frame.height * scaleY,
        0,
        0,
        width,
        height,
      )

      return canvasToExportDataUrl(output, format)
    },
  }))

  return <div className="globe-stage" ref={hostRef} />
})
