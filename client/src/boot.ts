/**
 * The boot screen (index.html, styled inline so nothing shows unstyled while the game's code and
 * stylesheet load): its step text and bar, then it fades out on the first frame and the menu shows.
 */
const root = () => document.getElementById('boot')

export const bootStep = (text: string, percent: number) => {
  const b = root()
  if (!b) return
  const timer = (window as unknown as { __bootTimer?: number }).__bootTimer
  if (timer) clearInterval(timer)
  ;(b.querySelector('.step') as HTMLElement).textContent = text
  ;(b.querySelector('.bar > div') as HTMLElement).style.width = `${percent}%`
}

export const bootDone = () => {
  const b = root()
  document.body.classList.add('ready')
  if (!b) return
  bootStep('Ready', 100)
  b.classList.add('gone')
  setTimeout(() => b.remove(), 700)
}
