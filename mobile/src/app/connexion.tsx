import * as Linking from 'expo-linking'
import { router } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { useEffect, useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'

import { enAttente } from '@/lib/brouillon'
import { supabase } from '@/lib/supabase'
import { Bouton, C, Carte, Champ, COCHE, Entree, Etat, F, Lien, Page, Surtitre, Texte, Titre, Trace } from '@/ui'

WebBrowser.maybeCompleteAuthSession()

// Un code ne sert qu'une fois : Android peut livrer le meme retour deux fois.
let dernierCode = ''
async function terminer(url: string) {
  const code = Linking.parse(url).queryParams?.code
  if (typeof code !== 'string') return false
  if (code === dernierCode) return true
  dernierCode = code
  const { error } = await supabase.auth.exchangeCodeForSession(code)
  return !error
}

const GOOGLE = [
  ['#4285F4', 'M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z'],
  ['#34A853', 'M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z'],
  ['#FBBC05', 'M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z'],
  ['#EA4335', 'M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z'],
]
const PERMIS = ['Retrouver ton CV et tes critères.', 'Relire chaque entreprise et chaque message.', 'Suivre ce qui a été envoyé.']

export default function Connexion() {
  const [adresse, setAdresse] = useState('')
  const [etat, setEtat] = useState('Le lien part seulement quand tu appuies.')
  const [occupe, setOccupe] = useState(false)
  const retour = Linking.createURL('connexion')
  const lien = Linking.useLinkingURL()
  const dossier = enAttente()

  // Le lien recu par e-mail rouvre l'application avec un code.
  useEffect(() => {
    if (!lien || Platform.OS === 'web' || !Linking.parse(lien).queryParams?.code) return
    terminer(lien).then((ok) => { if (!ok) setEtat('Ce lien n’est plus valable. Demandes-en un autre.') })
  }, [lien])

  async function parEmail() {
    setOccupe(true)
    setEtat('Envoi du lien…')
    const { error } = await supabase.auth.signInWithOtp({ email: adresse.trim(), options: { emailRedirectTo: retour } })
    setOccupe(false)
    setEtat(error ? 'Le lien n’a pas pu être envoyé. Réessaie dans quelques minutes.' : 'Regarde ta boîte : ouvre le lien sur ce téléphone.')
  }

  async function parGoogle() {
    setEtat('Ouverture de Google…')
    const { data, error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: retour, skipBrowserRedirect: Platform.OS !== 'web' } })
    if (error) return setEtat('La connexion Google n’a pas pu démarrer.')
    if (Platform.OS === 'web' || !data.url) return
    const resultat = await WebBrowser.openAuthSessionAsync(data.url, retour)
    if (resultat.type !== 'success') return setEtat('La connexion n’est pas terminée. Tu peux réessayer.')
    setEtat((await terminer(resultat.url)) ? '' : 'La connexion n’a pas abouti. Réessaie.')
  }

  return (
    <Page etat="Accès bêta">
      <Entree style={{ gap: 12 }}>
        <Titre centre>Pas de mot de passe à retenir.</Titre>
        <Texte gris centre style={{ fontSize: 17 }}>{dossier ? 'Connecte-toi pour reprendre ton dossier avant de déposer ton CV. Tes réponses sont gardées.' : 'Entre ton adresse. Tu reçois un lien, valable une seule fois.'}</Texte>
      </Entree>
      <Entree rang={1}>
        <Carte style={{ borderRadius: 24, paddingVertical: 32 }}>
          <Pressable accessibilityRole="button" onPress={parGoogle} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, minHeight: 52, borderRadius: 999, borderWidth: 1, borderColor: C.bordChamp, backgroundColor: pressed ? C.gris5 : C.feuille })}>
            <Svg width={18} height={18} viewBox="0 0 18 18">{GOOGLE.map(([c, d]) => <Path key={c} fill={c} d={d} />)}</Svg>
            <Text style={{ fontFamily: F.fort, fontSize: 16, color: C.encre }}>Continuer avec Google</Text>
          </Pressable>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1, height: 1, backgroundColor: C.bordChoix }} />
            <Texte gris style={{ fontSize: 15 }}>ou reçois un lien par e-mail</Texte>
            <View style={{ flex: 1, height: 1, backgroundColor: C.bordChoix }} />
          </View>
          <Champ libelle="Ton adresse e-mail" value={adresse} onChangeText={setAdresse} placeholder="toi@exemple.fr" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" />
          <Bouton large titre="Recevoir mon lien" onPress={parEmail} inactif={occupe || !/^\S+@\S+\.\S+$/.test(adresse.trim())} />
          <Etat>{etat}</Etat>
        </Carte>
      </Entree>
      <Entree rang={2} style={{ gap: 12, paddingHorizontal: 8 }}>
        <Surtitre>Ce que la connexion te permet</Surtitre>
        {PERMIS.map((p) => (
          <View key={p} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <Trace d={COCHE} boite={18} taille={17} epaisseur={2.4} couleur={C.bleu} />
            <Texte style={{ fontSize: 17, flex: 1 }}>{p}</Texte>
          </View>
        ))}
        <Texte fort>Elle ne donne aucun accès à ta boîte Gmail.</Texte>
        <Lien titre="Retour" onPress={() => (router.canGoBack() ? router.back() : router.replace('/bienvenue'))} />
      </Entree>
    </Page>
  )
}
