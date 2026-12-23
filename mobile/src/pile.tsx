import { useEffect, useState } from 'react'
import { Linking, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { C, COURBE, F, Surligne, T, Texte, toucher, Trace } from '@/ui'
import { adresseAffichee, identiteEntreprise } from '../../site/src/lib/identite-entreprise.js'

export type Decision = 'kept' | 'removed'
type Pose = 'libre' | 'garde' | 'droite' | 'gauche'
const ECHELLES = [1, 0.96, 0.92, 0.88]
const OPACITES = [1, 0.85, 0.6, 0]

/** Une carte nait une fois : elle avance dans la pile, puis part. */
function CartePile({ ligne, profondeur, pose, attente, trancher }: { ligne: any; profondeur: number; pose: Pose; attente: string; trancher: (d: Decision) => void }) {
  const { width } = useWindowDimensions()
  const reduit = useReducedMotion()
  const largeur = Math.min(width, 560)
  const devant = profondeur === 0
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  const garde = useSharedValue(0)
  const rang = useSharedValue(profondeur)

  useEffect(() => { rang.set(withTiming(profondeur, { duration: reduit ? 0 : T.etat, easing: COURBE })) }, [profondeur, rang, reduit])
  useEffect(() => {
    const reglage = { duration: reduit ? 0 : T.etat, easing: COURBE }
    garde.set(withTiming(pose === 'garde' || pose === 'droite' ? 1 : 0, reglage))
    x.set(withTiming(pose === 'droite' ? largeur * 1.3 : pose === 'gauche' ? -largeur * 1.3 : 0, reglage))
    if (pose === 'libre' || pose === 'garde') y.set(withTiming(0, reglage))
  }, [pose, largeur, garde, x, y, reduit])

  const geste = usePanGesture({
    enabled: devant && pose === 'libre',
    activeOffsetX: [-12, 12],
    failOffsetY: [-14, 14],
    onUpdate: (e) => {
      x.set(e.translationX)
      y.set(e.translationY * 0.2)
    },
    onDeactivate: (e) => {
      const loin = Math.abs(e.translationX) > largeur * 0.3
      const vif = Math.abs(e.velocityX) > 600 && Math.abs(e.translationX) > 40 && e.velocityX * e.translationX > 0
      if (loin || vif) scheduleOnRN(trancher, e.translationX > 0 ? 'kept' : 'removed')
      else {
        x.set(withTiming(0, { duration: T.etat, easing: COURBE }))
        y.set(withTiming(0, { duration: T.etat, easing: COURBE }))
      }
    },
  })

  const style = useAnimatedStyle(() => {
    const r = rang.get()
    const i = Math.min(Math.floor(r), 2)
    const f = r - i
    return {
      opacity: OPACITES[i] + (OPACITES[i + 1] - OPACITES[i]) * f,
      transform: [
        { translateX: x.get() },
        { translateY: y.get() + r * 10 },
        { rotate: `${Math.max(-18, Math.min(18, x.get() * 0.05))}deg` },
        { scale: ECHELLES[i] + (ECHELLES[i + 1] - ECHELLES[i]) * f },
      ],
    }
  })
  const tamponGarder = useAnimatedStyle(() => ({ opacity: Math.max(garde.get(), Math.min(1, Math.max(0, x.get() / (largeur * 0.3)))) }))
  const tamponEcarter = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, -x.get() / (largeur * 0.3))) }))

  const societe = Array.isArray(ligne.companies) ? ligne.companies[0] : ligne.companies
  const identite = identiteEntreprise(ligne, societe)
  const officielle = /^https:\/\//.test(societe?.source_url ?? '')
  return (
    <GestureDetector gesture={geste} touchAction="pan-y" userSelect="none">
      <Animated.View
        accessibilityElementsHidden={!devant}
        importantForAccessibility={devant ? 'auto' : 'no-hide-descendants'}
        aria-hidden={!devant}
        style={[s.carte, !devant && s.fond, { zIndex: 5 - profondeur }, style]}>
        <Animated.View style={[s.tampon, { left: 16, backgroundColor: C.marqueur }, { transform: [{ rotate: '-10deg' }] }, tamponGarder]}><Text style={s.tamponTexte}>Garder</Text></Animated.View>
        <Animated.View style={[s.tampon, { right: 16, backgroundColor: C.feuille }, { transform: [{ rotate: '10deg' }] }, tamponEcarter]}><Text style={s.tamponTexte}>Écarter</Text></Animated.View>
        <Text style={s.rang}>N° {String(ligne.rank).padStart(2, '0')}</Text>
        <Text style={s.nom}>{identite.nom}</Text>
        {identite.activite ? <Text style={s.activite}>{identite.activite}</Text> : null}
        {identite.presentation ? <Texte>{identite.presentation}</Texte> : null}
        {ligne.badge ? <Text style={s.badge}>{ligne.badge}</Text> : null}
        <Texte>{ligne.relevance_reason}</Texte>
        <Texte gris>{adresseAffichee(societe)}</Texte>
        {identite.officiel ? <Texte gris style={{ fontSize: 15 }}>{identite.officiel}</Texte> : null}
        {officielle ? <Pressable accessibilityRole="link" onPress={() => Linking.openURL(societe.source_url)} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}><Text style={{ fontFamily: F.fort, fontSize: 15, color: C.bleu, textDecorationLine: 'underline' }}>Voir la fiche officielle</Text></Pressable> : null}
        {attente ? <View accessibilityLiveRegion="polite" style={{ marginTop: 'auto' }}><Surligne mode="anime" bas={2} hauteur={0.5}><Texte fort>{attente}</Texte></Surligne></View> : null}
      </Animated.View>
    </GestureDetector>
  )
}

