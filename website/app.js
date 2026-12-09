import { createRelightSurface } from './relight.js'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const lerp = (a, b, t) => a + (b - a) * t
const invLerp = (a, b, v) => clamp((v - a) / (b - a), 0, 1)
const smoothstep = (t) => {
  const c = clamp(t, 0, 1)
  return c * c * (3 - 2 * c)
}
const easeInOutCubic = (t) => {
  const c = clamp(t, 0, 1)
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2
}

const params = new URLSearchParams(window.location.search)
const isScreenshot = params.get('screenshot') === '1'
const reducedQuery = params.get('reducedMotion') === '1'
const forcedP = params.has('p') ? clamp(Number(params.get('p')) || 0, 0, 1) : null

const mqReduced = window.matchMedia('(prefers-reduced-motion: reduce)')
const mqFine = window.matchMedia('(hover: hover) and (pointer: fine)')
const isReduced = () => reducedQuery || mqReduced.matches

if (isScreenshot) document.documentElement.classList.add('screenshot-mode')
if (isReduced()) document.documentElement.classList.add('reduced-motion')

const el = (id) => document.getElementById(id)

const nodes = {
  loader: el('stage-loader'),
  header: el('corner-header'),
  brandTop: el('brand-top'),
  s1: el('scene-1'),
  s2: el('scene-2'),
  s3: el('scene-3'),
  s4: el('scene-4'),
  s5: el('scene-5'),
  s1Scene: el('s1-scene'),
  s1Title: el('s1-title-layer'),
  s1Mid: el('s1-mid'),
  s1NearL: el('s1-near-left'),
  s1NearR: el('s1-near-right'),
  s2Plane: el('s2-plane'),
  s2Mid: el('s2-mid'),
  s2Near: el('s2-near'),
  s3Plane: el('s3-plane'),
  s3Mid: el('s3-mid'),
  s3Near: el('s3-near'),
  s4Plane: el('s4-plane'),
  s4Mid: el('s4-mid'),
  s4Near: el('s4-near'),
  s5Plane: el('s5-plane'),
  s5Mid: el('s5-mid'),
  s5NearL: el('s5-near-left'),
  s5NearR: el('s5-near-right'),
  laptopGlare: el('laptop-glare'),
  wipeVert: el('wipe-vert'),
  wipeHoriz: el('wipe-horiz'),
  doorL: el('door-left'),
  doorR: el('door-right'),
  b2: el('beat-2'),
  b3: el('beat-3'),
  b4: el('beat-4'),
  b5: el('beat-5'),
}

const railDots = Array.from(document.querySelectorAll('[data-chapter]'))

// Five clean chapter stops (Lectern, Courses, Past exams, Cards, Download)
const CHAPTER_STOPS = [0, 0.25, 0.5, 0.74, 0.98]

// Strictly one-way transition windows between the 5 scenes
const T12 = [0.09, 0.16]
const T23 = [0.34, 0.41]
const T34 = [0.59, 0.66]
const T45 = [0.82, 0.89]

// Measured solid wipe spine centers from inspect-alpha
const VERT_CENTER = 51.67
const HORIZ_CENTER = 50.07

// Cached viewport metrics so render() never triggers forced synchronous layout
let isMobile = window.innerWidth <= 780
let maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight)

function updateLayoutMetrics() {
  isMobile = window.innerWidth <= 780
  maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight)
}

// Deferred WebGL2 studio relighting & metric-depth relief on Scenes 2, 3, and 4
const stageRelight = { s2: null, s3: null, s4: null }
function initRelightSurfaces() {
  if (isScreenshot || isReduced()) return
  for (const key of ['s2', 's3', 's4']) {
    const canvas = el(`${key}-relight`)
    if (canvas) {
      stageRelight[key] = createRelightSurface(canvas, {
        colorSrc: `assets/layers/${key}-scene-3840.webp`,
        normalSrc: `assets/maps/${key}-normals.webp`,
        depthSrc: `assets/maps/${key}-depth.webp`,
      })
    }
  }
}

function setActive(node, on) {
  const wasOn = node.classList.contains('is-active')
  if (wasOn === on) return
  node.classList.toggle('is-active', on)
  if (!on) node.style.clipPath = ''
}

function setTransform(node, tx, ty, sc = 1) {
  node.style.transform = `translate3d(${tx.toFixed(3)}%, ${ty.toFixed(3)}%, 0) scale(${sc.toFixed(4)})`
}

