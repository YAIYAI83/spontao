import { useIsFocused } from 'expo-router'
import { useEffect } from 'react'

/**
 * Comme useFocusEffect, mais fiable quand un garde remplace l'ecran a la
 * connexion : l'evenement « focus » n'y est pas emis, et l'accueil restait
 * sur son chargement. action doit etre stable (useCallback).
 */
export function useAuFocus(action: () => void | (() => void)) {
  const visible = useIsFocused()
  useEffect(() => (visible ? action() : undefined), [visible, action])
}
