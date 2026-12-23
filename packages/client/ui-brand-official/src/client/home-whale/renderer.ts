/** Procedural pixel-art Wind-Fire Wheel background animation for the home screen. */
import type { WhaleArtwork } from './artwork.ts'

/** Control of one attached home background decoration. */
export interface PixelWhaleHandle {
  /** Trigger an energetic spin burst; ignored while reduced motion is active or disposed. */
  play: () => void
  /**
   * Repaint at the next frame with the canvas's current size and theme, coalescing calls and ignored after disposal.
   */
  redraw: () => void
  /** Release animation frames and observers. */
  dispose: () => void
}

const NO_WHEEL: PixelWhaleHandle = { play: () => {}, redraw: () => {}, dispose: () => {} }

const TEMPLATE_SIZE = 72
const TEMPLATE_CENTER = TEMPLATE_SIZE / 2
const WHEEL_SCALE = TEMPLATE_SIZE / 1024
const IDLE_ANGULAR_SPEED = 0.24
const BURST_DURATION_MS = 2600
const BURST_PEAK_SPEED = 2.6

interface PixelCell {
  readonly dx: number
  readonly dy: number
  readonly color: string
  readonly alpha: number
  readonly isFlame: boolean
}

let cachedTemplate: readonly PixelCell[] | undefined

/**
 * Rasterize the Wind-Fire Wheel geometry once into a discrete pixel sprite list.
 * Each cell stores its offset from center and RYB pigment color so every frame
 * projects cleanly onto an axis-aligned pixel grid while rotating.
 */
