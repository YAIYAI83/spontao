import type { Session } from '@supabase/supabase-js'
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react'

import { brancherClient, supabase } from './supabase'

type Etat = { session: Session | null; pret: boolean; demo: boolean; visiter: () => void; quitter: () => void }
const Contexte = createContext<Etat>({ session: null, pret: false, demo: false, visiter: () => {}, quitter: () => {} })

export function FournisseurSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [pret, setPret] = useState(false)
  const [demo, setDemo] = useState(false)
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setPret(true) })
    const { data } = supabase.auth.onAuthStateChange((_, s) => { setSession(s); setPret(true) })
    return () => data.subscription.unsubscribe()
  }, [])

  // La visite fictive n'existe qu'en developpement : le require disparait de
  // l'application construite.
  const visiter = () => {
    if (__DEV__) {
      const { clientFictif, sessionFictive } = require('./demo')
      brancherClient(clientFictif())
      setDemo(true)
      setSession(sessionFictive)
    }
  }
  const quitter = () => {
    if (!demo) return void supabase.auth.signOut()
    brancherClient(null)
    setDemo(false)
    setSession(null)
  }
  return <Contexte.Provider value={{ session, pret, demo, visiter, quitter }}>{children}</Contexte.Provider>
}

export const useSession = () => useContext(Contexte)
