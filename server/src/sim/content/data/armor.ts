/**
 * Armour materials: each gives a helmet, chestplate, leggings and boots (templates.ts). Points,
 * toughness and durability follow Java's rules; copper, bronze and ruby sit between the classics.
 * Full sets: leather 7 points, copper 10, gold 11, bronze 13, iron 15, ruby 17, diamond 20.
 */
import type { ArmorTierData } from '../types.ts'

export const ARMOR_TIERS: ArmorTierData[] = [
  { id: 'leather', prefix: 'leather', material: 'leather', points: [1, 3, 2, 1], toughness: 0, durability: 5 },
  { id: 'copper', prefix: 'copper', material: 'copper_ingot', points: [2, 4, 3, 1], toughness: 0, durability: 11 },
  { id: 'gold', prefix: 'golden', material: 'gold_ingot', points: [2, 5, 3, 1], toughness: 0, durability: 7 },
  { id: 'bronze', prefix: 'bronze', material: 'bronze_ingot', points: [2, 5, 4, 2], toughness: 0, durability: 14 },
  { id: 'iron', prefix: 'iron', material: 'iron_ingot', points: [2, 6, 5, 2], toughness: 0, durability: 15 },
  { id: 'ruby', prefix: 'ruby', material: 'ruby', points: [3, 7, 5, 2], toughness: 1, durability: 25 },
  { id: 'diamond', prefix: 'diamond', material: 'diamond', points: [3, 8, 6, 3], toughness: 2, durability: 33 }
]
