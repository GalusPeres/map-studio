import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  canvasToExportDataUrl,
  type ExportFormat,
  type Rect,
} from '../lib/canvasRenderer'

export const GLOBE_MIN_DISTANCE = 0.2
export const GLOBE_MAX_DISTANCE = 5
export const GLOBE_ORTHO_VIEW_HEIGHT = 2.6

const GLOBE_CAMERA_RADIUS = 4

type GlobeViewProps = {
  adjustmentFilter: string
  controlsEnabled: boolean
  initialOrientation?: GlobeOrientation | null
  textureSource: HTMLCanvasElement | null
  waterColor: string
}

export type GlobeOrientation = {
  azimuth: number
  polar: number
  distance: number
}

export type GlobeViewHandle = {
  exportFrame: (width: number, height: number, frame: Rect, format: ExportFormat) => string | null
  getOrientation: () => GlobeOrientation | null
  setOrientation: (orientation: GlobeOrientation) => void
  setTextureSource: (source: HTMLCanvasElement) => void
  setWaterColor: (color: string) => void
}

export const GlobeView = forwardRef<GlobeViewHandle, GlobeViewProps>(function GlobeView(
  { adjustmentFilter, controlsEnabled, initialOrientation, textureSource, waterColor },
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const cameraRef = useRef<THREE.OrthographicCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const materialRef = useRef<THREE.ShaderMaterial | null>(null)
  const textureRef = useRef<THREE.Texture | null>(null)
  const renderRef = useRef<(() => void) | null>(null)

  const applyTextureSource = (source: HTMLCanvasElement) => {
    const material = materialRef.current
    const renderer = rendererRef.current
    if (!material || !renderer) {
      return
    }

    const texture = new THREE.CanvasTexture(source)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy()
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.generateMipmaps = true

    const previous = textureRef.current
    textureRef.current = texture
    material.uniforms.mapTexture.value = texture
    previous?.dispose()
    renderRef.current?.()
  }

  // Create the scene once. Texture and control toggles are handled separately so
  // regenerating the map material never resets the camera orientation.
  useEffect(() => {
    const host = hostRef.current
    if (!host) {
      return
    }

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    })
    rendererRef.current = renderer
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    host.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100)
    camera.position.set(0, 0, GLOBE_CAMERA_RADIUS)
    camera.zoom = 1 / 1.4
    cameraRef.current = camera

    const placeholderTexture = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1)
    placeholderTexture.needsUpdate = true
    textureRef.current = placeholderTexture
    const material = new THREE.ShaderMaterial({
      uniforms: {
        mapTexture: { value: placeholderTexture },
        seaColor: { value: new THREE.Color(waterColor) },
      },
      vertexShader: `
        varying vec2 vUv;

        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D mapTexture;
        uniform vec3 seaColor;
        varying vec2 vUv;

        void main() {
          vec4 mapColor = texture2D(mapTexture, vUv);
          vec3 finalColor = mix(seaColor, mapColor.rgb, mapColor.a);
          gl_FragColor = vec4(finalColor, 1.0);
          #include <colorspace_fragment>
        }
      `,
    })
    materialRef.current = material

    const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 160, 128), material)
    scene.add(sphere)

    const controls = new OrbitControls(camera, renderer.domElement)
    controlsRef.current = controls
    controls.enabled = controlsEnabled
    controls.enableDamping = false
    controls.enablePan = false
    controls.minZoom = 1 / GLOBE_MAX_DISTANCE
    controls.maxZoom = 1 / GLOBE_MIN_DISTANCE
    controls.zoomSpeed = 0.9

    if (initialOrientation) {
      const polar = THREE.MathUtils.clamp(initialOrientation.polar, 0.0001, Math.PI - 0.0001)
      const distance = THREE.MathUtils.clamp(
        initialOrientation.distance,
        GLOBE_MIN_DISTANCE,
        GLOBE_MAX_DISTANCE,
      )
      const spherical = new THREE.Spherical(
        GLOBE_CAMERA_RADIUS,
        polar,
        initialOrientation.azimuth,
      )
      camera.position.setFromSpherical(spherical).add(controls.target)
      camera.zoom = 1 / distance
      camera.updateProjectionMatrix()
      camera.lookAt(controls.target)
      controls.update()
    }

    const render = () => {
      renderer.render(scene, camera)
    }
    renderRef.current = render

    const resize = () => {
      const rect = host.getBoundingClientRect()
      const aspect = Math.max(rect.width, 1) / Math.max(rect.height, 1)
      camera.left = (-GLOBE_ORTHO_VIEW_HEIGHT * aspect) / 2
      camera.right = (GLOBE_ORTHO_VIEW_HEIGHT * aspect) / 2
      camera.top = GLOBE_ORTHO_VIEW_HEIGHT / 2
      camera.bottom = -GLOBE_ORTHO_VIEW_HEIGHT / 2
      renderer.setSize(rect.width, rect.height, false)
      camera.updateProjectionMatrix()
      render()
    }

    controls.addEventListener('change', render)
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()

    return () => {
      observer.disconnect()
      controls.removeEventListener('change', render)
      controls.dispose()
      textureRef.current?.dispose()
      sphere.geometry.dispose()
      material.dispose()
      renderer.dispose()
      renderer.domElement.remove()
      rendererRef.current = null
      cameraRef.current = null
      controlsRef.current = null
      materialRef.current = null
      textureRef.current = null
      renderRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Swap only the texture when the styled map changes — keeps the camera put.
  useEffect(() => {
    if (textureSource) {
      applyTextureSource(textureSource)
    }
  }, [textureSource])

  // Enable/disable orbit interaction without rebuilding the scene.
  useEffect(() => {
    if (controlsRef.current) {
      controlsRef.current.enabled = controlsEnabled
    }
  }, [controlsEnabled])

  useEffect(() => {
    const material = materialRef.current
    if (material) {
      material.uniforms.seaColor.value.set(waterColor)
      renderRef.current?.()
    }
  }, [waterColor])

  useImperativeHandle(ref, () => ({
    exportFrame(width: number, height: number, frame: Rect, format: ExportFormat) {
      const renderer = rendererRef.current
      const host = hostRef.current

      if (!renderer || !host) {
        return null
      }

      const source = renderer.domElement
      renderRef.current?.()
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

      ctx.filter = adjustmentFilter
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
    getOrientation() {
      const camera = cameraRef.current
      const controls = controlsRef.current
      if (!camera || !controls) {
        return null
      }
      const offset = camera.position.clone().sub(controls.target)
      const spherical = new THREE.Spherical().setFromVector3(offset)
      return {
        azimuth: spherical.theta,
        polar: spherical.phi,
        distance: 1 / camera.zoom,
      }
    },
    setOrientation(orientation: GlobeOrientation) {
      const camera = cameraRef.current
      const controls = controlsRef.current
      if (!camera || !controls) {
        return
      }
      const polar = THREE.MathUtils.clamp(orientation.polar, 0.0001, Math.PI - 0.0001)
      const distance = THREE.MathUtils.clamp(
        orientation.distance,
        GLOBE_MIN_DISTANCE,
        GLOBE_MAX_DISTANCE,
      )
      const spherical = new THREE.Spherical(
        GLOBE_CAMERA_RADIUS,
        polar,
        orientation.azimuth,
      )
      const offset = new THREE.Vector3().setFromSpherical(spherical)
      camera.position.copy(controls.target).add(offset)
      camera.zoom = 1 / distance
      camera.updateProjectionMatrix()
      camera.lookAt(controls.target)
      controls.update()
      renderRef.current?.()
    },
    setTextureSource(source: HTMLCanvasElement) {
      applyTextureSource(source)
    },
    setWaterColor(color: string) {
      const material = materialRef.current
      if (!material) {
        return
      }
      material.uniforms.seaColor.value.set(color)
      renderRef.current?.()
    },
  }))

  return <div className="globe-stage" ref={hostRef} style={{ filter: adjustmentFilter }} />
})