function setBeat(node, opacity, dy = 0) {
  const shown = opacity > 0.01
  node.classList.toggle('is-visible', shown)
  node.style.opacity = shown ? opacity.toFixed(3) : '0'
  if (node.classList.contains('beat-finale')) {
    node.style.transform = isMobile
      ? `translate3d(0, ${dy.toFixed(1)}px, 0)`
      : `translate3d(-50%, ${dy.toFixed(1)}px, 0)`
  } else {
    node.style.transform = `translate3d(0, ${dy.toFixed(1)}px, 0)`
  }
}

function beatWindow(p, fadeIn0, fadeIn1, fadeOut0, fadeOut1) {
  if (p <= fadeIn0 || p >= fadeOut1) return 0
  if (p < fadeIn1) return smoothstep(invLerp(fadeIn0, fadeIn1, p))
  if (p > fadeOut0) return 1 - smoothstep(invLerp(fadeOut0, fadeOut1, p))
  return 1
}

function drawRelight(key, tLocal, px, py) {
  const surf = stageRelight[key]
  if (!surf || !surf.isReady()) return
  const lx = clamp(0.5 + px * 0.42 + (tLocal - 0.5) * 0.2, 0.06, 0.94)
  const ly = clamp(0.42 + py * 0.36 - (tLocal - 0.5) * 0.1, 0.08, 0.92)
  surf.draw({ px, py, lx, ly, parallax: 0.012, relight: 0.85 })
}

let activeChapter = 0
function syncChapterRail(p) {
  const idx = p < 0.125 ? 0 : p < 0.375 ? 1 : p < 0.625 ? 2 : p < 0.855 ? 3 : 4
  if (idx === activeChapter) return
  activeChapter = idx
  railDots.forEach((dot, i) => {
    if (i === idx) dot.setAttribute('aria-current', 'step')
    else dot.removeAttribute('aria-current')
  })
}

