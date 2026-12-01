/**
 * World constants shared by the server, the browser and the mesher worker.
 * Block coordinates follow Minecraft: block (x, y, z) fills [x, x+1) x [y, y+1) x [z, z+1).
 */
export const CHUNK = 16
export const HEIGHT = 128
export const SEA_LEVEL = 32
/** cells carved below this y fill with lava */
export const LAVA_LEVEL = 5

export const PLAYER_HEIGHT = 1.8
export const PLAYER_HALF_WIDTH = 0.3
/** camera height above the feet (Java 1.62) */
export const EYE_HEIGHT = 1.62

/** one full day/night cycle in seconds (Java: 20 minutes) */
export const DAY_LENGTH = 1200
