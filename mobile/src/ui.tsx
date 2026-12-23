import * as Haptics from 'expo-haptics'
import { type ReactNode, useEffect, useState } from 'react'
import { Platform, Pressable, ScrollView, type StyleProp, StyleSheet, Text, TextInput, type TextInputProps, type TextStyle, View, type ViewStyle } from 'react-native'
import Animated, { Easing, FadeInDown, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated'
import { SafeAreaView } from 'react-native-safe-area-context'
import Svg, { Path } from 'react-native-svg'

import { useSession } from '@/lib/session'

// Les jetons du site (site/src/styles/jetons.css). Les melanges color-mix y
// sont calcules une fois pour toutes : React Native ne les connait pas.
export const C = {
  papier: '#f3eedf',
  feuille: '#fffdf7',
  encre: '#171717',
  encre2: '#5b564d',
  bleu: '#2448ff',
  marqueur: '#d8ff45',
  regle: '#817a6c',
  danger: '#b3261e',
  bord: 'rgba(23,23,23,0.14)',
  bordChoix: 'rgba(23,23,23,0.18)',
  bordChamp: 'rgba(23,23,23,0.28)',
  piste: 'rgba(23,23,23,0.10)',
  gris5: '#f3f1ec',
  gris8: '#ecebe5',
  bleu8: '#edeff8',
  bleu12: '#e5e7f8',
  marqueurClair: '#eafe95',
}
export const F = {
  titre: 'Newsreader_600SemiBold',
  texte: 'IBMPlexSans_400Regular',
  fort: 'IBMPlexSans_600SemiBold',
  mono: 'IBMPlexMono_500Medium',
}
export const T = { reaction: 130, etat: 280, entree: 620, cascade: 60 }
export const COURBE = Easing.bezier(0.22, 0.68, 0.28, 1)

export const toucher = () => {
  if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {})
}

/** Un bloc qui entre : il monte et apparait, en cascade selon son rang. */
export function Entree({ rang = 0, children, style }: { rang?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <Animated.View style={style} entering={FadeInDown.duration(T.entree).delay(rang * T.cascade).easing(COURBE)}>
      {children}
    </Animated.View>
  )
}

export function Logo({ taille = 24 }: { taille?: number }) {
  return (
    <Text accessibilityLabel="Spontao" style={{ fontFamily: F.titre, fontSize: taille, letterSpacing: -0.045 * taille, color: C.encre }}>
      spontao<Text style={{ color: C.bleu }}>•</Text>
    </Text>
  )
}

export function Trace({ d, taille = 24, epaisseur = 1.7, couleur = C.encre, boite = 24 }: { d: string; taille?: number; epaisseur?: number; couleur?: string; boite?: number }) {
  return (
    <Svg width={taille} height={taille} viewBox={`0 0 ${boite} ${boite}`}>
      <Path d={d} fill="none" stroke={couleur} strokeWidth={epaisseur} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  )
}
export const FLECHE = 'M4 10 H15.5 M10.5 5 L15.5 10 L10.5 15'
export const COCHE = 'M2.5 9.5 L7 14 L15.5 3.5'

function Barre({ etat }: { etat: string }) {
  const { session, quitter, demo } = useSession()
  return (
    <View style={s.barre}>
      <View style={{ flex: 1 }}><Logo /></View>
      <Text style={[s.barreEtat, demo && s.barreDemo]}>{demo ? 'Données fictives' : etat}</Text>
      {session ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Déconnexion" onPress={quitter} style={({ pressed }) => [s.deconnexion, pressed && { backgroundColor: C.gris8 }]}>
          <Trace taille={20} couleur={C.encre2} d="M15 3.5H6.5a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1H15M18.5 12H10M18.5 12l-3-3M18.5 12l-3 3" />
        </Pressable>
      ) : null}
    </View>
  )
}

export function Page({ children, etat = 'Ton espace', haut }: { children: ReactNode; etat?: string; haut?: ReactNode }) {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.papier }} edges={['top', 'left', 'right']}>
      <Barre etat={etat} />
      {haut}
      <ScrollView contentContainerStyle={s.contenu} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets showsVerticalScrollIndicator={false}>
        {children}
      </ScrollView>
    </SafeAreaView>
  )
}