let headerShown = false
function render(p, mx, my) {
  const reduced = isReduced()
  const px = reduced ? 0 : mx
  const py = reduced ? 0 : my

  syncChapterRail(p)

  const showHeader = p > 0.03
  if (showHeader !== headerShown) {
    headerShown = showHeader
    nodes.header.classList.toggle('is-shown', showHeader)
    nodes.header.inert = !showHeader
  }

  const u12 = p >= T12[0] && p <= T12[1] ? invLerp(T12[0], T12[1], p) : p > T12[1] ? 1 : 0
  const u23 = p >= T23[0] && p <= T23[1] ? invLerp(T23[0], T23[1], p) : p > T23[1] ? 1 : 0
  const u34 = p >= T34[0] && p <= T34[1] ? invLerp(T34[0], T34[1], p) : p > T34[1] ? 1 : 0
  const u45 = p >= T45[0] && p <= T45[1] ? invLerp(T45[0], T45[1], p) : p > T45[1] ? 1 : 0

  let seam12 = 105
  let txVert = 70
  let vertActive = false
  if (!reduced && p >= T12[0] && p <= T12[1]) {
    txVert = lerp(64, -68, easeInOutCubic(u12))
    seam12 = VERT_CENTER + txVert
    vertActive = true
  } else if (p > T12[1]) {
    seam12 = -10
  }

  let seam23 = 105
  if (!reduced && p >= T23[0] && p <= T23[1]) {
    txVert = lerp(64, -68, easeInOutCubic(u23))
    seam23 = VERT_CENTER + txVert
    vertActive = true
  } else if (p > T23[1]) {
    seam23 = -10
  }

  let seam34 = 105
  let tyHoriz = 70
  let horizActive = false
  if (!reduced && p >= T34[0] && p <= T34[1]) {
    tyHoriz = lerp(66, -66, easeInOutCubic(u34))
    seam34 = HORIZ_CENTER + tyHoriz
    horizActive = true
  } else if (p > T34[1]) {
    seam34 = -10
  }

  let doorsActive = false
  let doorOffset = 104
  const swapped45 = reduced ? p >= 0.855 : u45 >= 0.5
  if (!reduced && p >= T45[0] && p <= T45[1]) {
    doorsActive = true
    if (u45 < 0.47) {
      doorOffset = lerp(104, 0, easeInOutCubic(invLerp(0, 0.47, u45)))
    } else if (u45 <= 0.53) {
      doorOffset = 0
    } else {
      doorOffset = lerp(0, 104, easeInOutCubic(invLerp(0.53, 1, u45)))
    }
  }

  const s1On = reduced ? p < 0.125 : seam12 > 0
  const s2On = reduced ? p >= 0.125 && p < 0.375 : seam12 < 100 && seam23 > 0
  const s3On = reduced ? p >= 0.375 && p < 0.625 : seam23 < 100 && seam34 > 0
  const s4On = reduced ? p >= 0.625 && p < 0.855 : seam34 < 100 && !swapped45
  const s5On = reduced ? p >= 0.855 : swapped45

  // Scene 1: Cover
  setActive(nodes.s1, s1On)
  if (s1On) {
    const t1 = reduced ? 0 : invLerp(0, T12[1], p)
    setTransform(nodes.s1Scene, px * -0.45, py * -0.35, lerp(1.01, 1.07, t1))

    const titleFade = reduced ? (p < 0.08 ? 1 : 0) : 1 - smoothstep(invLerp(0.015, 0.075, p))
    nodes.s1Title.style.opacity = titleFade.toFixed(3)
    nodes.s1Title.style.visibility = titleFade > 0.01 ? 'visible' : 'hidden'
    setTransform(nodes.s1Title, px * -0.8, lerp(0, -7, invLerp(0, 0.09, p)) + py * -0.5, 1)

    const midY = lerp(10, 21, smoothstep(t1)) + clamp(py * 1.0, 0, 2)
    setTransform(nodes.s1Mid, px * 1.1, midY, lerp(1.0, 1.11, smoothstep(t1)))

    const flankOut = lerp(0, 18, smoothstep(t1))
    setTransform(nodes.s1NearL, -flankOut - Math.max(0, -px * 1.5), py * 0.7, 1.02)
    setTransform(nodes.s1NearR, flankOut + Math.max(0, px * 1.5), py * 0.7, 1.02)
  }

  // Scene 2: Whole-Semester Course Track
  setActive(nodes.s2, s2On)
  if (s2On) {
    nodes.s2.style.clipPath =
      !reduced && seam12 > 0 && seam12 < 100 ? `inset(0 0 0 ${seam12.toFixed(2)}%)` : ''
    const t2 = reduced ? 0.5 : invLerp(T12[0], T23[1], p)
    setTransform(
      nodes.s2Plane,
      lerp(1.3, -1.6, t2) + px * -0.55,
      lerp(0.45, -0.7, t2) + py * -0.35,
      1.06,
    )
    drawRelight('s2', t2, px, py)
    setTransform(
      nodes.s2Mid,
      lerp(7.0, 14.5, t2) + Math.max(0, px * 1.2),
      lerp(6.5, 12.0, t2) + Math.max(0, py * 0.9),
      1.0,
    )
    setTransform(
      nodes.s2Near,
      lerp(-0.5, -11.5, t2) - Math.max(0, -px * 2.0),
      lerp(1.0, 8.5, t2) + Math.max(0, py * 1.4),
      1.0,
    )
  }

  // Scene 3: Past Exams & Concept Rings
  setActive(nodes.s3, s3On)
  if (s3On) {
    nodes.s3.style.clipPath =
      !reduced && seam23 > 0 && seam23 < 100 ? `inset(0 0 0 ${seam23.toFixed(2)}%)` : ''
    const t3 = reduced ? 0.5 : invLerp(T23[0], T34[1], p)
    setTransform(
      nodes.s3Plane,
      lerp(-1.3, 1.5, t3) + px * -0.55,
      lerp(0.5, -0.7, t3) + py * -0.35,
      lerp(1.05, 1.085, t3),
    )
    drawRelight('s3', t3, px, py)
    setTransform(
      nodes.s3Mid,
      lerp(-0.5, -8.5, t3) - Math.max(0, -px * 1.3),
      lerp(0.8, 7.5, t3) + Math.max(0, py * 1.0),
      1.0,
    )
    setTransform(
      nodes.s3Near,
      lerp(1.0, 12.0, t3) + Math.max(0, px * 2.0),
      lerp(2.0, 9.5, t3) + Math.max(0, py * 1.5),
      1.0,
    )
  }

  // Scene 4: Cards & Slide Provenance
  setActive(nodes.s4, s4On)
  if (s4On) {
    nodes.s4.style.clipPath =
      !reduced && seam34 > 0 && seam34 < 100 ? `inset(${seam34.toFixed(2)}% 0 0 0)` : ''
    const t4 = reduced ? 0.5 : invLerp(T34[0], T45[1], p)
    setTransform(
      nodes.s4Plane,
      lerp(1.1, -1.3, t4) + px * -0.55,
      lerp(1.3, -1.1, t4) + py * -0.35,
      lerp(1.05, 1.085, t4),
    )
    drawRelight('s4', t4, px, py)
    setTransform(
      nodes.s4Mid,
      lerp(1.5, 9.5, t4) + Math.max(0, px * 1.3),
      lerp(2.0, 9.0, t4) + Math.max(0, py * 1.0),
      1.0,
    )
    setTransform(
      nodes.s4Near,
      lerp(-0.5, -11.5, t4) - Math.max(0, -px * 2.0),
      lerp(1.0, 8.5, t4) + Math.max(0, py * 1.4),
      1.0,
    )
  }

  // Scene 5: Closing Desk & Laptop
  setActive(nodes.s5, s5On)
  if (s5On) {
    const t5 = reduced ? 1 : invLerp(T45[0] + 0.035, 1, p)
    setTransform(
      nodes.s5Plane,
      px * -0.45,
      lerp(1.3, 0, smoothstep(t5)) + py * -0.3,
      lerp(1.065, 1.02, smoothstep(t5)),
    )
    if (nodes.laptopGlare && !reduced) {
      const angle = 118 + px * 16
      nodes.laptopGlare.style.background = `linear-gradient(${angle.toFixed(1)}deg, rgba(247, 248, 250, 0.24) 0%, rgba(247, 248, 250, 0.04) 38%, transparent 58%)`
    }
    setTransform(nodes.s5Mid, px * 0.85, lerp(7.0, 1.0, smoothstep(t5)) + Math.max(0, py * 0.85), 1.0)
    const frameOut = lerp(0, 7, smoothstep(t5))
    setTransform(nodes.s5NearL, -frameOut - Math.max(0, -px * 1.4), py * 0.55, 1.02)
    setTransform(nodes.s5NearR, frameOut + Math.max(0, px * 1.4), py * 0.55, 1.02)
  }

  // Physical Wipes
  setActive(nodes.wipeVert, vertActive)
  if (vertActive) setTransform(nodes.wipeVert, txVert, 0, 1.02)

  setActive(nodes.wipeHoriz, horizActive)
  if (horizActive) setTransform(nodes.wipeHoriz, 0, tyHoriz, 1.02)

  setActive(nodes.doorL, doorsActive)
  setActive(nodes.doorR, doorsActive)
  if (doorsActive) {
    setTransform(nodes.doorL, -doorOffset, 0, 1)
    setTransform(nodes.doorR, doorOffset, 0, 1)
  }

  // Story Beats (wider, smoother opacity and glide ramps)
  if (reduced) {
    setBeat(nodes.b2, p >= 0.125 && p < 0.375 ? 1 : 0, 0)
    setBeat(nodes.b3, p >= 0.375 && p < 0.625 ? 1 : 0, 0)
    setBeat(nodes.b4, p >= 0.625 && p < 0.855 ? 1 : 0, 0)
    setBeat(nodes.b5, p >= 0.855 ? 1 : 0, 0)
  } else {
    const op2 = beatWindow(p, 0.162, 0.205, 0.298, 0.336)
    const op3 = beatWindow(p, 0.412, 0.455, 0.548, 0.586)
    const op4 = beatWindow(p, 0.662, 0.702, 0.782, 0.816)
    const op5 = p >= 0.892 ? smoothstep(invLerp(0.892, 0.935, p)) : 0

    setBeat(nodes.b2, op2, lerp(8, 0, op2))
    setBeat(nodes.b3, op3, lerp(8, 0, op3))
    setBeat(nodes.b4, op4, lerp(8, 0, op4))
    setBeat(nodes.b5, op5, lerp(8, 0, op5))
  }
}

