/**
 * Survival's goals: a chain of steps for a new player, each one an achievement (achievements/index.ts)
 * with a line on how to do it. The tracker on screen shows the first one not done yet, so there is always
 * a "what next": a first night, then a life of your own, then the end of the story (the Void Wyrm).
 * Every step is looked at against the achievements the player already has, so someone who is far along
 * starts at their own place in the chain.
 */
export type Goal = {
  /** the achievement (FEATS id) that completes it */
  feat: string
  /** what to do */
  text: string
  /** how */
  hint: string
}
export type GoalLayer = { name: string; goals: Goal[] }

export const GOAL_LAYERS: GoalLayer[] = [
  {
    name: 'Your first night',
    goals: [
      { feat: 'first_log', text: 'Take a log from a tree', hint: 'Walk up to a tree and hold the attack button on its trunk' },
      { feat: 'bench', text: 'Make a crafting table', hint: 'Open your inventory and turn logs into planks, then make the table from 4 planks' },
      { feat: 'pickaxe', text: 'Make a pickaxe', hint: 'Put the table down, use it, and make a pickaxe from planks and sticks' },
      { feat: 'torch', text: 'Make a torch', hint: 'Coal and a stick make torches: they keep monsters away from your spot' },
      { feat: 'furnace', text: 'Build a furnace', hint: 'Eight cobblestone from digging stone make a furnace for cooking and smelting' },
      { feat: 'morning', text: 'Sleep through a night', hint: 'Craft a bed, put it down and use it when the sky goes dark' }
    ]
  },
  {
    name: 'Build a life',
    goals: [
      { feat: 'iron', text: 'Smelt an iron ingot', hint: 'Dig iron ore, then burn it in the furnace with some fuel' },
      { feat: 'armour', text: 'Get an iron chestplate', hint: 'Iron armour takes a lot less damage from monsters' },
      { feat: 'bow', text: 'Make a bow', hint: 'Sticks and reeds make a bow; arrows are flint, a stick and a leaf' },
      { feat: 'pet', text: 'Tame a wolf, a cat or a horse', hint: 'Feed a wild one its favourite food until hearts appear' },
      { feat: 'jade', text: 'Earn a piece of jade', hint: 'Trade with townsfolk in a village: they pay in jade' },
      { feat: 'diamond', text: 'Find a diamond', hint: 'Dig deep (below height 16) with an iron pickaxe' },
      { feat: 'diamond_pick', text: 'Make a diamond pickaxe', hint: 'Three diamonds and two sticks' }
    ]
  },
  {
    name: 'The Void Wyrm',
    goals: [
      { feat: 'cinder', text: 'Enter the Cinderlands', hint: 'Craft an Ember Gate (obsidian, glimmer dust, a ruby), set it up and use it' },
      { feat: 'drift', text: 'Reach the Drift', hint: 'Craft a Drift Gate (obsidian, void pearls, glimmer dust) and use it: sky islands wait beyond' },
      { feat: 'wyrm', text: 'Slay the Void Wyrm', hint: 'Bring your best armour, a bow and plenty of food' }
    ]
  },
  {
    // players' asks (2026-12)
    name: 'Sky and fire',
    goals: [
      { feat: 'skylands', text: 'Reach the Skylands', hint: 'Craft a Sky Gate (obsidian, feathers, a diamond) and use it' },
      { feat: 'skymond', text: 'Find skymond', hint: 'The white-blue gem in Skylands rock: an iron pickaxe mines it. A full set glides!' },
      { feat: 'cinderinum', text: 'Find cinderinum', hint: 'Deep in Cinderlands rock: a diamond pickaxe mines it. A full set is fireproof!' }
    ]
  }
]

export type GoalNow = { goal: Goal; layer: string; index: number; of: number; layerIndex: number; layers: number }

/** the first goal not done yet (null: every step of the story is done) */
export const nextGoal = (has: (feat: string) => boolean): GoalNow | null => {
  for (let l = 0; l < GOAL_LAYERS.length; l++) {
    const layer = GOAL_LAYERS[l]
    for (let i = 0; i < layer.goals.length; i++) {
      if (!has(layer.goals[i].feat)) return { goal: layer.goals[i], layer: layer.name, index: i, of: layer.goals.length, layerIndex: l, layers: GOAL_LAYERS.length }
    }
  }
  return null
}
