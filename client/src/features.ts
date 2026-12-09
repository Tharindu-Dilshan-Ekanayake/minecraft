/**
 * Features that can be held back: built, but kept out of the menus until they are released.
 *
 * One Block: released (the user, 2026-12-08: "remove the Soon"); the title's card says New!. It was
 * held back as "Soon" from 2026-12-07 (the card only shook, nothing in the menus opened it). To hold
 * it back again: `import.meta.env.DEV && new URLSearchParams(location.search).has('oneblock')` (a dev
 * build opened with ?oneblock shows it; the tests start it from code: ui.chooseMode('oneblock')).
 */
export const ONEBLOCK_OPEN: boolean = true

/**
 * One Block single player: off. One Block is played online only (the user, 2026-12-08): on the title its
 * one button is Quick Join, to the player's own island in a shared world; My World has no One Block.
 * The single player code stays (the tests and screenshots start it from code: ui.chooseMode('oneblock'),
 * then ui.createWorld).
 */
export const ONEBLOCK_SP: boolean = false