// Framerate-independent Scroll, Chapter Glide & Pointer Loop
let targetP = forcedP ?? 0
let currentP = targetP
let targetMx = 0
let targetMy = 0
let currentMx = 0
let currentMy = 0
let rafId = 0
let lastFrameTime = 0
let jumpAnim = null

function readScrollP() {
  if (forcedP !== null) return forcedP
  return clamp(window.scrollY / maxScroll, 0, 1)
}

function jumpToChapter(index) {
  const clamped = clamp(index, 0, CHAPTER_STOPS.length - 1)
  const destP = CHAPTER_STOPS[clamped]
  if (isReduced()) {
    jumpAnim = null
    window.scrollTo(0, Math.round(destP * maxScroll))
    targetP = destP
    currentP = destP
    render(currentP, 0, 0)
    return
  }
  const dist = Math.abs(destP - currentP)
  jumpAnim = {
    startP: currentP,
    destP,
    startTime: performance.now(),
    duration: clamp(320 + dist * 480, 380, 760),
  }
  schedule()
}

railDots.forEach((dot) => {
  dot.addEventListener('click', () => jumpToChapter(Number(dot.dataset.chapter) || 0))
})

window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === 'ArrowDown' || e.key === 'PageDown') {
    e.preventDefault()
    jumpToChapter(activeChapter + 1)
  } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
    e.preventDefault()
    jumpToChapter(activeChapter - 1)
  }
})

