import { activeLine, clipPosition, duration, formatTime, nextPosition } from './reel.mjs'

const $ = (selector, base = document) => base.querySelector(selector)
const $$ = (selector, base = document) => [...base.querySelectorAll(selector)]
const icon = (button, name) => $('use', button).setAttribute('href', '#' + name)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const nav = $('#primary-nav')
const menu = $('#nav-toggle')
function setMenu(open) {
  nav.classList.toggle('visible', open)
  menu.setAttribute('aria-expanded', String(open))
  menu.setAttribute('aria-label', open ? 'Close menu' : 'Open menu')
  icon(menu, open ? 'exit' : 'menu')
}
menu.addEventListener('click', () => setMenu(!nav.classList.contains('visible')))
document.addEventListener('click', event => { if (!menu.contains(event.target)) setMenu(false) })
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && nav.classList.contains('visible')) { setMenu(false); menu.focus() }
})
document.addEventListener('focusin', event => {
  if (!event.target.closest('.topbar') && nav.classList.contains('visible')) setMenu(false)
})

// Keep the first view a still. Video and music load only after an interaction.
const trailer = $('#trailer')
const example = $('#example')
const tour = $('#tour')
const cinema = $('#cinema')
const playback = [trailer, example, tour]
const stage = $('#stage')
const stack = $('.stack', stage)
const card = $('.front', stage)
const controller = $('.console')
const seek = $('#seek')
const transport = $('.transport')
const hit = $('.hit')
const sound = $('.audio')
const horizon = $('.horizon')
const error = $('.player-error')
const lab = $('.lab')
const sampleButton = $('.sample-play')
const mix = $('#mix')
let words = []
let mode = 'cut'
let scoreName = 'afterglow'
let playingScore = null
let audioBus = null
let brightness = -1

