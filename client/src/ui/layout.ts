import { isMobile } from '../utils'

/** the hotbar's full width at scale 1 (9 slots of 62 px) */
const HOTBAR = 558
/** room the thumbstick / the buttons take at each side in landscape, at button scale 1 (px) */
const SIDE = 184

/**
 * Fits the HUD to the screen: `--k` scales the hotbar, hearts and hunger so they always fit (never
 * above 1, so big screens look as before); `--tc` sizes the touch controls (bigger on tablets).
 * Runs on resize and rotation only.
 */
/** lay the HUD out again now (touch / mouse changed) */
export let fitLayoutNow = () => {}

/** Options: GUI Scale (0.6 .. 1.25); a small screen still shrinks the HUD to fit */
let guiScale = 1
export const setGuiScale = (s: number) => {
  guiScale = Math.max(0.6, Math.min(1.25, s))
  fitLayoutNow()
}

export const fitLayout = () => {
  const apply = () => {
    const w = window.innerWidth
    const h = window.innerHeight
    const tc = Math.max(0.9, Math.min(1.35, Math.min(w, h) / 400))
    const landscapeTouch = isMobile && w > h
    const room = landscapeTouch ? w - 2 * SIDE * tc : w - 12
    const k = Math.max(0.55, Math.min(guiScale, room / HOTBAR))
    const root = document.documentElement.style
    root.setProperty('--k', k.toFixed(3))
    root.setProperty('--tc', tc.toFixed(3))
    document.body.classList.toggle('portrait', h >= w)
  }
  apply()
  fitLayoutNow = apply
  fitScreens()
  window.addEventListener('resize', apply)
  window.addEventListener('orientationchange', () => setTimeout(apply, 120))
}

/**
 * Inventory, crafting, chest and machine screens are drawn at a fixed size; on a small screen each
 * one shrinks to fit (`--fit`), measured whenever it opens or changes size (never per frame).
 */
const fitScreens = () => {
  const fit = (el: HTMLElement) => {
    const w = el.offsetWidth
    const h = el.offsetHeight
    if (!w || !h) return
    const s = Math.min(1, (window.innerWidth - 12) / w, (window.innerHeight - 12) / h).toFixed(3)
    el.style.setProperty('--fit', s)
    // the item being carried by the finger / mouse matches the slots
    document.documentElement.style.setProperty('--fit', s)
  }
  const seen = new WeakSet<Element>()
  const ro = new ResizeObserver(entries => {
    for (const e of entries) fit(e.target as HTMLElement)
  })
  const watch = () => {
    document.querySelectorAll<HTMLElement>('.inv-screen').forEach(el => {
      if (seen.has(el)) return
      seen.add(el)
      ro.observe(el)
    })
  }
  // screens are made when the game starts (some a little later)
  watch()
  setTimeout(watch, 0)
  setTimeout(watch, 3000)
  window.addEventListener('resize', () => {
    watch()
    document.querySelectorAll<HTMLElement>('.inv-screen:not(.hidden)').forEach(fit)
  })
}