export function Titre({ children, grand, centre }: { children: ReactNode; grand?: boolean; centre?: boolean }) {
  return <Text accessibilityRole="header" style={[s.titre, grand && { fontSize: 40, lineHeight: 42, letterSpacing: -1.6 }, centre && { textAlign: 'center' }]}>{children}</Text>
}
export const SousTitre = ({ children, taille = 22 }: { children: ReactNode; taille?: number }) => (
  <Text accessibilityRole="header" style={{ fontFamily: F.titre, fontSize: taille, lineHeight: taille * 1.15, letterSpacing: -0.02 * taille, color: C.encre }}>{children}</Text>
)
export const Surtitre = ({ children }: { children: ReactNode }) => <Text style={s.surtitre}>{children}</Text>
export const Texte = ({ children, gris, fort, centre, style }: { children: ReactNode; gris?: boolean; fort?: boolean; centre?: boolean; style?: StyleProp<TextStyle> }) => (
  <Text style={[s.texte, gris && { color: C.encre2 }, fort && { fontFamily: F.fort }, centre && { textAlign: 'center' }, style]}>{children}</Text>
)
/** Un etat annonce aux lecteurs d'ecran ; vide, il disparait. */
export const Etat = ({ children }: { children: string }) => (children ? <Text accessibilityLiveRegion="polite" style={[s.texte, { color: C.encre2 }]}>{children}</Text> : null)

export const Carte = ({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) => <View style={[s.carte, style]}>{children}</View>

export function Bouton({ titre, onPress, contour, danger, large, inactif, icone }: { titre: string; onPress: () => void; contour?: boolean; danger?: boolean; large?: boolean; inactif?: boolean; icone?: ReactNode }) {
  const couleur = danger ? C.danger : contour ? C.bleu : C.feuille
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(inactif) }}
      disabled={inactif}
      onPress={() => { toucher(); onPress() }}
      style={({ pressed }) => [
        s.bouton,
        (contour || danger) && { backgroundColor: 'transparent' },
        danger && { borderColor: C.danger },
        large && { alignSelf: 'stretch', minHeight: 52 },
        inactif && { opacity: 0.55 },
        pressed && { transform: [{ scale: 0.97 }] },
        pressed && !contour && !danger && { backgroundColor: '#223fdf' },
        pressed && (contour || danger) && { backgroundColor: C.gris8 },
      ]}>
      {icone}
      <Text style={{ fontFamily: F.fort, fontSize: 16, color: couleur, textAlign: 'center', flexShrink: 1 }}>{titre}</Text>
    </Pressable>
  )
}

export function Lien({ titre, onPress, centre }: { titre: string; onPress: () => void; centre?: boolean }) {
  return (
    <Pressable accessibilityRole="link" onPress={onPress} style={{ minHeight: 44, justifyContent: 'center', alignSelf: centre ? 'center' : 'flex-start' }}>
      <Text style={{ fontFamily: F.fort, fontSize: 16, color: C.bleu, textDecorationLine: 'underline', textAlign: centre ? 'center' : 'left' }}>{titre}</Text>
    </Pressable>
  )
}

export function Champ({ libelle, aide, style, ...props }: TextInputProps & { libelle: string; aide?: string }) {
  const [actif, setActif] = useState(false)
  return (
    <View style={{ gap: 8 }}>
      {libelle ? <Text style={s.libelle}>{libelle}</Text> : null}
      <TextInput
        accessibilityLabel={libelle || props.accessibilityLabel}
        placeholderTextColor="#767066"
        {...props}
        onFocus={(e) => { setActif(true); props.onFocus?.(e) }}
        onBlur={(e) => { setActif(false); props.onBlur?.(e) }}
        style={[s.champ, props.multiline && { minHeight: 110, textAlignVertical: 'top', lineHeight: 23 }, actif && { borderColor: C.bleu, boxShadow: `0 0 0 2px ${C.bleu}` }, style]}
      />
      {aide ? <Text style={[s.texte, { fontSize: 15, color: C.encre2 }]}>{aide}</Text> : null}
    </View>
  )
}

