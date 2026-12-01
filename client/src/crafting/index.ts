/**
 * Java Edition crafting: shaped recipes (pattern, any position in the grid,
 * mirrored allowed) and shapeless recipes. The grid is 2x2 (inventory) or
 * 3x3 (crafting table), given as a 9-cell row-major array for both.
 */
import type { Slots } from '../inventory'

type Key = Record<string, string[]>
export type Recipe =
  | { shaped: string[]; key: Key; result: { id: string; count: number } }
  | { shapeless: string[]; result: { id: string; count: number } }

const PLANKS = ['oak_planks', 'birch_planks', 'spruce_planks']

const TOOL_MATERIAL: { prefix: string; mat: string[] }[] = [
  { prefix: 'wooden', mat: PLANKS },
  { prefix: 'stone', mat: ['cobblestone'] },
  { prefix: 'iron', mat: ['iron_ingot'] },
  { prefix: 'diamond', mat: ['diamond'] }
]

/** 9 of an item <-> its storage block */
const storage = (item: string, block: string): Recipe[] => [
  { shaped: ['MMM', 'MMM', 'MMM'], key: { M: [item] }, result: { id: block, count: 1 } },
  { shapeless: [block], result: { id: item, count: 9 } }
]

export const RECIPES: Recipe[] = [
  { shapeless: ['oak_log'], result: { id: 'oak_planks', count: 4 } },
  { shapeless: ['birch_log'], result: { id: 'birch_planks', count: 4 } },
  { shapeless: ['spruce_log'], result: { id: 'spruce_planks', count: 4 } },
  { shaped: ['P', 'P'], key: { P: PLANKS }, result: { id: 'stick', count: 4 } },
  { shaped: ['PP', 'PP'], key: { P: PLANKS }, result: { id: 'crafting_table', count: 1 } },
  { shaped: ['CCC', 'C C', 'CCC'], key: { C: ['cobblestone'] }, result: { id: 'furnace', count: 1 } },
  { shaped: ['C', 'S'], key: { C: ['coal', 'charcoal'], S: ['stick'] }, result: { id: 'torch', count: 4 } },
  { shaped: ['SS', 'SS'], key: { S: ['sand'] }, result: { id: 'sandstone', count: 1 } },
  { shaped: ['SS', 'SS'], key: { S: ['stone'] }, result: { id: 'stone_bricks', count: 4 } },
  ...storage('iron_ingot', 'iron_block'),
  ...storage('gold_ingot', 'gold_block'),
  ...storage('diamond', 'diamond_block'),
  ...storage('coal', 'coal_block'),
  ...TOOL_MATERIAL.flatMap(({ prefix, mat }) => [
    { shaped: ['MMM', ' S ', ' S '], key: { M: mat, S: ['stick'] }, result: { id: `${prefix}_pickaxe`, count: 1 } },
    { shaped: ['MM', 'MS', ' S'], key: { M: mat, S: ['stick'] }, result: { id: `${prefix}_axe`, count: 1 } },
    { shaped: ['M', 'S', 'S'], key: { M: mat, S: ['stick'] }, result: { id: `${prefix}_shovel`, count: 1 } },
    { shaped: ['M', 'M', 'S'], key: { M: mat, S: ['stick'] }, result: { id: `${prefix}_sword`, count: 1 } }
  ])
]

const GRID = 3

/** Trim the 3x3 grid to its bounding box of non-empty cells. */
const trimmed = (grid: Slots) => {
  let minR = GRID, maxR = -1, minC = GRID, maxC = -1
  for (let r = 0; r < GRID; r++)
    for (let c = 0; c < GRID; c++)
      if (grid[r * GRID + c]) {
        minR = Math.min(minR, r)
        maxR = Math.max(maxR, r)
        minC = Math.min(minC, c)
        maxC = Math.max(maxC, c)
      }
  if (maxR < 0) return null
  const rows: (string | null)[][] = []
  for (let r = minR; r <= maxR; r++) {
    const row: (string | null)[] = []
    for (let c = minC; c <= maxC; c++) row.push(grid[r * GRID + c]?.id ?? null)
    rows.push(row)
  }
  return rows
}

const matchShaped = (rows: (string | null)[][], pattern: string[], key: Key) => {
  const width = Math.max(...pattern.map(p => p.length))
  if (rows.length !== pattern.length || rows[0].length !== width) return false
  for (let r = 0; r < rows.length; r++)
    for (let c = 0; c < width; c++) {
      const ch = pattern[r][c] ?? ' '
      const want = ch === ' ' ? null : key[ch]
      const have = rows[r][c]
      if (want === null ? have !== null : !have || !want.includes(have)) return false
    }
  return true
}

/** Result for the current grid, or null. `size` 2 only looks at the top-left 2x2. */
export const matchRecipe = (grid: Slots, size: 2 | 3) => {
  const g: Slots = new Array(9).fill(null)
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) g[r * GRID + c] = grid[r * GRID + c]
  const rows = trimmed(g)
  if (!rows) return null
  const items = g.filter(Boolean).map(s => s!.id)
  for (const recipe of RECIPES) {
    if ('shapeless' in recipe) {
      if (items.length !== recipe.shapeless.length) continue
      const pool = [...items]
      let ok = true
      for (const need of recipe.shapeless) {
        const i = pool.indexOf(need)
        if (i < 0) {
          ok = false
          break
        }
        pool.splice(i, 1)
      }
      if (ok) return recipe.result
    } else {
      if (matchShaped(rows, recipe.shaped, recipe.key)) return recipe.result
      const mirrored = recipe.shaped.map(p => p.padEnd(Math.max(...recipe.shaped.map(q => q.length))).split('').reverse().join(''))
      if (matchShaped(rows, mirrored, recipe.key)) return recipe.result
    }
  }
  return null
}

/** Consume one of every ingredient in the grid (after taking the result). */
export const consumeGrid = (grid: Slots) => {
  for (let i = 0; i < grid.length; i++) {
    const s = grid[i]
    if (!s) continue
    s.count--
    if (s.count <= 0) grid[i] = null
  }
}
