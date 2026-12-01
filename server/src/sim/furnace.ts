/**
 * Furnaces (block entities) shared by the server and single player.
 * Java timings: 10 s per item, coal lasts 80 s (8 items), planks / logs 15 s.
 */
import { TOOLS } from './blocks.ts'

export type Stack = { id: string; count: number }
export type FurnaceSlot = 'input' | 'fuel' | 'output'
export type FurnaceData = {
  input: Stack | null
  fuel: Stack | null
  output: Stack | null
  /** seconds of fuel left, and the total of the current fuel item */
  burn: number
  burnMax: number
  /** seconds into smelting the current item */
  cook: number
}

export const COOK_TIME = 10

export const SMELTING: Record<string, Stack> = {
  iron_ore: { id: 'iron_ingot', count: 1 },
  gold_ore: { id: 'gold_ingot', count: 1 },
  sand: { id: 'glass', count: 1 },
  cobblestone: { id: 'stone', count: 1 },
  oak_log: { id: 'charcoal', count: 1 },
  birch_log: { id: 'charcoal', count: 1 },
  spruce_log: { id: 'charcoal', count: 1 },
  beef: { id: 'cooked_beef', count: 1 },
  porkchop: { id: 'cooked_porkchop', count: 1 },
  mutton: { id: 'cooked_mutton', count: 1 }
}

export const FUEL: Record<string, number> = {
  coal: 80,
  charcoal: 80,
  coal_block: 800,
  oak_log: 15,
  birch_log: 15,
  spruce_log: 15,
  oak_planks: 15,
  birch_planks: 15,
  spruce_planks: 15,
  crafting_table: 15,
  stick: 5,
  wooden_pickaxe: 10,
  wooden_axe: 10,
  wooden_shovel: 10,
  wooden_sword: 10
}

const ITEM_RE = /^[a-z_]{1,32}$/
export const maxStackOf = (id: string) => (TOOLS[id] ? 1 : 64)

/** clean up a stack that came from a client */
export const sanitizeStack = (s: unknown): Stack | null => {
  if (!s || typeof s !== 'object') return null
  const { id, count } = s as { id?: unknown; count?: unknown }
  if (typeof id !== 'string' || !ITEM_RE.test(id)) return null
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return null
  return { id, count: Math.min(count, maxStackOf(id)) }
}

const empty = (): FurnaceData => ({ input: null, fuel: null, output: null, burn: 0, burnMax: 0, cook: 0 })

export class FurnaceStore {
  furnaces = new Map<string, FurnaceData>()
  /** lit state changed: swap the block for its lit / unlit variant */
  onLit: ((key: string, lit: boolean) => void) | null = null
  /** contents or progress changed (server mirrors it to clients) */
  onChange: ((key: string, data: FurnaceData | null) => void) | null = null

  get(key: string) {
    return this.furnaces.get(key) ?? null
  }

  ensure(key: string) {
    let f = this.furnaces.get(key)
    if (!f) {
      f = empty()
      this.furnaces.set(key, f)
      this.onChange?.(key, f)
    }
    return f
  }

  /** furnace broken: returns its contents to drop */
  remove(key: string): Stack[] {
    const f = this.furnaces.get(key)
    if (!f) return []
    this.furnaces.delete(key)
    this.onChange?.(key, null)
    return [f.input, f.fuel, f.output].filter((s): s is Stack => !!s)
  }

