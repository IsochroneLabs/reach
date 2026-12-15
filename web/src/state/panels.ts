import { createContext, useContext } from 'react'

/**
 * Lets the map and the profile chip open the side panels: the results column (a WG marker, a numbered
 * area), the profile (column, drawer or sheet tab).
 */
export const PanelsContext = createContext<{ showResults: () => void; showProfile: () => void }>({
  showResults: () => {},
  showProfile: () => {},
})

export function usePanels() {
  return useContext(PanelsContext)
}
