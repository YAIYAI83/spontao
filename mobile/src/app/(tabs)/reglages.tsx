import * as WebBrowser from 'expo-web-browser'
import { useCallback, useState } from 'react'
import { Share, View } from 'react-native'

import { BandeauAuto } from '@/bandeau'
import { useAuFocus } from '@/lib/focus'
import { useSession } from '@/lib/session'
import { codeDeFonction, supabase } from '@/lib/supabase'
import { Bouton, C, Carte, Case, Champ, COCHE, Entree, Etat, Lien, Page, SousTitre, Surtitre, Texte, Titre, Trace } from '@/ui'

const SITE = 'https://spontao.example'
// Texte exact de l'accord garde en base (site/src/pages/app/reglages.astro).
const ACCORD_AUTO =
  'J’autorise Spontao à envoyer chaque soir à 18 h, depuis ma boîte Gmail, les candidatures préparées le matin et que je n’ai pas annulées, dans la limite de mon plafond du jour. Je peux mettre en pause à tout moment.'
const NOMS: Record<string, string> = { essentiel: 'Essentiel', pro: 'Pro', premium: 'Premium', mensuel: 'Mensuel', saison: 'Pass Saison', annee: 'Pass Année' }
const ARRETS: Record<string, string> = {
  pause: 'En pause. Rien ne part tant que tu ne le réactives pas.',
  inactif_7_jours: 'Arrêté : tu n’es pas venu depuis sept jours. Rien ne part sans toi.',
  gmail_deconnecte: 'Arrêté : Gmail a été déconnecté.',
  sans_pass: 'Arrêté : ta formule est terminée.',
}
const ERREURS_AUTO: Record<string, string> = {
  consent_required: 'Coche l’accord pour activer le mode automatique.',
  auto_needs_two_manual_batches: 'Valide d’abord deux lots à la main.',
  auto_needs_pass: 'Le mode automatique est réservé aux formules Pro et Premium.',
  gmail_connection_required: 'Connecte ton Gmail d’abord.',
}
const dateLongue = (v: string) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(v))
const adresses = (n: number) => `${n} adresse${n > 1 ? 's' : ''}`
const enCours = (e: any) => Date.parse(e.starts_at) <= Date.now() && Date.parse(e.expires_at) > Date.now()