/** Les choix ronds : bord bleu double et fond bleute une fois coches. */
export function Pastilles({ options, valeurs, onToggle, max, unique }: { options: { id: string; libelle: string }[]; valeurs: string[]; onToggle: (id: string) => void; max?: number; unique?: boolean }) {
  const plein = Boolean(max && valeurs.length >= max)
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map((o) => {
        const actif = valeurs.includes(o.id)
        const bloque = plein && !actif
        return (
          <Pressable
            key={o.id}
            accessibilityRole={unique ? 'radio' : 'checkbox'}
            accessibilityState={{ checked: actif, disabled: bloque }}
            aria-checked={actif}
            disabled={bloque}
            onPress={() => { toucher(); onToggle(o.id) }}
            style={({ pressed }) => [s.pastille, actif && s.choisi, actif && { paddingHorizontal: 15 }, bloque && { opacity: 0.45 }, pressed && { transform: [{ scale: 0.97 }] }]}>
            <Text style={{ fontFamily: F.texte, fontSize: 16, color: C.encre, flexShrink: 1 }}>{o.libelle}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

/** Un grand choix unique, en carte. */
export function Option({ libelle, detail, actif, onPress, court }: { libelle: string; detail?: string; actif: boolean; onPress: () => void; court?: boolean }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: actif }}
      aria-checked={actif}
      onPress={() => { toucher(); onPress() }}
      style={({ pressed }) => [s.option, court && { minHeight: 56 }, actif && s.choisi, actif && { paddingHorizontal: 23 }, pressed && { transform: [{ scale: 0.98 }] }]}>
      <Text style={{ fontFamily: F.fort, fontSize: 17, color: C.encre }}>{libelle}</Text>
      {detail ? <Text style={{ fontFamily: F.texte, fontSize: 16, color: C.encre2 }}>{detail}</Text> : null}
    </Pressable>
  )
}

export function Case({ coche, onPress, children }: { coche: boolean; onPress: () => void; children: string }) {
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: coche }} aria-checked={coche} onPress={() => { toucher(); onPress() }} style={{ flexDirection: 'row', gap: 12, minHeight: 44, alignItems: 'flex-start', paddingVertical: 8 }}>
      <View style={[s.case, coche && { backgroundColor: C.bleu, borderColor: C.bleu }]}>
        {coche ? <Trace d={COCHE} boite={18} taille={13} epaisseur={3} couleur={C.feuille} /> : null}
      </View>
      <Text style={[s.texte, { flex: 1 }]}>{children}</Text>
    </Pressable>
  )
}

const TEINTES = { neutre: [C.gris8, C.encre], bleue: [C.bleu12, C.bleu], pleine: [C.bleu, C.feuille], marque: [C.marqueur, C.encre] } as const
export function Statut({ children, teinte = 'neutre' }: { children: string; teinte?: keyof typeof TEINTES }) {
  const [fond, encre] = TEINTES[teinte]
  return (
    <View style={{ backgroundColor: fond, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 3, alignSelf: 'flex-start' }}>
      <Text style={{ fontFamily: F.fort, fontSize: 15, color: encre }}>{children}</Text>
    </View>
  )
}

/** La jauge bleue, remplie a la proportion reelle. */
export function Jauge({ part, hauteur = 8, depart = 0 }: { part: number; hauteur?: number; depart?: number }) {
  const v = useSharedValue(depart)
  useEffect(() => { v.set(withTiming(part, { duration: T.entree, easing: COURBE })) }, [part, v])
  const style = useAnimatedStyle(() => ({ width: `${v.get() * 100}%` }))
  return (
    <View style={{ height: hauteur, borderRadius: 999, backgroundColor: C.piste, overflow: 'hidden' }}>
      <Animated.View style={[{ height: '100%', borderRadius: 999, backgroundColor: C.bleu }, style]} />
    </View>
  )
}

/**
 * Le geste signature du site : une bande de marqueur sous une ligne.
 * arrivee : elle se trace une fois. anime : elle passe et repasse pendant un
 * travail. pose : elle est la. Mouvement reduit : toujours posee.
 */