  /** Java slot click with the cursor stack; returns the new cursor. */
  click(key: string, slot: FurnaceSlot, cursorIn: Stack | null, right: boolean): Stack | null {
    const f = this.ensure(key)
    let cursor = cursorIn ? { ...cursorIn } : null
    if (slot === 'output') {
      const out = f.output
      if (!out) return cursor
      if (!cursor) {
        cursor = out
        f.output = null
      } else if (cursor.id === out.id && cursor.count + out.count <= maxStackOf(out.id)) {
        cursor.count += out.count
        f.output = null
      }
      this.onChange?.(key, f)
      return cursor
    }
    const current = f[slot]
    // the fuel slot only takes fuel
    if (slot === 'fuel' && cursor && !FUEL[cursor.id]) return cursor
    if (!cursor) {
      if (!current) return null
      if (right) {
        const half = Math.ceil(current.count / 2)
        cursor = { id: current.id, count: half }
        current.count -= half
        if (current.count <= 0) f[slot] = null
      } else {
        cursor = current
        f[slot] = null
      }
    } else if (!current) {
      if (right) {
        f[slot] = { id: cursor.id, count: 1 }
        cursor.count--
      } else {
        f[slot] = cursor
        cursor = null
      }
    } else if (current.id === cursor.id) {
      const room = maxStackOf(current.id) - current.count
      const n = Math.min(right ? 1 : cursor.count, room)
      current.count += n
      cursor.count -= n
    } else if (!right) {
      f[slot] = cursor
      cursor = current
    }
    if (cursor && cursor.count <= 0) cursor = null
    this.onChange?.(key, f)
    return cursor
  }

  /** shift-click from the inventory: smeltables go in, fuel goes to fuel; returns the leftover */
  insert(key: string, stackIn: Stack): Stack | null {
    const f = this.ensure(key)
    const stack = { ...stackIn }
    const slot: FurnaceSlot | null = SMELTING[stack.id] ? 'input' : FUEL[stack.id] ? 'fuel' : null
    if (!slot) return stack
    const current = f[slot]
    if (!current) {
      f[slot] = stack
      this.onChange?.(key, f)
      return null
    }
    if (current.id !== stack.id) return stack
    const n = Math.min(stack.count, maxStackOf(stack.id) - current.count)
    current.count += n
    stack.count -= n
    this.onChange?.(key, f)
    return stack.count > 0 ? stack : null
  }

  /** shift-click on a furnace slot: take the whole stack */
  takeAll(key: string, slot: FurnaceSlot): Stack | null {
    const f = this.furnaces.get(key)
    if (!f) return null
    const s = f[slot]
    f[slot] = null
    this.onChange?.(key, f)
    return s
  }

  tick(dt: number) {
    for (const [key, f] of this.furnaces) {
      const recipe = f.input ? SMELTING[f.input.id] : undefined
      const canSmelt = !!recipe && (!f.output || (f.output.id === recipe.id && f.output.count + recipe.count <= maxStackOf(recipe.id)))
      const wasLit = f.burn > 0
      const before = f.cook
      if (f.burn > 0) f.burn = Math.max(0, f.burn - dt)
      if (f.burn <= 0 && canSmelt && f.fuel && FUEL[f.fuel.id]) {
        f.burnMax = FUEL[f.fuel.id]
        f.burn = f.burnMax
        f.fuel.count--
        if (f.fuel.count <= 0) f.fuel = null
      }
      if (f.burn > 0 && canSmelt && recipe) {
        f.cook += dt
        if (f.cook >= COOK_TIME) {
          f.cook = 0
          f.output = f.output ? { id: f.output.id, count: f.output.count + recipe.count } : { ...recipe }
          f.input!.count--
          if (f.input!.count <= 0) f.input = null
        }
      } else if (!canSmelt) {
        f.cook = 0
      } else {
        f.cook = Math.max(0, f.cook - 2 * dt)
      }
      const lit = f.burn > 0
      if (lit !== wasLit) this.onLit?.(key, lit)
      if (lit || wasLit || f.cook !== before) this.onChange?.(key, f)
    }
  }

  toJSON() {
    return [...this.furnaces.entries()]
  }

  load(entries: unknown) {
    this.furnaces.clear()
    if (!Array.isArray(entries)) return
    for (const e of entries) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !e[1]) continue
      const d = e[1] as Partial<FurnaceData>
      this.furnaces.set(e[0], {
        input: sanitizeStack(d.input),
        fuel: sanitizeStack(d.fuel),
        output: sanitizeStack(d.output),
        burn: Number(d.burn) || 0,
        burnMax: Number(d.burnMax) || 0,
        cook: Number(d.cook) || 0
      })
    }
  }
}
