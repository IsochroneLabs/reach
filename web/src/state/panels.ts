import { createContext, useContext } from 'react'

/** Lets the map open the results column, e.g. when a WG marker is clicked (N33). */
export const PanelsContext = createContext<{ showResults: () => void }>({ showResults: () => {} })

export function usePanels() {
  return useContext(PanelsContext)
}
