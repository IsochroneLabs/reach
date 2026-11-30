import { parseFilter } from '../logic/listingFilter'
import { localStore } from './localStore'

/** The WG filter and sort (N34), kept in this browser; shared by the list and the map. */
const store = localStore('reach.v1.wgFilter', parseFilter)

export const useWgFilter = store.use
export const setWgFilter = store.set