const score = new Audio()
score.preload = 'none'
const setLevel = value => {
  if (audioBus) audioBus.gain.gain.setTargetAtTime(value, audioBus.context.currentTime, .04)
  else score.volume = value
}
function startScore(clip) {
  if (clip === tour || (clip === example && mode !== 'music') || clip.muted) return
  if (!audioBus && window.AudioContext) {
    try {
      const context = new AudioContext()
      const gain = context.createGain()
      context.createMediaElementSource(score).connect(gain).connect(context.destination)
      audioBus = {context, gain}
    } catch { /* Plain volume controls remain available. */ }
  }
  audioBus?.context.resume().catch(() => {})
  const song = clip === example ? scoreName : 'afterglow'
  if (score.dataset.name !== song) {
    score.src = './assets/music/' + song + '.mp3'
    score.dataset.name = song
  }
  playingScore = clip
  score.currentTime = clip.currentTime
  setLevel(clip === example ? Number(mix.value) / 100 : .145)
  score.play().catch(() => { /* The voice track still plays if an audio codec is missing. */ })
}
function stopScore() { score.pause(); playingScore = null }
function stopOthers(clip) {
  for (const video of playback) if (video !== clip) video.pause()
  if (playingScore && playingScore !== clip) stopScore()
}
function renderCaption(node, time) {
  const line = activeLine(words, time)
  if (!line) {
    if (node.textContent) node.replaceChildren()
    return
  }
  if (node.dataset.phrase !== line.text || !node.childElementCount) {
    node.dataset.phrase = line.text
    node.replaceChildren()
    for (const word of line.words) {
      const token = document.createElement('span')
      token.textContent = word.w
      if (node.childElementCount) node.append(' ')
      node.append(token)
    }
  }
  Array.from(node.children).forEach((span, index) => span.classList.toggle('lit', index === line.index))
}
const caption = $('.lines',card)
const labCaption = $('.lines',lab)
const wash = ['#81af6e45','#6dbbc346','#1883a756','#47748c44','#e5a2554a','#d86c3c66','#da5e385f','#d498674c']
const sceneEnds = [2.4,3.6,5.4,7.2,8.4,10.8,12,14.5]
function position(time) {
  const t = clipPosition(time)
  controller.style.setProperty('--pos', (100 * t / duration) + '%')
  $('output',controller).value = formatTime(t)
  seek.value = String(t)
  seek.setAttribute('aria-valuetext', t.toFixed(1) + ' seconds of 14.4')
  const scene = sceneEnds.findIndex(end => end > t)
  if (scene !== brightness) {
    brightness = scene
    horizon.style.setProperty('--wash', wash[scene])
  }
  renderCaption(caption,t)
}
function showFrame() {
  card.setAttribute('data-started','')
  horizon.style.setProperty('--light','1')
  error.hidden = true
}
function resetCover() {
  card.removeAttribute('data-started')
  horizon.style.setProperty('--light','0')
  position(0)
  caption.replaceChildren()
}
function updateControls(clip) {
  const playing = !clip.paused
  const button = clip === trailer ? transport : sampleButton
  const name = (playing ? 'Pause' : 'Play') + (clip === trailer ? ' sample reel' : ' tool preview')
  button.setAttribute('aria-label',name)
  icon(button,playing ? 'pause' : 'play')
  if (clip === trailer) hit.setAttribute('aria-label',name)
}
// With preload="none", assigning a time alone leaves a paused video waiting for play.
// Ask for the video only after a visitor moves the playhead. Repeated seeks share one request.
function seekTo(clip, at) {
  if (clip.readyState === 0 && clip.preload === 'none') {
    clip.preload = 'auto'
    if (clip.networkState !== clip.NETWORK_LOADING) clip.load()
  }
  clip.currentTime = Math.min(duration - .01,clipPosition(at))
}
function trailerError() {
  if (playingScore === trailer) stopScore()
  resetCover()
  error.hidden = false
  error.textContent = 'Sample unavailable. Reload the page to try again.'
}
trailer.addEventListener('error', trailerError)
function begin(clip, at) {
  stopOthers(clip)
  if (typeof at === 'number') seekTo(clip, at)
  else if (clip.ended || clip.currentTime >= duration - .01) clip.currentTime = 0
  if (clip === trailer) showFrame()
  startScore(clip)
  clip.play().catch(reason => {
    if (reason.name === 'AbortError') return
    if (clip === playingScore) stopScore()
    if (clip === trailer) trailerError()
    else {
      $('.mobile-explanation').textContent = 'Video preview unavailable. Reload to try again.'
      $('.mobile-explanation').classList.add('error')
    }
    updateControls(clip)
  })
}
function toggle(clip) { if (clip.paused) begin(clip); else clip.pause() }
transport.addEventListener('click', () => toggle(trailer))
hit.addEventListener('click', () => toggle(trailer))
sound.addEventListener('click', () => {
  trailer.muted = !trailer.muted
  sound.setAttribute('aria-label',trailer.muted ? 'Unmute sample' : 'Mute sample')
  icon(sound,trailer.muted ? 'mute' : 'sound')
  if (!trailer.paused) { if (trailer.muted) stopScore(); else startScore(trailer) }
})
for (const button of $$('[data-jump]')) button.addEventListener('click', () => begin(trailer, Number(button.dataset.jump)))
seek.addEventListener('input', () => {
  showFrame()
  const t = Number(seek.value)
  seekTo(trailer,t)
  position(t)
})
trailer.addEventListener('ended', resetCover)
for (const clip of [trailer,example]) {
  let frame = 0
  function paint() {
    if (clip === trailer && card.hasAttribute('data-started')) position(clip.currentTime)
    else if (clip === example) updateLab()
  }
  function tick() {
    paint()
    if (!clip.paused) frame = requestAnimationFrame(tick)
  }
  clip.addEventListener('play', () => {
    stopOthers(clip)
    updateControls(clip)
    cancelAnimationFrame(frame)
    tick()
  })
  clip.addEventListener('pause', () => {
    // A quick change of tool can queue a pause immediately before play.
    if (!clip.paused) return
    if (clip === playingScore) stopScore()
    cancelAnimationFrame(frame)
    updateControls(clip)
    paint()
  })
  clip.addEventListener('seeked', () => {
    if (clip === playingScore) score.currentTime = clip.currentTime
    paint()
  })
  clip.addEventListener('waiting', () => { if (clip === playingScore) score.pause() })
  clip.addEventListener('playing', () => {
    if (clip === playingScore && score.paused) {
      score.currentTime = clip.currentTime
      score.play().catch(() => {})
    }
  })
  clip.addEventListener('timeupdate', () => {
    if (clip === playingScore && !clip.seeking && Math.abs(score.currentTime - clip.currentTime) > .16)
      score.currentTime = clip.currentTime
  })
}

const parallax = matchMedia('(pointer: fine) and (hover: hover)')
stage.addEventListener('pointermove', event => {
  if (reduced.matches || !parallax.matches || !event.target.closest('.stack')) return
  const box = stage.getBoundingClientRect()
  const dx = (event.clientX - box.left) / box.width - .5
  const dy = (event.clientY - box.top) / box.height - .5
  stack.style.setProperty('--x', (dx * 8).toFixed(2) + 'deg')
  stack.style.setProperty('--y', (-dy * 7).toFixed(2) + 'deg')
})
function rest() { stack.style.removeProperty('--x'); stack.style.removeProperty('--y') }
stage.addEventListener('pointerleave',rest)
controller.addEventListener('pointerenter',rest)
reduced.addEventListener('change',rest)

$('#watch').addEventListener('click', () => {
  stopOthers(tour)
  cinema.showModal()
  tour.currentTime = 0
  tour.play().catch(() => {})
})
$('.close',cinema).addEventListener('click', () => cinema.close())
cinema.addEventListener('click', event => { if (event.target === cinema) cinema.close() })
cinema.addEventListener('close', () => { tour.pause() })
document.addEventListener('visibilitychange', () => { if (document.hidden) stopOthers(null) })
if ('IntersectionObserver' in window) {
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) if (!entry.isIntersecting) entry.target.pause()
  })
  visibility.observe(trailer)
  visibility.observe(example)
}


