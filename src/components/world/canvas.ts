import './canvas.css'

interface CanvasOptions {
  selector?: string | null
  id: string
}

function createCanvas(options: CanvasOptions): HTMLCanvasElement {
  const { selector, id } = options

  let container: Element | null = document.body
  let canvas = document.createElement('canvas')
  canvas.id = id
  canvas.classList.add('dice-box-canvas')

  if(selector) {
    if (typeof selector !== 'string') {
      throw(new Error("You must provide a DOM selector as the first argument in order to render the Dice Box"))
    }

    container = document.querySelector(selector)

    if(!container?.nodeName){
      throw(new Error(`DiceBox target DOM node: '${selector}' not found or not available yet. Try invoking inside a DOMContentLoaded event`))
    }
  }

  const existing = container.querySelector<HTMLCanvasElement>(`#${id}`)
  if (existing) {
    return existing;
  } else {
    container.appendChild(canvas)
  }

  return canvas
}

export { createCanvas }