// Cancel programmatic chapter glide immediately if user scrolls manually
window.addEventListener(
  'wheel',
  () => {
    jumpAnim = null
  },
  { passive: true },
)
window.addEventListener(
  'touchstart',
  () => {
    jumpAnim = null
  },
  { passive: true },
)

function tick(now) {
  rafId = 0
  if (isScreenshot || isReduced()) {
    currentP = targetP
    currentMx = 0
    currentMy = 0
    render(currentP, 0, 0)
    return
  }

  const dt = lastFrameTime ? Math.min((now - lastFrameTime) / 1000, 0.05) : 1 / 60
  lastFrameTime = now

  if (jumpAnim) {
    const t = clamp((now - jumpAnim.startTime) / jumpAnim.duration, 0, 1)
    const eased = easeInOutCubic(t)
    const nextP = lerp(jumpAnim.startP, jumpAnim.destP, eased)
    currentP = nextP
    targetP = nextP
    window.scrollTo(0, Math.round(nextP * maxScroll))
    if (t >= 1) jumpAnim = null
  } else {
    const alphaP = 1 - Math.exp(-26 * dt)
    const dp = targetP - currentP
    currentP = Math.abs(dp) < 0.00012 ? targetP : currentP + dp * alphaP
  }

  const alphaM = 1 - Math.exp(-10 * dt)
  const dmx = targetMx - currentMx
  const dmy = targetMy - currentMy
  currentMx = Math.abs(dmx) < 0.0008 ? targetMx : currentMx + dmx * alphaM
  currentMy = Math.abs(dmy) < 0.0008 ? targetMy : currentMy + dmy * alphaM

  render(currentP, currentMx, currentMy)

  if (jumpAnim || currentP !== targetP || currentMx !== targetMx || currentMy !== targetMy) {
    rafId = window.requestAnimationFrame(tick)
  } else {
    lastFrameTime = 0
  }
}

function schedule() {
  if (!rafId) rafId = window.requestAnimationFrame(tick)
}

window.addEventListener(
  'scroll',
  () => {
    if (forcedP !== null || jumpAnim) return
    targetP = readScrollP()
    schedule()
  },
  { passive: true },
)

window.addEventListener('resize', () => {
  updateLayoutMetrics()
  targetP = readScrollP()
  render(currentP, currentMx, currentMy)
})

if (mqFine.matches && !isScreenshot) {
  window.addEventListener(
    'pointermove',
    (e) => {
      if (isReduced()) return
      targetMx = (e.clientX / window.innerWidth - 0.5) * 2
      targetMy = (e.clientY / window.innerHeight - 0.5) * 2
      schedule()
    },
    { passive: true },
  )

  document.querySelectorAll('[data-tilt-card]').forEach((card) => {
    card.addEventListener('pointerenter', () => {
      card.classList.add('is-tilting')
    })
    card.addEventListener('pointermove', (e) => {
      if (isReduced()) return
      const r = card.getBoundingClientRect()
      const nx = (e.clientX - r.left) / r.width
      const ny = (e.clientY - r.top) / r.height
      const rx = (0.5 - ny) * 5.5
      const ry = (nx - 0.5) * 7.5
      card.style.transform = `perspective(1000px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-2px)`
      card.style.setProperty('--sx', `${(nx * 100).toFixed(1)}%`)
      card.style.setProperty('--sy', `${(ny * 100).toFixed(1)}%`)
    })
    card.addEventListener('pointerleave', () => {
      card.classList.remove('is-tilting')
      card.style.transform = ''
    })
  })
}

