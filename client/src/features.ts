/**
 * Features that are built but not out yet.
 *
 * One Block is finished and tested, but held back for now (the user, 2026-12-07: "Soon" until they
 * say so): the title's card says Soon and nothing in the menus opens it. A dev build opened with
 * ?oneblock shows it as it will be (the tests and the perftest start it straight from code:
 * ui.chooseMode('oneblock')). To release it: make this true.
 */
export const ONEBLOCK_OPEN = import.meta.env.DEV && new URLSearchParams(location.search).has('oneblock')