export function Surligne({ children, mode = 'arrivee', delai = 350, bas = 4, hauteur = 0.32, taille = 17 }: { children: ReactNode; mode?: 'arrivee' | 'anime' | 'pose' | 'aucun'; delai?: number; bas?: number; hauteur?: number; taille?: number }) {
  const reduit = useReducedMotion()
  const [large, setLarge] = useState(0)
  const x = useSharedValue(-1.01)
  useEffect(() => {
    if (reduit || mode === 'pose') x.set(0)
    else if (mode === 'arrivee') {
      x.set(-1.01)
      x.set(withDelay(delai, withTiming(0, { duration: T.entree, easing: COURBE })))
    } else if (mode === 'anime') {
      x.set(-1.01)
      x.set(withRepeat(withSequence(
        withTiming(0, { duration: 1300, easing: COURBE }),
        withDelay(740, withTiming(1.01, { duration: 1300, easing: COURBE })),
        withDelay(370, withTiming(-1.01, { duration: 0 })),
      ), -1))
    }
  }, [mode, reduit, delai, x])
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() * large }] }))
  return (
    <View style={{ alignSelf: 'flex-start', overflow: 'hidden', paddingHorizontal: 2, maxWidth: '100%' }} onLayout={(e) => setLarge(e.nativeEvent.layout.width)}>
      {mode !== 'aucun' && large ? <Animated.View style={[{ position: 'absolute', left: 0, right: 0, bottom: bas, height: taille * hauteur, backgroundColor: C.marqueur }, style]} /> : null}
      {children}
    </View>
  )
}

const s = StyleSheet.create({
  contenu: { paddingHorizontal: 24, paddingTop: 32, paddingBottom: 56, gap: 24, width: '100%', maxWidth: 560, alignSelf: 'center', flexGrow: 1 },
  barre: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 24, minHeight: 60, borderBottomWidth: 1, borderBottomColor: C.regle, backgroundColor: C.papier },
  barreEtat: { fontFamily: F.fort, fontSize: 14, letterSpacing: 0.84, textTransform: 'uppercase', color: C.bleu },
  barreDemo: { fontSize: 12, backgroundColor: C.marqueur, color: C.encre, paddingHorizontal: 6, paddingVertical: 2 },
  deconnexion: { width: 44, height: 44, borderRadius: 999, borderWidth: 1, borderColor: 'rgba(23,23,23,0.2)', alignItems: 'center', justifyContent: 'center' },
  titre: { fontFamily: F.titre, fontSize: 36, lineHeight: 38, letterSpacing: -1.4, color: C.encre },
  surtitre: { fontFamily: F.fort, fontSize: 15, letterSpacing: 0.7, textTransform: 'uppercase', color: C.encre2 },
  texte: { fontFamily: F.texte, fontSize: 16, lineHeight: 24, color: C.encre },
  libelle: { fontFamily: F.fort, fontSize: 16, color: C.encre },
  carte: { backgroundColor: C.feuille, borderColor: C.bord, borderWidth: 1, borderRadius: 20, paddingVertical: 24, paddingHorizontal: 24, gap: 16 },
  bouton: { flexDirection: 'row', gap: 12, alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'center', minHeight: 48, paddingHorizontal: 24, paddingVertical: 10, borderRadius: 999, borderWidth: 1, borderColor: C.bleu, backgroundColor: C.bleu },
  champ: { minHeight: 50, backgroundColor: C.feuille, borderColor: C.bordChamp, borderWidth: 1, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16, fontFamily: F.texte, fontSize: 16, color: C.encre, outlineStyle: 'none' as any },
  pastille: { minHeight: 44, justifyContent: 'center', paddingVertical: 8, paddingHorizontal: 16, borderWidth: 1, borderColor: C.bordChoix, borderRadius: 999, backgroundColor: C.feuille, maxWidth: '100%' },
  choisi: { borderWidth: 2, borderColor: C.bleu, backgroundColor: C.bleu8 },
  option: { flexGrow: 1, minHeight: 68, justifyContent: 'center', gap: 2, paddingVertical: 12, paddingHorizontal: 24, borderWidth: 1, borderColor: C.bordChoix, borderRadius: 16, backgroundColor: C.feuille },
  case: { width: 22, height: 22, marginTop: 1, borderRadius: 5, borderWidth: 2, borderColor: C.bordChamp, backgroundColor: C.feuille, alignItems: 'center', justifyContent: 'center' },
})