nodes.brandTop.addEventListener('click', (e) => {
  e.preventDefault()
  jumpToChapter(0)
})

// Preview Dialog: Real v3 App Screens
const TOUR_SHOTS = {
  courses: {
    base: '02-courses-lengths-1100x720',
    alt: 'Lectern Courses screen showing winding coloured lecture tracks for multiple courses',
    caption: 'Each course is one Anki deck laid out as a track that grows over the semester.',
  },
  setup: {
    base: '04-files-and-goal',
    alt: 'Lectern course setup panel with past exams upload and grade goal selector',
    caption:
      'Drop in lectures and past exams, pick how deep you want to study, and see the estimated price before starting.',
  },
  run: {
    base: '05-run-midway',
    alt: 'Lectern live build run showing phases checklist on the right side panel',
    caption:
      'Lectern reads every slide, maps the concepts, drafts atomic cards, and checks each card against its source.',
  },
  rings: {
    base: '09-formula-card',
    alt: 'Lectern lecture concept map alongside cards with highlighted terms and formulas',
    caption:
      'Open any lecture to explore its concept map, edit cards or formulas, and send them straight to Anki.',
  },
}

let activeTourShot = 'courses'
let activeTourTheme = 'light'

function renderAppTour() {
  const shot = TOUR_SHOTS[activeTourShot]
  const img = el('tour-img')
  const cap = el('tour-caption')
  if (!shot || !img || !cap) return
  img.src = `assets/shots/${shot.base}-${activeTourTheme}.png`
  img.alt = shot.alt
  cap.textContent = shot.caption
  document.querySelectorAll('[data-tour-shot]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.tourShot === activeTourShot))
  })
  document.querySelectorAll('[data-tour-theme]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.tourTheme === activeTourTheme))
  })
}

document.querySelectorAll('[data-tour-shot]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeTourShot = btn.dataset.tourShot
    renderAppTour()
  })
})

document.querySelectorAll('[data-tour-theme]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeTourTheme = btn.dataset.tourTheme
    renderAppTour()
  })
})

renderAppTour()

// Preview Dialog: Sample Native Anki Cards
const SAMPLES = {
  contrast: {
    lec: '02',
    topic: 'Effectuation',
    weight: 'Asked 5× in past exams',
    cue: 'One for each side',
    q: 'Causation versus effectuation: how does each handle risk?',
    frontRows: [
      { label: 'Causation', value: '' },
      { label: 'Effectuation', value: '' },
    ],
    backRows: [
      { label: 'Causation', value: '<mark>Expected return</mark>' },
      { label: 'Effectuation', value: '<mark>Affordable loss</mark>' },
    ],
    extra:
      'Causation picks the option with the best expected outcome. Effectuation fixes in advance what it can afford to lose.',
    source: 'Lecture 2, slide 25',
    excerpt:
      'Causation: maximise expected return. Effectuation: limit downside to what you can afford to lose.',
    slide: 'assets/l02-s25.svg',
  },
  formula: {
    lec: '03',
    topic: 'Inner product spaces',
    weight: 'Asked 4× in past exams',
    cue: 'The statement and its condition',
    q: 'State the Cauchy-Schwarz inequality for u, v in an inner product space.',
    frontRows: [{ label: '', value: '' }],
    backHtml:
      '<div class="lc-math">|⟨u, v⟩| ≤ ‖u‖ ‖v‖</div><div>Equality holds exactly when u and v are <mark>linearly dependent</mark>.</div>',
    extra: '',
    source: 'Lecture 3, slide 12',
    excerpt: 'Theorem 3.4 (Cauchy-Schwarz). For all u, v in V: |⟨u, v⟩| ≤ ‖u‖ ‖v‖.',
    slide: 'assets/l03-s12.svg',
  },
  cloze: {
    lec: '02',
    topic: 'Effectuation',
    weight: 'Asked 6× in past exams',
    cue: 'Complete the list',
    q: "Sarasvathy's effectual principles",
    cloze: true,
    items: ['bird in hand', 'affordable loss', 'crazy quilt', 'lemonade', 'pilot in the plane'],
    gapIndex: 1,
    extra:
      'Invest only what you can bear to lose, instead of chasing the largest expected return.',
    source: 'Lecture 2, slide 20',
    excerpt: 'The five principles of effectuation (Sarasvathy, 2001).',
    slide: 'assets/l02-s20.svg',
  },
}

