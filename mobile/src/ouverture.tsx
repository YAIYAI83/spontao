import { type ReactNode, useEffect, useState } from 'react'
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withSequence, withTiming } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { C, COURBE, F, T } from '@/ui'

/**
 * Le lancement : la feuille porte le nom, le point bleu saute, le marqueur
 * passe dessous, puis la feuille se leve sur l'application. Le premier
 * instant est identique a l'ecran de demarrage natif : aucun saut entre les
 * deux. L'application n'est montee qu'au lever, pour que son entree se voie.
 */
export function Ouverture({ children }: { children: ReactNode }) {
  const { height } = useWindowDimensions()
  const reduit = useReducedMotion()
  const [phase, setPhase] = useState<'nom' | 'lever' | 'fini'>('nom')
  const trait = useSharedValue(0)
  const point = useSharedValue(0)
  const lever = useSharedValue(0)

  useEffect(() => {
    if (reduit) {
      const minuteur = setTimeout(() => setPhase('fini'), 400)
      return () => clearTimeout(minuteur)
    }
    point.set(withDelay(200, withSequence(withTiming(-14, { duration: 200, easing: COURBE }), withTiming(0, { duration: 260, easing: COURBE }))))
    trait.set(withDelay(420, withTiming(1, { duration: T.entree, easing: COURBE })))
    const minuteur = setTimeout(() => {
      setPhase('lever')
      lever.set(withTiming(1, { duration: 560, easing: COURBE }, (termine) => {
        if (termine) scheduleOnRN(setPhase, 'fini')
      }))
    }, 1250)
    return () => clearTimeout(minuteur)
  }, [reduit, point, trait, lever])

  const styleTrait = useAnimatedStyle(() => ({ transform: [{ scaleX: trait.get() }] }))
  const stylePoint = useAnimatedStyle(() => ({ transform: [{ translateY: point.get() }] }))
  const styleFeuille = useAnimatedStyle(() => ({ transform: [{ translateY: -lever.get() * (height + 24) }] }))

  return (
    <View style={{ flex: 1, backgroundColor: C.papier }}>
      {phase === 'nom' ? null : children}
      {phase === 'fini' ? null : (
        <Animated.View accessibilityLabel="Spontao" style={[StyleSheet.absoluteFill, s.feuille, styleFeuille]}>
          <View style={{ flexDirection: 'row' }}>
            <Animated.View style={[s.trait, styleTrait]} />
            <Text style={s.nom}>spontao</Text>
            <Animated.View style={stylePoint}><Text style={[s.nom, { color: C.bleu }]}>•</Text></Animated.View>
          </View>
        </Animated.View>
      )}
    </View>
  )
}

const s = StyleSheet.create({
  feuille: { alignItems: 'center', justifyContent: 'center', backgroundColor: C.papier, borderBottomWidth: 1, borderBottomColor: C.regle, boxShadow: '0 12px 30px rgba(23,23,23,0.18)' },
  nom: { fontFamily: F.titre, fontSize: 56, lineHeight: 68, letterSpacing: -2.5, color: C.encre },
  trait: { position: 'absolute', left: -4, right: 14, bottom: 12, height: 18, backgroundColor: C.marqueur, transformOrigin: 'left center' },
})
