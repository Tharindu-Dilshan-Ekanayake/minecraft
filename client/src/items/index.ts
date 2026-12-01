/**
 * Item registry: everything that can sit in an inventory slot.
 * Block items come from the shared block registry (their icon is rendered
 * isometrically from the atlas once it has loaded); the rest are listed here.
 */
import { BLOCK_DEFS, TOOLS, type ToolInfo } from '../../../server/src/sim/blocks.ts'

import icon_apple from '../static/textures/item/apple.png'
import icon_stick from '../static/textures/item/stick.png'
import icon_coal from '../static/textures/item/coal.png'
import icon_charcoal from '../static/textures/item/charcoal.png'
import icon_diamond from '../static/textures/item/diamond.png'
import icon_iron_ingot from '../static/textures/item/iron_ingot.png'
import icon_gold_ingot from '../static/textures/item/gold_ingot.png'
import icon_rotten_flesh from '../static/textures/item/rotten_flesh.png'
import icon_bone from '../static/textures/item/bone.png'
import icon_gunpowder from '../static/textures/item/gunpowder.png'
import icon_beef from '../static/textures/item/beef.png'
import icon_porkchop from '../static/textures/item/porkchop.png'
import icon_mutton from '../static/textures/item/mutton.png'
import icon_cooked_beef from '../static/textures/item/cooked_beef.png'
import icon_cooked_porkchop from '../static/textures/item/cooked_porkchop.png'
import icon_cooked_mutton from '../static/textures/item/cooked_mutton.png'
import icon_wooden_pickaxe from '../static/textures/item/wooden_pickaxe.png'
import icon_wooden_axe from '../static/textures/item/wooden_axe.png'
import icon_wooden_shovel from '../static/textures/item/wooden_shovel.png'
import icon_wooden_sword from '../static/textures/item/wooden_sword.png'
import icon_stone_pickaxe from '../static/textures/item/stone_pickaxe.png'
import icon_stone_axe from '../static/textures/item/stone_axe.png'
import icon_stone_shovel from '../static/textures/item/stone_shovel.png'
import icon_stone_sword from '../static/textures/item/stone_sword.png'
import icon_iron_pickaxe from '../static/textures/item/iron_pickaxe.png'
import icon_iron_axe from '../static/textures/item/iron_axe.png'
import icon_iron_shovel from '../static/textures/item/iron_shovel.png'
import icon_iron_sword from '../static/textures/item/iron_sword.png'
import icon_diamond_pickaxe from '../static/textures/item/diamond_pickaxe.png'
import icon_diamond_axe from '../static/textures/item/diamond_axe.png'
import icon_diamond_shovel from '../static/textures/item/diamond_shovel.png'
import icon_diamond_sword from '../static/textures/item/diamond_sword.png'

export type ItemDef = {
  id: string
  name: string
  icon: string
  maxStack: number
  /** block id it places */
  block?: number
  tool?: ToolInfo
  /** hunger points restored (half-drumsticks) and saturation */
  food?: { hunger: number; saturation: number }
}

export type ItemStack = { id: string; count: number; damage?: number }

/** transparent placeholder until block icons are rendered */
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

const defs = new Map<string, ItemDef>()
const titleCase = (id: string) => id.split('_').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')
const add = (d: ItemDef) => {
  defs.set(d.id, d)
  return d
}

// block items
for (const b of BLOCK_DEFS) {
  if (!b || !b.item || defs.has(b.name)) continue
  add({ id: b.name, name: titleCase(b.name), icon: BLANK, maxStack: 64, block: b.id })
}

// materials
add({ id: 'stick', name: 'Stick', icon: icon_stick, maxStack: 64 })
add({ id: 'coal', name: 'Coal', icon: icon_coal, maxStack: 64 })
add({ id: 'charcoal', name: 'Charcoal', icon: icon_charcoal, maxStack: 64 })
add({ id: 'diamond', name: 'Diamond', icon: icon_diamond, maxStack: 64 })
add({ id: 'iron_ingot', name: 'Iron Ingot', icon: icon_iron_ingot, maxStack: 64 })
add({ id: 'gold_ingot', name: 'Gold Ingot', icon: icon_gold_ingot, maxStack: 64 })
add({ id: 'bone', name: 'Bone', icon: icon_bone, maxStack: 64 })
add({ id: 'gunpowder', name: 'Gunpowder', icon: icon_gunpowder, maxStack: 64 })

// food (Java values)
const food = (id: string, name: string, icon: string, hunger: number, saturation: number) =>
  add({ id, name, icon, maxStack: 64, food: { hunger, saturation } })
food('apple', 'Apple', icon_apple, 4, 2.4)
food('rotten_flesh', 'Rotten Flesh', icon_rotten_flesh, 4, 0.8)
food('beef', 'Raw Beef', icon_beef, 3, 1.8)
food('porkchop', 'Raw Porkchop', icon_porkchop, 3, 1.8)
food('mutton', 'Raw Mutton', icon_mutton, 2, 1.2)
food('cooked_beef', 'Steak', icon_cooked_beef, 8, 12.8)
food('cooked_porkchop', 'Cooked Porkchop', icon_cooked_porkchop, 8, 12.8)
food('cooked_mutton', 'Cooked Mutton', icon_cooked_mutton, 6, 9.6)

// tools
const TOOL_ICONS: Record<string, string> = {
  wooden_pickaxe: icon_wooden_pickaxe,
  wooden_axe: icon_wooden_axe,
  wooden_shovel: icon_wooden_shovel,
  wooden_sword: icon_wooden_sword,
  stone_pickaxe: icon_stone_pickaxe,
  stone_axe: icon_stone_axe,
  stone_shovel: icon_stone_shovel,
  stone_sword: icon_stone_sword,
  iron_pickaxe: icon_iron_pickaxe,
  iron_axe: icon_iron_axe,
  iron_shovel: icon_iron_shovel,
  iron_sword: icon_iron_sword,
  diamond_pickaxe: icon_diamond_pickaxe,
  diamond_axe: icon_diamond_axe,
  diamond_shovel: icon_diamond_shovel,
  diamond_sword: icon_diamond_sword
}
for (const [id, tool] of Object.entries(TOOLS)) add({ id, name: titleCase(id), icon: TOOL_ICONS[id] ?? BLANK, maxStack: 1, tool })

export const getItem = (id: string | undefined | null): ItemDef | null => (id ? defs.get(id) ?? null : null)

/** install the isometric block icons (rendered from the atlas) */
export const setBlockIcons = (icons: Map<string, string>) => {
  for (const [id, url] of icons) {
    const d = defs.get(id)
    if (d) d.icon = url
  }
}

export const allItems = () => [...defs.values()]