let activeSample = 'contrast'
let activeSide = 'back'
let activeCardTheme = 'light'

function renderCardSample() {
  const host = el('anki-preview')
  if (!host) return
  host.setAttribute('data-card-theme', activeCardTheme)
  const s = SAMPLES[activeSample]
  const isBack = activeSide === 'back'

  let bodyHtml = ''
  if (s.cloze) {
    const rows = s.items
      .map((item, idx) => {
        if (idx !== s.gapIndex) return `<div class="lc-slot-row">${item}</div>`
        return isBack
          ? `<div class="lc-slot-row"><span class="lc-cloze-revealed">${item}</span></div>`
          : `<div class="lc-slot-row"><span class="lc-cloze-blank" aria-label="Hidden answer"></span></div>`
      })
      .join('')
    bodyHtml = `<div class="lc-box">${rows}</div>`
  } else if (isBack && s.backHtml) {
    bodyHtml = `<div class="lc-box"><div class="lc-slot-row">${s.backHtml}</div></div>`
  } else {
    const rows = (isBack ? s.backRows : s.frontRows)
      .map((r) => {
        const lbl = r.label ? `<span class="lc-slot-label">${r.label}</span>` : ''
        const val = r.value
          ? `<span>${r.value}</span>`
          : `<span class="lc-slot-placeholder">${isBack ? '' : 'Your recall'}</span>`
        return `<div class="lc-slot-row">${lbl}${val}</div>`
      })
      .join('')
    bodyHtml = `<div class="lc-box">${rows}</div>`
  }

  const extraHtml = isBack && s.extra ? `<p class="lc-extra">${s.extra}</p>` : ''
  const plateHtml = isBack
    ? `<details class="lc-plate">
        <summary>
          <img class="lc-plate-thumb" src="${s.slide}" alt="${s.source}" width="72" height="41" />
          <span>
            <span class="lc-plate-src">${s.source}</span>
            <span class="lc-plate-excerpt">${s.excerpt}</span>
          </span>
        </summary>
        <div class="lc-plate-slide">
          <img src="${s.slide}" alt="${s.source}" width="1600" height="900" />
        </div>
      </details>`
    : ''

  host.innerHTML = `
    <div class="lc-head">
      <span class="lc-lec">${s.lec}</span>
      <div>
        <div class="lc-topic">${s.topic}</div>
        <div class="lc-weight">${s.weight}</div>
      </div>
    </div>
    <div class="lc-q ${isBack ? 'is-back' : ''}">${s.q}</div>
    <div class="lc-cue">${s.cue}</div>
    ${bodyHtml}
    ${extraHtml}
    ${plateHtml}
  `
}

function selectSheetTab(tabName) {
  document.querySelectorAll('[data-sheet-tab]').forEach((btn) => {
    btn.setAttribute('aria-selected', String(btn.dataset.sheetTab === tabName))
  })
  document.querySelectorAll('[data-pane]').forEach((pane) => {
    pane.hidden = pane.dataset.pane !== tabName
  })
}

document.querySelectorAll('[data-open-dialog]').forEach((trigger) => {
  trigger.addEventListener('click', () => {
    const dialog = el(trigger.dataset.openDialog)
    if (!dialog) return
    if (trigger.dataset.shot && TOUR_SHOTS[trigger.dataset.shot]) {
      activeTourShot = trigger.dataset.shot
      renderAppTour()
    }
    if (trigger.dataset.tab) selectSheetTab(trigger.dataset.tab)
    dialog.showModal()
  })
})

document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
  btn.addEventListener('click', () => btn.closest('dialog')?.close())
})

document.querySelectorAll('[data-sheet-tab]').forEach((btn) => {
  btn.addEventListener('click', () => selectSheetTab(btn.dataset.sheetTab))
})

document.querySelectorAll('[data-sample]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeSample = btn.dataset.sample
    document.querySelectorAll('[data-sample]').forEach((b) => {
      b.setAttribute('aria-selected', String(b === btn))
    })
    renderCardSample()
  })
})