function buildWheelTemplate(): readonly PixelCell[] {
  if (cachedTemplate !== undefined) return cachedTemplate
  const offscreen = document.createElement('canvas')
  offscreen.width = TEMPLATE_SIZE
  offscreen.height = TEMPLATE_SIZE
  const ctx = offscreen.getContext('2d')
  if (ctx === null) return []

  ctx.save()
  ctx.scale(WHEEL_SCALE, WHEEL_SCALE)

  const drawBlade = (): void => {
    const flameGrad = ctx.createLinearGradient(480, 300, 770, 155)
    flameGrad.addColorStop(0, '#D63031')
    flameGrad.addColorStop(0.48, '#EA580C')
    flameGrad.addColorStop(1, '#F4C430')
    ctx.fillStyle = flameGrad
    ctx.beginPath()
    ctx.moveTo(464, 304)
    ctx.bezierCurveTo(464, 214, 536, 138, 646, 132)
    ctx.bezierCurveTo(718, 128, 774, 158, 808, 202)
    ctx.bezierCurveTo(756, 184, 702, 192, 658, 224)
    ctx.bezierCurveTo(624, 248, 606, 284, 598, 318)
    ctx.bezierCurveTo(562, 298, 512, 294, 464, 304)
    ctx.closePath()
    ctx.fill()

    const wispGrad = ctx.createLinearGradient(620, 265, 825, 290)
    wispGrad.addColorStop(0, '#D63031')
    wispGrad.addColorStop(1, '#F4C430')
    ctx.fillStyle = wispGrad
    ctx.beginPath()
    ctx.moveTo(656, 266)
    ctx.bezierCurveTo(708, 238, 768, 236, 822, 264)
    ctx.bezierCurveTo(774, 268, 732, 284, 700, 314)
    ctx.bezierCurveTo(686, 294, 672, 278, 656, 266)
    ctx.closePath()
    ctx.fill()

    const spokeGrad = ctx.createLinearGradient(280, 260, 760, 780)
    spokeGrad.addColorStop(0, '#3F6DE8')
    spokeGrad.addColorStop(1, '#2A52BE')
    ctx.fillStyle = spokeGrad
    ctx.beginPath()
    ctx.moveTo(502, 454)
    ctx.bezierCurveTo(492, 396, 518, 352, 566, 328)
    ctx.lineTo(598, 350)
    ctx.bezierCurveTo(556, 372, 536, 410, 542, 462)
    ctx.closePath()
    ctx.fill()
  }

  for (let i = 0; i < 4; i++) {
    ctx.save()
    ctx.translate(512, 512)
    ctx.rotate((i * Math.PI) / 2)
    ctx.translate(-512, -512)
    drawBlade()
    ctx.restore()
  }

  const ringGrad = ctx.createLinearGradient(280, 260, 760, 780)
  ringGrad.addColorStop(0, '#3F6DE8')
  ringGrad.addColorStop(1, '#2A52BE')
  ctx.strokeStyle = ringGrad
  ctx.lineWidth = 64
  ctx.beginPath()
  ctx.arc(512, 512, 204, 0, Math.PI * 2)
  ctx.stroke()

  ctx.fillStyle = '#F4C430'
  ctx.beginPath()
  ctx.arc(512, 512, 82, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = '#D63031'
  ctx.beginPath()
  ctx.arc(512, 512, 44, 0, Math.PI * 2)
  ctx.fill()

  ctx.globalCompositeOperation = 'destination-out'
  ctx.beginPath()
  ctx.arc(512, 512, 18, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  const data = ctx.getImageData(0, 0, TEMPLATE_SIZE, TEMPLATE_SIZE).data
  const cells: PixelCell[] = []
  for (let y = 0; y < TEMPLATE_SIZE; y++) {
    for (let x = 0; x < TEMPLATE_SIZE; x++) {
      const idx = (y * TEMPLATE_SIZE + x) * 4
      const a = (data[idx + 3] as number) / 255
      if (a < 0.25) continue
      const r = data[idx] as number
      const g = data[idx + 1] as number
      const b = data[idx + 2] as number
      const isFlame = r > 170 && b < 130
      cells.push({
        dx: x - TEMPLATE_CENTER + 0.5,
        dy: y - TEMPLATE_CENTER + 0.5,
        color: `rgb(${r} ${g} ${b})`,
        alpha: Math.min(1, a * 1.1),
        isFlame,
      })
    }
  }
  offscreen.width = offscreen.height = 0
  cachedTemplate = cells
  return cells
}

/**
 * Bind a procedural pixel-art Wind-Fire Wheel background decoration to a canvas.
 * Gently rotates and floats on the home screen; clicking blank space triggers a
 * brief spin burst and toggles between square-pixel and dot-pixel rendering.
 * @param canvas - Presentation-owned output canvas.
 * @param options - Frame rate and opacity artwork configuration.
 * @param _atlasUrl - Unused legacy atlas parameter retained for signature compatibility.
 * @returns Playback trigger, redraw handle, and teardown.
 */
export function attachPixelWhale(
  canvas: HTMLCanvasElement,
  options: WhaleArtwork,
  _atlasUrl: string,
): PixelWhaleHandle {
  const context = canvas.getContext('2d')
  if (context === null) return NO_WHEEL
  const ctx = context
  const media = matchMedia('(prefers-reduced-motion: reduce)')
  const cells = buildWheelTemplate()
  if (cells.length === 0) return NO_WHEEL

  let disposed = false
  let visible = true
  let frame = 0
  let layoutFrame = 0
  let lastPaint = 0
  let lastTick = performance.now()
  let angle = 0
  let burstStarted: number | undefined
  let pixelStyle: 'square' | 'dot' = 'square'
  let width = 0
  let height = 0
  let cellSize = 6
  let centerX = 0
  let centerY = 0

  const moving = () => !media.matches
  const drawable = () => !disposed && !document.hidden && visible && width > 0 && height > 0

  function paint(now: number): void {
    ctx.clearRect(0, 0, width, height)
    if (!drawable()) return

    const dt = Math.min(0.1, Math.max(0, (now - lastTick) / 1000))
    lastTick = now

    let burstFactor = 0
    if (burstStarted !== undefined) {
      const progress = (now - burstStarted) / BURST_DURATION_MS
      if (progress >= 1) {
        burstStarted = undefined
      } else {
        burstFactor = Math.sin(progress * Math.PI)
      }
    }

    if (moving()) {
      angle = (angle + dt * (IDLE_ANGULAR_SPEED + burstFactor * BURST_PEAK_SPEED)) % (Math.PI * 2)
    }

    const bobY = moving() ? Math.sin(now * 0.0014) * cellSize * 1.4 : 0
    const swayX = moving() ? Math.cos(now * 0.0009) * cellSize * 0.9 : 0
    const pulseScale = 1 + burstFactor * 0.08
    const cos = Math.cos(angle) * pulseScale
    const sin = Math.sin(angle) * pulseScale
    const cx = centerX + swayX
    const cy = centerY + bobY
    const drawSize = Math.max(1.5, cellSize * 0.84)
    const radius = drawSize * 0.48
    const baseAlpha = Math.min(1, options.activeOpacity + burstFactor * 0.35)

    for (const cell of cells) {
      const rx = cell.dx * cos - cell.dy * sin
      const ry = cell.dx * sin + cell.dy * cos
      // Snap to the pixel grid so the rotating wheel keeps crisp pixel-art steps.
      const gx = Math.round(rx) * cellSize + cx
      const gy = Math.round(ry) * cellSize + cy
      const flicker = cell.isFlame && moving()
        ? 0.82 + 0.18 * Math.sin(now * 0.007 + cell.dx * 0.6 + cell.dy * 0.5)
        : 1
      ctx.globalAlpha = cell.alpha * baseAlpha * flicker
      ctx.fillStyle = cell.color
      if (pixelStyle === 'square') {
        ctx.fillRect(gx - drawSize / 2, gy - drawSize / 2, drawSize, drawSize)
      } else {
        ctx.beginPath()
        ctx.arc(gx, gy, radius, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.globalAlpha = 1
  }

  function tick(now: number): void {
    frame = 0
    if (!drawable()) return
    if (!moving()) {
      paint(now)
      return
    }
    const minInterval = 1000 / Math.min(options.frameRate, 30)
    if (now - lastPaint + 0.5 >= minInterval) {
      paint(now)
      lastPaint = now
    }
    frame = requestAnimationFrame(tick)
  }

  function resume(): void {
    cancelAnimationFrame(frame)
    frame = 0
    if (!drawable()) return
    lastTick = performance.now()
    paint(lastTick)
    lastPaint = lastTick
    if (moving()) frame = requestAnimationFrame(tick)
  }

  function resize(): void {
    width = canvas.clientWidth
    height = canvas.clientHeight
    const dpr = Math.min(devicePixelRatio, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const wheelDiameter = Math.min(Math.max(width * 0.56, 360), height * 0.78, 620)
    cellSize = Math.max(4, Math.round(wheelDiameter / TEMPLATE_SIZE))
    centerX = width / 2
    centerY = height * 0.44
    resume()
  }

  function scheduleResize(): void {
    if (disposed || layoutFrame !== 0) return
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0
      resize()
    })
  }

  function play(): void {
    if (disposed || !moving() || !drawable()) return
    pixelStyle = pixelStyle === 'square' ? 'dot' : 'square'
    burstStarted = performance.now()
    if (frame === 0) resume()
  }

  const sizeObserver = new ResizeObserver(scheduleResize)
  const visibilityObserver = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false
    resume()
  })
  sizeObserver.observe(canvas)
  visibilityObserver.observe(canvas)
  document.addEventListener('visibilitychange', resume)
  media.addEventListener('change', resume)
  resize()

  const dispose = (): void => {
    disposed = true
    cancelAnimationFrame(frame)
    frame = 0
    cancelAnimationFrame(layoutFrame)
    layoutFrame = 0
    ctx.clearRect(0, 0, width, height)
    sizeObserver.disconnect()
    visibilityObserver.disconnect()
    document.removeEventListener('visibilitychange', resume)
    media.removeEventListener('change', resume)
  }

  return { play, redraw: scheduleResize, dispose }
}