// An interactive four-tool preview, built from the same media and word timings as the editor.
const shorten = $('#shorten')
const layer = $('#layer')
const enabled = button => button.getAttribute('aria-pressed') === 'true'
let wordButtons = []
let currentWord = -1
function updateLab() {
  const t = example.currentTime
  const next = nextPosition(t, words, mode === 'cut' && enabled(shorten))
  if (!example.seeking && !example.paused && next > t) example.currentTime = next
  lab.classList.toggle('show-layer',mode === 'visuals' && enabled(layer) && t >= 12.44 && t < 13.58)
  renderCaption(labCaption,t)
  const index = words.findIndex(w => w.s <= t && w.e > t)
  if (index !== currentWord) {
    wordButtons[currentWord]?.classList.remove('active')
    wordButtons[index]?.classList.add('active')
    currentWord = index
  }
}
fetch('./assets/demo-words.json').then(response => {
  if (!response.ok) throw Error()
  return response.json()
}).then(data => {
  words = data.words
  wordButtons = words.slice(0,12).map(word => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = word.w
    button.addEventListener('click',() => begin(example,word.s))
    $('.excerpt').append(button)
    return button
  })
}).catch(() => {
  $('.excerpt').textContent = 'The transcript could not load. Reload to try again.'
})
sampleButton.addEventListener('click', () => toggle(example))
function pressOne(all, button) { for (const b of all) b.setAttribute('aria-pressed', String(b === button)) }
const choices = $$('.choice')
const explanation = $('.mobile-explanation')
const starts = {cut:.08, text:5.45, visuals:11.88, music:0}
for (const choice of choices) choice.addEventListener('click', () => {
  pressOne(choices,choice)
  example.pause()
  mode = choice.dataset.part
  lab.dataset.part = mode
  for (const panel of $$('[data-mode]')) panel.hidden = panel.dataset.mode !== mode
  explanation.textContent = $('small',choice).textContent.replace('Click a word','Tap a word')
  if (mode === 'text') labCaption.style.setProperty('--scale', Number($('#sizing').value)/100)
  else labCaption.style.removeProperty('--scale')
  begin(example, starts[mode])
})
for (const button of [shorten,layer]) button.addEventListener('click', () => {
  button.setAttribute('aria-pressed', String(!enabled(button)))
  if (button === layer) {
    layer.lastChild.textContent = enabled(layer) ? 'Cutaway on' : 'Cutaway off'
    begin(example,11.89)
  } else begin(example,.74)
})
const colors = $$('.swatches button')
for (const swatch of colors) swatch.addEventListener('click', () => {
  pressOne(colors,swatch)
  labCaption.style.setProperty('--line-color',getComputedStyle(swatch).getPropertyValue('--swatch'))
  if (example.paused || !activeLine(words,example.currentTime)) begin(example,5.54)
})
$('#sizing').addEventListener('input', event => {
  labCaption.style.setProperty('--scale', Number(event.target.value)/100)
  if (!activeLine(words,example.currentTime)) example.currentTime=5.6
})
const songs = $$('.songs button')
for (const button of songs) button.addEventListener('click', () => {
  scoreName = button.dataset.song
  pressOne(songs,button)
  if (example.paused) begin(example,0)
  else startScore(example)
})
mix.addEventListener('input', () => {
  if (playingScore === example) setLevel(Number(mix.value)/100)
  else begin(example,0)
})
for (const details of $$('.answers details')) details.addEventListener('toggle',() => {
  if (details.open) for (const other of $$('.answers details')) if (other !== details) other.open = false
})

// Both stills are real exports at the same spoken word. Animate the change once,
// and relinquish control immediately on a manual selection or reduced-motion change.
const comparison = $('#compare')
const versions = $$('.versions button')
const shots = $$('#compare > img')
let comparisonChosen = false
function compare(button) {
  shots[1].loading = 'eager'
  comparison.dataset.version = button.dataset.version
  pressOne(versions,button)
  shots.forEach((img, index) => img.setAttribute('aria-hidden', String(versions[index] !== button)))
}
for (const button of versions) button.addEventListener('click', () => {
  comparisonChosen = true
  compare(button)
})
if ('IntersectionObserver' in window) {
  const note = $('.edit-note')
  const demoText = $('#example-note')
  const message = demoText.textContent
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return
    observer.disconnect()
    // The second image is fully clipped until the reveal. Browsers can otherwise
    // defer its lazy load forever, even with its parent in the viewport.
    shots[1].loading = 'eager'
    if (reduced.matches || comparisonChosen) return
    note.classList.add('in-view')
    demoText.setAttribute('aria-hidden','true')
    note.setAttribute('aria-label', message)
    const start = performance.now()
    function type(now) {
      const count = Math.ceil((now - start) / 24)
      if (comparisonChosen || reduced.matches) { demoText.textContent = message; return }
      const shown = message.slice(0,count)
      if (shown !== demoText.textContent) demoText.textContent = shown
      if (count < message.length) requestAnimationFrame(type)
      else shots[1].decode().then(() => {
        if (!comparisonChosen && !reduced.matches) compare(versions[1])
      }).catch(() => {})
    }
    requestAnimationFrame(type)
  },{threshold:.65})
  observer.observe(note)
}