document.querySelectorAll('[data-side]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeSide = btn.dataset.side
    document.querySelectorAll('[data-side]').forEach((b) => {
      b.setAttribute('aria-selected', String(b === btn))
    })
    renderCardSample()
  })
})

document.querySelectorAll('[data-card-theme]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeCardTheme = btn.dataset.cardTheme
    document.querySelectorAll('[data-card-theme]').forEach((b) => {
      b.setAttribute('aria-selected', String(b === btn))
    })
    renderCardSample()
  })
})

renderCardSample()

// OS-aware primary download button + GitHub v3 release resolution
function detectOs() {
  const ua = navigator.userAgent || ''
  if (/Mac/i.test(ua)) return 'mac'
  if (/Win/i.test(ua)) return 'win'
  if (/Linux/i.test(ua) && !/Android/i.test(ua)) return 'linux'
  return 'other'
}

const os = detectOs()
const OS_LABELS = {
  mac: 'Download for macOS',
  win: 'Download for Windows',
  linux: 'Download for Linux',
  other: 'Download Lectern',
}

document.querySelectorAll('[data-download-primary]').forEach((a) => {
  a.textContent = OS_LABELS[os]
})
document.querySelectorAll('[data-os-link]').forEach((a) => {
  a.classList.toggle('is-primary', a.dataset.osLink === os)
})

if (!isScreenshot) {
  fetch('https://api.github.com/repos/stegra05/Lectern/releases?per_page=8')
    .then((r) => (r.ok ? r.json() : []))
    .then((releases) => {
      const v3 = releases.find((r) => typeof r.tag_name === 'string' && r.tag_name.startsWith('v3.'))
      const rel = v3 || releases[0]
      if (!rel || !Array.isArray(rel.assets)) return
      const findAsset = (ext) => rel.assets.find((a) => a.name.toLowerCase().endsWith(ext))
      const urls = {
        mac: findAsset('.dmg')?.browser_download_url || rel.html_url,
        win: findAsset('.exe')?.browser_download_url || rel.html_url,
        linux: findAsset('.appimage')?.browser_download_url || rel.html_url,
      }
      document.querySelectorAll('[data-os-link]').forEach((a) => {
        const u = urls[a.dataset.osLink]
        if (u) a.href = u
      })
      if (urls[os]) {
        document.querySelectorAll('[data-download-primary]').forEach((a) => {
          a.href = urls[os]
        })
      }
    })
    .catch(() => {})
}

// Boot gate: wait for currently visible images, then warm-decode offscreen layers & init WebGL.
function waitVisibleImages() {
  const imgs = Array.from(
    document.querySelectorAll(
      '.scene.is-active img, .beat.is-visible img, .z-wipe.is-active, .door-leaf.is-active img',
    ),
  )
  const pending = imgs.map((img) => {
    if (img.complete && img.naturalWidth > 0) return Promise.resolve()
    return new Promise((resolve) => {
      const done = () => resolve()
      img.addEventListener('load', done, { once: true })
      img.addEventListener('error', done, { once: true })
      window.setTimeout(done, 8000)
    })
  })
  return Promise.all(pending)
}

async function warmDecodeOffscreen() {
  if (isScreenshot) return
  const all = Array.from(document.querySelectorAll('.stage-frame img, .beat img'))
  for (let i = 0; i < all.length; i += 4) {
    await Promise.all(
      all.slice(i, i + 4).map((img) => (typeof img.decode === 'function' ? img.decode().catch(() => {}) : null)),
    )
  }
  initRelightSurfaces()
}

async function boot() {
  updateLayoutMetrics()
  if (forcedP !== null) {
    window.scrollTo(0, Math.round(forcedP * maxScroll))
    targetP = forcedP
    currentP = forcedP
  } else {
    targetP = readScrollP()
    currentP = targetP
  }

  render(currentP, 0, 0)
  await Promise.all([waitVisibleImages(), document.fonts ? document.fonts.ready : Promise.resolve()])

  nodes.loader.classList.add('is-done')

  if (isScreenshot) {
    render(currentP, 0, 0)
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)))
    document.body.id = 'screenshot-ready'
  } else {
    window.setTimeout(() => void warmDecodeOffscreen(), 120)
  }
}

void boot()