/**
 * La pile : trois cartes, le geste ou les deux boutons ronds.
 * garder : attend la reponse du serveur, la carte tamponnee en place.
 * trancher : la carte part tout de suite, la base suit.
 */
export function Pile({ lignes, avecAdresse, garder, trancher }: { lignes: any[]; avecAdresse: boolean; garder: (ligne: any, suivre: (t: string) => void) => Promise<boolean>; trancher: (ligne: any, d: Decision, enregistree: boolean) => void }) {
  const [pose, setPose] = useState<Pose>('libre')
  const [attente, setAttente] = useState('')
  const occupe = pose !== 'libre'

  async function decider(decision: Decision) {
    const ligne = lignes[0]
    if (!ligne || occupe) return
    toucher()
    const enregistree = decision === 'kept' && avecAdresse
    if (enregistree) {
      setPose('garde')
      const partie = await garder(ligne, setAttente)
      setAttente('')
      if (!partie) return setPose('libre')
    }
    setPose(decision === 'kept' ? 'droite' : 'gauche')
    await new Promise((suite) => setTimeout(suite, T.etat))
    trancher(ligne, decision, enregistree)
    setPose('libre')
  }

  return (
    <View style={{ gap: 24 }}>
      <View style={{ paddingBottom: 24 }}>
        {lignes.slice(0, 4).map((ligne, i) => (
          <CartePile key={ligne.id} ligne={ligne} profondeur={i} pose={i ? 'libre' : pose} attente={i ? '' : attente} trancher={decider} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 48 }}>
        <Rond libelle="Écarter" d="M6 6l12 12M18 6L6 18" occupe={occupe} onPress={() => decider('removed')} />
        <Rond plein libelle="Garder" d="M5 12.5l4.5 4.5L19 7.5" occupe={occupe} onPress={() => decider('kept')} />
      </View>
    </View>
  )
}

function Rond({ libelle, d, plein, occupe, onPress }: { libelle: string; d: string; plein?: boolean; occupe: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={libelle} accessibilityState={{ disabled: occupe }} onPress={onPress} style={{ alignItems: 'center', gap: 8 }}>
      {({ pressed }) => (
        <>
          <View style={[s.rond, plein && { backgroundColor: C.bleu, borderColor: C.bleu }, occupe && { opacity: 0.55 }, pressed && { transform: [{ scale: 0.92 }] }]}>
            <Trace d={d} taille={28} epaisseur={2.2} couleur={plein ? C.feuille : C.encre} />
          </View>
          <Text style={{ fontFamily: F.fort, fontSize: 15, color: C.encre }}>{libelle}</Text>
        </>
      )}
    </Pressable>
  )
}

const s = StyleSheet.create({
  carte: { minHeight: 352, gap: 12, padding: 24, borderRadius: 24, borderWidth: 1, borderColor: C.bord, backgroundColor: C.feuille, transformOrigin: 'center bottom', boxShadow: '0 10px 24px -14px rgba(23,23,23,0.35)' },
  fond: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 24, overflow: 'hidden' },
  tampon: { position: 'absolute', top: 16, zIndex: 2, paddingHorizontal: 12, paddingVertical: 4, borderWidth: 3, borderColor: C.encre, borderRadius: 8 },
  tamponTexte: { fontFamily: F.fort, fontSize: 18, letterSpacing: 1.4, textTransform: 'uppercase', color: C.encre },
  rang: { fontFamily: F.fort, fontSize: 15, color: C.bleu },
  nom: { fontFamily: F.titre, fontSize: 28, lineHeight: 31, letterSpacing: -0.6, color: C.encre },
  activite: { fontFamily: F.fort, fontSize: 18, lineHeight: 24, color: C.encre },
  badge: { alignSelf: 'flex-start', fontFamily: F.mono, fontSize: 13, lineHeight: 19, color: C.encre, backgroundColor: C.marqueurClair, paddingHorizontal: 8, paddingVertical: 4 },
  rond: { width: 64, height: 64, borderRadius: 32, borderWidth: 1.5, borderColor: C.encre, backgroundColor: C.feuille, alignItems: 'center', justifyContent: 'center' },
})
