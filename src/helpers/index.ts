import type { QuaternionLike, Vector3Like } from '../types'

// the d10 of a d100 pair gets the internal id of its d100 plus this offset
export const D10_ID_OFFSET = 10000

export function lerp(a: number, b: number, alpha: number) {
  return a * (1 - alpha) + b * alpha;
}

/**
 * Debounce functions for better performance
 * (c) 2021 Chris Ferdinandi, MIT License, https://gomakethings.com
 */
export const debounce = <A extends unknown[]>(fn: (...args: A) => void) => {
  let timeout: number | undefined

  return (...args: A) => {
    if (timeout) {
      cancelAnimationFrame(timeout);
    }
    timeout = requestAnimationFrame(() => fn(...args));
  };
}

/**
 * Function Queue - ensures async function calls are triggered in the order they are queued
 * By David Adler (david_adler) @ https://stackoverflow.com/questions/53540348/js-async-await-tasks-queue
 * With dedupe, a newly pushed task replaces the tasks that are still waiting.
 */
export const createAsyncQueue = <T>({ dedupe = false } = {}) => {
  let queue: (() => T | Promise<T>)[] = []
  let running: Promise<T[]> | undefined

  const start = async () => {
    const res: T[] = []
    while (queue.length) {
      const item = queue.shift()!
      res.push(await item())
    }
    return res
  }
  const push = (task: () => T | Promise<T>) => {
    if (dedupe) queue = []
    queue.push(task)
    if (!running) running = start()
    return running.finally(() => {
      running = undefined
    })
  }
  return { push, flush: () => running || Promise.resolve([]) }
}

// deep copy objects and break references to original object
// Note: does not work with the 'scene' object or objects with circular references
export const deepCopy = <T>(obj: T): T => JSON.parse(JSON.stringify(obj))

// plain copies of BabylonJS Vector3/Quaternion values - Babylon keeps them in internal fields,
// so the objects themselves don't survive postMessage or JSON in a usable form
export const toXYZ = (v?: Vector3Like | null): Vector3Like | undefined => v ? { x: v.x, y: v.y, z: v.z } : undefined
export const toXYZW = (q?: QuaternionLike | null): QuaternionLike | undefined => q ? { x: q.x, y: q.y, z: q.z, w: q.w } : undefined

export class Random {
  // a drop in replacement for Math.random()
  static value() {
    const buffer = new Uint32Array(1);
    const int = crypto.getRandomValues(buffer)[0];

    return int / 2**32
  }
  // min and max are inclusive. Two random values are multiplied for a better distribution
  static range(min: number, max: number) {
    return (Math.floor(Math.pow(10,14)*this.value()*this.value())%(max-min+1))+min
  }
}

// https://www.30secondsofcode.org/c/js-colors/p/1
export const hexToRGB = (hex: string) => {
  let alpha = false,
    h = hex.slice(hex.startsWith('#') ? 1 : 0);
  if (h.length === 3) h = [...h].map(x => x + x).join('');
  else if (h.length === 8) alpha = true;
  const n = parseInt(h, 16);
  const val: { r: number, g: number, b: number, a?: number } = {
    r: n >>> 16,
    g: (n & 0x00ff00) >>> 8,
    b: (n & 0x0000ff)
  }
  if(alpha) {
    val.r = n >>> 24
    val.g = (n & 0x00ff0000) >>> 16
    val.b = (n & 0x0000ff00) >>> 8
    val.a = (n & 0x000000ff)
  }
  return val
};

export function webgl_support () {
  try {
    const canvas = document.createElement('canvas');
    return !!window.WebGLRenderingContext && !!(canvas.getContext('webgl') || canvas.getContext('experimental-webgl'));
  } catch {
    return false;
  }
}