export default function Reglages() {
  const { session, quitter } = useSession()
  const [droits, setDroits] = useState<any[] | null>(null)
  const [gmail, setGmail] = useState<any>(undefined)
  const [auto, setAuto] = useState<any>(null)
  const [manuels, setManuels] = useState(0)
  const [accord, setAccord] = useState(false)
  const [note, setNote] = useState('')
  const [etatGmail, setEtatGmail] = useState('')
  const [etatAuto, setEtatAuto] = useState('')
  const [etatDonnees, setEtatDonnees] = useState('')
  const [mot, setMot] = useState('')
  const [occupe, setOccupe] = useState(false)

  const charger = useCallback(async () => {
    const [d, g, r, l] = await Promise.all([
      supabase.from('pack_entitlements').select('formule,credits_total,credits_used,starts_at,expires_at'),
      supabase.from('gmail_connections').select('gmail_address,revoked_at').maybeSingle(),
      supabase.from('auto_send_settings').select('actif,consenti_le,raison_arret').maybeSingle(),
      supabase.from('send_batches').select('id', { count: 'exact', head: true }).eq('origine', 'manuel').in('status', ['approved', 'sending', 'completed']),
    ])
    setNote([d, g, r, l].some((x) => x.error) ? 'Une partie de tes réglages n’a pas pu être lue. Vérifie ta connexion.' : '')
    if (!d.error) setDroits(d.data ?? [])
    if (!g.error) setGmail(g.data ?? null)
    setAuto(r.data ?? null)
    setManuels(Math.min(l.count ?? 0, 2))
  }, [])
  useAuFocus(useCallback(() => { charger().catch(() => setNote('Tes réglages n’ont pas pu être chargés. Vérifie ta connexion.')) }, [charger]))

  const actifs = (droits ?? []).filter(enCours)
  const reste = (e: any) => Math.max(e.credits_total - e.credits_used, 0)
  const restants = actifs.reduce((somme, e) => somme + reste(e), 0)
  const connecte = Boolean(gmail && !gmail.revoked_at)
  const pass = actifs.some((e) => ['pro', 'premium', 'saison', 'annee'].includes(e.formule))
  const pret = manuels >= 2 && pass && connecte

  async function agir(poser: (t: string) => void, attente: string, action: () => Promise<string>) {
    setOccupe(true)
    poser(attente)
    try { poser(await action()) } catch { poser('La connexion a été coupée. Réessaie dans un instant.') }
    setOccupe(false)
    charger().catch(() => {})
  }
  const connecter = () => agir(setEtatGmail, 'Ouverture de Google…', async () => {
    const { data, error } = await supabase.functions.invoke('gmail-oauth-start', { body: {} })
    if (error || !data?.authorizationUrl) return 'La connexion à Gmail n’a pas pu démarrer. Réessaie dans un instant.'
    await WebBrowser.openBrowserAsync(data.authorizationUrl)
    return ''
  })
  const deconnecter = () => agir(setEtatGmail, 'Déconnexion…', async () => {
    const { error } = await supabase.functions.invoke('gmail-disconnect', { body: {} })
    if (!error) return 'Gmail est déconnecté.'
    return (await codeDeFonction(error)) === 'gmail_jobs_active'
      ? 'Des envois sont en file ou en cours. Interromps tes lots, attends la fin d’un envoi déjà commencé, puis réessaie.'
      : 'Gmail n’a pas pu être déconnecté. Réessaie dans un instant.'
  })
  const activer = () => agir(setEtatAuto, 'Activation…', async () => {
    const { error } = await supabase.rpc('enable_auto_send', { _accord: accord })
    return error ? ERREURS_AUTO[error.message] || 'Le mode automatique n’a pas pu être activé. Réessaie dans un instant.' : 'Mode automatique activé. Demain matin, ton premier lot sera prêt.'
  })
  const pause = () => agir(setEtatAuto, 'Mise en pause…', async () => {
    const { error } = await supabase.rpc('pause_auto_send')
    return error ? 'La pause n’a pas pu être enregistrée. Réessaie dans un instant.' : 'En pause. Le lot de ce soir est annulé.'
  })
  const exporter = () => agir(setEtatDonnees, 'Préparation du fichier…', async () => {
    const { data, error } = await supabase.rpc('export_my_data')
    if (error || !data) return 'L’export n’a pas abouti. Réessaie dans quelques instants.'
    await Share.share({ title: 'Mes données Spontao', message: JSON.stringify(data, null, 2) })
    return 'Export prêt.'
  })

  // Meme ordre que le site : paiements, controle, fichiers CV, puis le compte.
  const supprimer = () => agir(setEtatDonnees, 'Vérification avant suppression…', async () => {
    setMot('')
    const paiement = await supabase.functions.invoke('stripe-cancel-open-checkouts', { body: {} })
    if (paiement.error) return 'La vérification des paiements a échoué. Rien n’a été effacé.'
    const controle = await supabase.rpc('check_my_account_deletion')
    if (controle.error) {
      const refus = String(controle.error.message || '').trim()
      return controle.error.code === '55006' && refus ? `${refus.charAt(0).toUpperCase() + refus.slice(1)}. Rien n’a été effacé.` : 'La vérification avant suppression a échoué. Rien n’a été effacé.'
    }
    const liste = await supabase.rpc('list_my_cv_paths')
    if (liste.error || !Array.isArray(liste.data)) return 'La liste des CV est indisponible. Rien n’a été effacé.'
    for (let i = 0; i < liste.data.length; i += 100) {
      const retrait = await supabase.storage.from('cvs').remove(liste.data.slice(i, i + 100))
      if (retrait.error) return 'La suppression des CV a échoué. Le compte est conservé.'
    }
    const { error } = await supabase.rpc('delete_my_account')
    if (error) return 'Le compte n’a pas pu être supprimé.'
    await supabase.auth.signOut({ scope: 'local' })
    return ''
  })

  const conditions: [boolean, string][] = [[manuels >= 2, `Deux lots validés à la main (${manuels}/2)`], [pass, 'Une formule Pro ou Premium en cours'], [connecte, 'Gmail connecté']]
  return (
    <Page haut={<BandeauAuto />}>
      <Entree><Titre>Réglages</Titre></Entree>
      <Etat>{note}</Etat>
      <Entree rang={1}>
        <Carte>
          <Surtitre>Ma formule</Surtitre>
          <SousTitre taille={28}>{droits ? `${adresses(restants)} restante${restants > 1 ? 's' : ''}` : '…'}</SousTitre>
          {actifs.map((e, i) => (
            <Texte key={i} gris>{e.formule === 'gratuit'
              ? reste(e) ? `Offre gratuite : ${adresses(reste(e))}, sans date limite.` : `Offre gratuite : tes ${adresses(e.credits_total)} gratuites sont utilisées.`
              : `${NOMS[e.formule] || 'Adresses accordées'} : ${adresses(reste(e))} jusqu’au ${dateLongue(e.expires_at)}.`}</Texte>
          ))}
          {droits && !actifs.length ? <Texte gris>Aucune adresse disponible pour le moment.</Texte> : null}
        </Carte>
      </Entree>
      <Entree rang={2}>
        <Carte>
          <Surtitre>Gmail</Surtitre>
          {gmail !== undefined ? <Texte fort>{connecte ? `Connecté : ${gmail.gmail_address}` : gmail ? 'Déconnexion Gmail incomplète. Termine-la avant de reconnecter ton compte.' : 'Gmail n’est pas connecté.'}</Texte> : null}
          <Texte>Tes candidatures partent de ta propre adresse. Spontao demande la seule permission d’envoyer : il ne lit jamais ta boîte.</Texte>
          {gmail === undefined ? null : gmail ? <Bouton contour titre="Déconnecter Gmail" onPress={deconnecter} inactif={occupe} /> : <Bouton titre="Connecter mon Gmail" onPress={connecter} inactif={occupe} />}
          <Etat>{etatGmail}</Etat>
        </Carte>
      </Entree>
      <Entree rang={3}>
        <Carte>
          <Surtitre>Mode automatique</Surtitre>
          <Texte>{auto?.actif ? `Actif depuis le ${dateLongue(auto.consenti_le)}. Ton lot du jour part à 18 h, sauf si tu l’annules.` : ARRETS[auto?.raison_arret] || 'Chaque matin, Spontao prépare ton lot du jour. Tu le vois toute la journée, tu peux l’annuler, et il part à 18 h.'}</Texte>
          <View style={{ gap: 8 }}>
            {conditions.map(([ok, texte]) => (
              <View key={texte} accessible accessibilityLabel={`${texte}, ${ok ? 'rempli' : 'à faire'}`} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: ok ? 0 : 1.5, borderColor: C.bordChamp, backgroundColor: ok ? C.bleu : 'transparent', alignItems: 'center', justifyContent: 'center' }}>{ok ? <Trace d={COCHE} boite={18} taille={12} epaisseur={3} couleur={C.feuille} /> : null}</View>
                <Texte gris={!ok} style={{ flex: 1 }}>{texte}</Texte>
              </View>
            ))}
          </View>
          {!auto?.actif && pret ? <><Case coche={accord} onPress={() => setAccord(!accord)}>{ACCORD_AUTO}</Case><Bouton large titre="Activer le mode automatique" onPress={activer} inactif={occupe || !accord} /></> : null}
          {auto?.actif ? <Bouton contour titre="Mettre en pause" onPress={pause} inactif={occupe} /> : null}
          <Etat>{etatAuto}</Etat>
        </Carte>
      </Entree>
      <Entree rang={4}>
        <Carte>
          <Surtitre>Mon compte</Surtitre>
          <Texte>{session?.user.email}</Texte>
          <Bouton contour titre="Se déconnecter" onPress={quitter} />
          <Lien titre="Confidentialité" onPress={() => WebBrowser.openBrowserAsync(`${SITE}/confidentialite`)} />
        </Carte>
      </Entree>
      <Entree rang={5}>
        <Carte>
          <Surtitre>Mes données</Surtitre>
          <Texte>Récupère tout ce que Spontao garde sur toi, ou supprime ton compte et ton CV.</Texte>
          <Bouton contour titre="Exporter mes données" onPress={exporter} inactif={occupe} />
          <View style={{ height: 1, backgroundColor: C.bord }} />
          <Texte>La suppression efface ton CV, tes recherches et ton compte. C’est définitif.</Texte>
          <Champ libelle="Écris SUPPRIMER pour confirmer" value={mot} onChangeText={setMot} autoCapitalize="characters" autoCorrect={false} />
          <Bouton danger titre="Supprimer mon compte" inactif={occupe || mot.trim() !== 'SUPPRIMER'} onPress={supprimer} />
          <Etat>{etatDonnees}</Etat>
        </Carte>
      </Entree>
    </Page>
  )
}
