// A finger that lands on a slider may be about to scroll what the slider is in: nothing is set before it goes sideways or
// is lifted. The mouse and the keys set the slider at once.

/** What an <input type="range"> listens to. `position` is the one it has, and `slide` is told the one that it is set to. */
export function fingerSlider(position: () => number, slide: (to: number) => void) {
  let finger: PointerEvent | null = null
  const input = (e: Event): void => { if (!finger) slide(Number((e.target as HTMLInputElement).value)) }
  const pointerup = (e: PointerEvent): void => {
    if (!finger) return
    finger = null
    if (Number((e.target as HTMLInputElement).value) !== position()) input(e)
  }
  return {
    input, pointerup,
    pointerdown(e: PointerEvent): void { finger = e.pointerType === 'mouse' ? null : e },
    pointermove(e: PointerEvent): void { if (finger && Math.abs(e.clientX - finger.clientX) > Math.max(4, Math.abs(e.clientY - finger.clientY))) pointerup(e) },
    pointercancel(e: PointerEvent): void {
      if (finger) (e.target as HTMLInputElement).value = String(position())
      finger = null
    },
  }
}
