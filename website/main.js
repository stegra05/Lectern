(() => {
  const RELEASE_FALLBACK = {
    version: '3.0.0',
    mac: 'https://github.com/stegra05/Lectern/releases/latest/download/Lectern-macOS.dmg',
    win: 'https://github.com/stegra05/Lectern/releases/download/v3.0.0/Lectern-3.0.0-win-x64.exe',
    linux: 'https://github.com/stegra05/Lectern/releases/download/v3.0.0/Lectern-3.0.0-linux-x86_64.AppImage',
    tagUrl: 'https://github.com/stegra05/Lectern/releases/latest',
  }

  const state = {
    heroTheme: 'light',
    walkTheme: 'light',
    walkStep: 'setup',
    cardRole: 'contrast',
    cardBack: false,
    cardNight: false,
  }

  const SHOTS = {
    hero: {
      light: './assets/shots/09-formula-card-light.webp',
      dark: './assets/shots/09-formula-card-dark.webp',
    },
    setup: {
      label: 'Course setup and goal picker',
      light: './assets/shots/04-files-and-goal-light.webp',
      dark: './assets/shots/04-files-and-goal-dark.webp',
      alt: 'Lectern sorting lecture PDFs and past exams beside the goal picker.',
    },
    run: {
      label: 'Live 4-phase card generation',
      light: './assets/shots/05-run-midway-light.webp',
      dark: './assets/shots/05-run-midway-dark.webp',
      alt: 'Lectern showing live Read, Map, Write, and Check progress.',
    },
    courses: {
      label: 'Course overview with winding lecture tracks',
      light: './assets/shots/02-courses-lengths-1100x720-light.webp',
      dark: './assets/shots/02-courses-lengths-1100x720-dark.webp',
      alt: 'Lectern Courses screen with winding lecture tracks from 1 to 58 lectures.',
    },
    review: {
      label: 'Topic rings and slide-cited card editor',
      light: './assets/shots/09-formula-card-light.webp',
      dark: './assets/shots/09-formula-card-dark.webp',
      alt: 'Lectern ring mind map and formula card list ready to send to Anki.',
    },
  }

  const CARDS = {
    contrast: {
      lec: '02',
      topic: 'Effectuation',
      pill: 'Asked 5x, essay',
      cue: 'One for each side',
      q: 'Causation versus effectuation: how does each handle risk?',
      rowsFront: [
        { label: 'Causation', placeholder: true },
        { label: 'Effectuation', placeholder: true },
      ],
      rowsBack: [
        { label: 'Causation', mark: 'Expected return' },
        { label: 'Effectuation', mark: 'Affordable loss' },
      ],
      extra: 'Causation picks the option with the best expected outcome. Effectuation fixes in advance what it can afford to lose.',
      srcTitle: 'Lecture 2, slide 25',
      srcExcerpt: 'Causation: maximise expected return. Effectuation: limit downside to what you can afford to lose.',
      slide: './assets/l02-s25.svg',
      slideAlt: 'Entrepreneurship lecture 2 slide 25: Causation versus effectuation.',
    },
    formula: {
      lec: '03',
      topic: 'Inner product spaces',
      pill: 'Asked 4x, proof question',
      cue: 'The statement and its condition',
      q: 'State the Cauchy-Schwarz inequality for u, v in an inner product space.',
      rowsFront: [{ label: '', placeholder: true }],
      rowsBack: [
        {
          label: 'Inequality and condition',
          text: '|⟨u, v⟩| ≤ ||u|| ||v||. Equality holds when u and v are ',
          mark: 'linearly dependent',
        },
      ],
      extra: 'Every card stays grounded in the theorem statement from your lecture deck.',
      srcTitle: 'Lecture 3, slide 12',
      srcExcerpt: 'Theorem 3.4 (Cauchy-Schwarz). For all u, v in V: |⟨u, v⟩| ≤ ||u|| ||v||.',
      slide: './assets/l03-s12.svg',
      slideAlt: 'Analysis 2 lecture 3 slide 12: Theorem 3.4 (Cauchy-Schwarz).',
    },
    cloze: {
      lec: '02',
      topic: 'Effectuation',
      pill: 'Asked 6x, multiple choice',
      cue: 'Complete the list',
      q: "Sarasvathy's five effectual principles",
      rowsFront: [
        { text: '1. Bird in hand' },
        { label: 'Hidden item 2', placeholder: true },
        { text: '3. Crazy quilt' },
        { text: '4. Lemonade' },
        { text: '5. Pilot in the plane' },
      ],
      rowsBack: [
        { text: '1. Bird in hand' },
        { clozeHit: '2. Affordable loss' },
        { text: '3. Crazy quilt' },
        { text: '4. Lemonade' },
        { text: '5. Pilot in the plane' },
      ],
      extra: 'Invest only what you can bear to lose, instead of chasing the largest expected return.',
      srcTitle: 'Lecture 2, slide 20',
      srcExcerpt: 'The five principles of effectuation (Sarasvathy, 2001).',
      slide: './assets/l02-s20.svg',
      slideAlt: 'Entrepreneurship lecture 2 slide 20: Five principles of effectuation.',
    },
  }

  function detectOS() {
    const ua = navigator.userAgent || ''
    if (/Windows/i.test(ua)) return 'win'
    if (/Linux|X11/i.test(ua) && !/Android/i.test(ua)) return 'linux'
    return 'mac'
  }

  function applyDownloadUrls(urls) {
    const heroBtn = document.getElementById('hero-download')
    const os = detectOS()
    const labels = {
      mac: 'Download for macOS',
      win: 'Download for Windows',
      linux: 'Download for Linux',
    }
    if (heroBtn) {
      heroBtn.textContent = labels[os]
      heroBtn.href = urls[os]
    }
    const macEl = document.getElementById('dl-mac')
    const winEl = document.getElementById('dl-win')
    const linEl = document.getElementById('dl-linux')
    const verEl = document.getElementById('release-version')
    if (macEl) macEl.href = urls.mac
    if (winEl) winEl.href = urls.win
    if (linEl) linEl.href = urls.linux
    if (verEl) verEl.textContent = `Latest stable: v${urls.version}`
  }

  async function hydrateLatestRelease() {
    applyDownloadUrls(RELEASE_FALLBACK)
    try {
      const res = await fetch('https://api.github.com/repos/stegra05/Lectern/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' },
      })
      if (!res.ok) return
      const rel = await res.json()
      const version = String(rel.tag_name || '').replace(/^v/, '')
      if (!version || !version.startsWith('3.')) return
      const assets = Array.isArray(rel.assets) ? rel.assets : []
      const pick = (re, fallback) => assets.find((a) => re.test(a.name))?.browser_download_url || fallback
      applyDownloadUrls({
        version,
        mac: pick(/Lectern-macOS\.dmg$/i, RELEASE_FALLBACK.mac),
        win: pick(/\.exe$/i, RELEASE_FALLBACK.win),
        linux: pick(/\.AppImage$/i, RELEASE_FALLBACK.linux),
      })
    } catch {
      // Network offline or rate-limited; direct release URLs remain active.
    }
  }

  function setPressed(selector, attr, activeValue) {
    document.querySelectorAll(selector).forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.getAttribute(attr) === activeValue))
    })
  }

  function renderHeroShot() {
    const img = document.getElementById('hero-shot')
    if (!img) return
    img.src = SHOTS.hero[state.heroTheme]
    setPressed('[data-hero-theme]', 'data-hero-theme', state.heroTheme)
  }

  function renderWalkthrough() {
    const step = SHOTS[state.walkStep]
    const img = document.getElementById('walk-shot')
    const label = document.getElementById('walk-label')
    if (img && step) {
      img.src = step[state.walkTheme]
      img.alt = step.alt
    }
    if (label && step) label.textContent = step.label
    setPressed('[data-walk-step]', 'data-walk-step', state.walkStep)
    setPressed('[data-walk-theme]', 'data-walk-theme', state.walkTheme)
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function renderCard() {
    const card = CARDS[state.cardRole]
    const stage = document.getElementById('anki-stage')
    if (!stage || !card) return

    stage.classList.toggle('is-night', state.cardNight)
    stage.classList.toggle('is-back', state.cardBack)

    document.getElementById('card-lec').textContent = card.lec
    document.getElementById('card-topic').textContent = card.topic
    document.getElementById('card-pill').textContent = card.pill
    document.getElementById('card-q').textContent = card.q
    document.getElementById('card-cue').textContent = card.cue

    const slotsEl = document.getElementById('card-slots')
    clearNode(slotsEl)
    const rows = state.cardBack ? card.rowsBack : card.rowsFront
    for (const row of rows) {
      const wrap = document.createElement('div')
      wrap.className = 'anki-slot-row'
      if (row.label) {
        const lbl = document.createElement('span')
        lbl.className = 'anki-slot-label'
        lbl.textContent = row.label
        wrap.appendChild(lbl)
      }
      if (row.placeholder) {
        const ph = document.createElement('span')
        ph.className = 'anki-placeholder'
        wrap.appendChild(ph)
      } else if (row.mark || row.text || row.clozeHit) {
        const ans = document.createElement('div')
        ans.className = 'anki-answer'
        if (row.clozeHit) {
          const hit = document.createElement('span')
          hit.className = 'anki-cloze-hit'
          hit.textContent = row.clozeHit
          ans.appendChild(hit)
        } else {
          if (row.text) ans.appendChild(document.createTextNode(row.text))
          if (row.mark) {
            const mk = document.createElement('span')
            mk.className = 'anki-mark'
            mk.textContent = row.mark
            ans.appendChild(mk)
          }
        }
        wrap.appendChild(ans)
      }
      slotsEl.appendChild(wrap)
    }

    const extraEl = document.getElementById('card-extra')
    const plateEl = document.getElementById('card-plate')
    extraEl.hidden = !state.cardBack
    plateEl.hidden = !state.cardBack
    extraEl.textContent = card.extra

    document.getElementById('card-src-title').textContent = card.srcTitle
    document.getElementById('card-src-excerpt').textContent = card.srcExcerpt
    const thumb = document.getElementById('card-thumb')
    const full = document.getElementById('card-slide-full')
    thumb.src = card.slide
    thumb.alt = card.slideAlt
    full.src = card.slide
    full.alt = card.slideAlt

    const flipBtn = document.getElementById('card-flip')
    flipBtn.textContent = state.cardBack ? 'Show front' : 'Show answer'
    setPressed('[data-card-role]', 'data-card-role', state.cardRole)
    setPressed('[data-card-theme]', 'data-card-theme', state.cardNight ? 'night' : 'light')
  }

  document.addEventListener('click', (e) => {
    const target = e.target.closest('button')
    if (!target) return

    if (target.dataset.heroTheme) {
      state.heroTheme = target.dataset.heroTheme
      renderHeroShot()
    } else if (target.dataset.walkStep) {
      state.walkStep = target.dataset.walkStep
      renderWalkthrough()
    } else if (target.dataset.walkTheme) {
      state.walkTheme = target.dataset.walkTheme
      renderWalkthrough()
    } else if (target.dataset.cardRole) {
      state.cardRole = target.dataset.cardRole
      state.cardBack = false
      const plate = document.getElementById('card-plate')
      if (plate) plate.open = false
      renderCard()
    } else if (target.dataset.cardTheme) {
      state.cardNight = target.dataset.cardTheme === 'night'
      renderCard()
    } else if (target.id === 'card-flip') {
      state.cardBack = !state.cardBack
      renderCard()
    } else if (target.id === 'copy-brew') {
      const cmd = 'brew install --cask stegra05/tap/lectern'
      navigator.clipboard?.writeText(cmd).then(() => {
        target.textContent = 'Copied'
        setTimeout(() => {
          target.textContent = 'Copy'
        }, 1600)
      })
    }
  })

  renderHeroShot()
  renderWalkthrough()
  renderCard()
  void hydrateLatestRelease()
})()
