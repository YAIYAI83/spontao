import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'

import { useSession } from '@/lib/session'
import { C, COCHE, COURBE, Entree, F, FLECHE, Lien, Page, Surligne, T, Texte, toucher, Trace } from '@/ui'

// L'accroche du site (Accroche.astro) : le mot tourne, le marqueur passe.
const MOTS = ['alternance', 'stage', 'CDD', 'CDI']
const TAILLE = 46
const LIGNE = 52
const titre = { fontFamily: F.titre, fontSize: TAILLE, lineHeight: LIGNE, letterSpacing: -2, color: C.encre } as const

function Mot({ mot, place, mesurer }: { mot: string; place: number; mesurer: (l: number) => void }) {
  const y = useSharedValue(place)
  useEffect(() => {
    // Une fois sorti par le haut, le mot redescend sans se montrer.
    y.set(place === 1 ? 1 : withTiming(place, { duration: T.entree, easing: COURBE }))
  }, [place, y])
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: y.get() * LIGNE * 1.1 }], opacity: 1 - Math.min(Math.abs(y.get()), 1) }))
  return (
    <Animated.View style={[{ position: 'absolute', left: 0, top: 0 }, style]} onLayout={(e) => mesurer(e.nativeEvent.layout.width)}>
      <Text numberOfLines={1} style={[titre, { color: C.bleu, paddingRight: 4 }]}>{mot}</Text>
    </Animated.View>
  )
}

function MotTournant() {
  const reduit = useReducedMotion()
  const [actif, setActif] = useState(0)
  const [largeurs, setLargeurs] = useState<number[]>([])
  const large = useSharedValue(220)
  useEffect(() => {
    if (reduit) return
    const minuteur = setInterval(() => setActif((a) => (a + 1) % MOTS.length), 2600)
    return () => clearInterval(minuteur)
  }, [reduit])
  const cible = largeurs[actif]
  useEffect(() => { if (cible) large.set(withTiming(cible, { duration: T.etat, easing: COURBE })) }, [cible, large])
  const style = useAnimatedStyle(() => ({ width: large.get() }))
  const precedent = (actif + MOTS.length - 1) % MOTS.length
  return (
    <Animated.View style={[{ height: LIGNE + 6, overflow: 'hidden' }, style]}>
      <View style={{ width: 400 }}>
        {MOTS.map((mot, i) => (
          <Mot key={mot} mot={mot} place={i === actif ? 0 : i === precedent ? -1 : 1} mesurer={(l) => setLargeurs((avant) => (avant[i] === l ? avant : Object.assign([...avant], { [i]: l })))} />
        ))}
      </View>
    </Animated.View>
  )
}

const RASSURANCES = ['Envoyé depuis ton Gmail', 'Tu valides, ou l’automatique']

export default function Bienvenue() {
  const { visiter } = useSession()
  return (
    <Page etat="Accès bêta">
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 24 }}>
        <Entree><Text style={{ fontFamily: F.mono, fontSize: 15, color: C.bleu }}>Alternance · Stage · CDD · CDI</Text></Entree>
        <Entree rang={1}>
          <View accessible accessibilityRole="header" accessibilityLabel="Ton alternance, ton stage, ton CDD ou ton CDI ne se limite pas aux offres publiées." style={{ alignItems: 'center' }}>
            <View style={{ flexDirection: 'row' }}><Text style={titre}>Ton </Text><MotTournant /></View>
            <Text style={[titre, { textAlign: 'center' }]}>ne se limite{'\n'}pas aux</Text>
            <Surligne taille={TAILLE} bas={7} delai={700}><Text style={titre}>offres publiées.</Text></Surligne>
          </View>
        </Entree>
        <Entree rang={2}><Texte centre style={{ fontSize: 17, lineHeight: 26 }}>Trouve des entreprises à contacter, prépare tes candidatures et garde la main sur chaque envoi.</Texte></Entree>
        <Entree rang={3} style={{ alignSelf: 'stretch', gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Commencer, sept questions"
            onPress={() => { toucher(); router.push('/dossier') }}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingLeft: 28, paddingRight: 8, borderRadius: 999, backgroundColor: C.bleu, boxShadow: '0 14px 26px -12px rgba(36,72,255,0.6)', transform: [{ scale: pressed ? 0.98 : 1 }] })}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontFamily: F.fort, fontSize: 18, color: C.feuille }}>Commencer</Text>
              <Text style={{ fontFamily: F.texte, fontSize: 15, color: C.feuille }}>sept questions, une à la fois</Text>
            </View>
            <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: C.feuille, alignItems: 'center', justifyContent: 'center' }}><Trace d={FLECHE} boite={20} taille={20} epaisseur={2.2} couleur={C.bleu} /></View>
          </Pressable>
          <Lien centre titre="J’ai déjà un compte" onPress={() => router.push('/connexion')} />
        </Entree>
        <Entree rang={4} style={{ gap: 8 }}>
          {RASSURANCES.map((r) => (
            <View key={r} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Trace d={COCHE} boite={18} taille={16} epaisseur={2.25} couleur={C.bleu} />
              <Text style={{ fontFamily: F.mono, fontSize: 14, color: C.encre }}>{r}</Text>
            </View>
          ))}
        </Entree>
        {__DEV__ ? <Lien centre titre="Visiter avec des données fictives" onPress={visiter} /> : null}
      </View>
    </Page>
  )
}
