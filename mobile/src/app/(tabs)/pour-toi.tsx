import { router, useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Linking, Text, View } from 'react-native'

import { BandeauAuto } from '@/bandeau'
import { type Actions, Fiche, Lots } from '@/fiches'
import { texteSansReponse } from '@/lib/adresses'
import { useAuFocus } from '@/lib/focus'
import { codeDeFonction, envoyable, messageErreur, obtenirAdresse, supabase, un } from '@/lib/supabase'
import { type Decision, Pile } from '@/pile'
import { Bouton, C, Carte, Entree, Etat, F, Jauge, Lien, Page, SousTitre, Surligne, Surtitre, Texte, Titre } from '@/ui'
import { nomAffiche } from '../../../../site/src/lib/identite-entreprise.js'
import { delaiSuiviLots, heure, messageApresRelance, messageApresValidation, messageDejaEcrit, messageRelance } from '../../../../site/src/lib/lots-ecran.js'
import { codeDeLaCommune, liensOffres } from '../../../../site/src/lib/liens-offres.js'
import * as P from '../../../../site/src/lib/preparation-ecran.js'

// Meme decoupage que site/src/pages/app/recherche.astro : les textes, l'ordre
// de la pile et l'etat du panneau viennent des memes fichiers.
const GROUPES: [string, string][] = [
  ['trouvees', 'Adresse trouvée'],
  ['a_chercher', 'Adresse à chercher'],
  ['portails', 'Recrute par son site carrières'],
  ['sans', 'Sans adresse trouvée'],
  ['ecartees', 'Écartées'],
]
function groupeDe(l: any) {
  if (l.decision !== 'kept') return 'ecartees'
  if (envoyable(un(l.contacts))) return 'trouvees'
  if (l.portail_url) return 'portails'
  return l.sans_adresse_le ? 'sans' : 'a_chercher'
}
type Donnees = { recherche: any; lignes: any[]; preparation: any; elements: Map<string, any>; illisible: boolean; lots: any[] }
const abandonnee = (r: any) => r?.status === 'running' && !(Date.parse(r.started_at) >= Date.now() - 10 * 60 * 1000)

async function lire(): Promise<Donnees | null> {
  const recherches = await supabase.from('searches').select('id,status,started_at,candidate_profiles(contract,target_role,target_roles,city,radius_km,nationwide)').order('created_at', { ascending: false }).limit(1)
  if (recherches.error) return null
  const recherche: any = recherches.data?.[0] ?? null
  if (!recherche) return { recherche: null, lignes: [], preparation: null, elements: new Map(), illisible: false, lots: [] }
  const [liens, prepa, lots] = await Promise.all([
    supabase.from('search_companies').select('id,rank,decision,relevance_reason,portail_url,sans_adresse_le,activite,nom_usage,presentation,companies(name,address_line,postal_code,city,source_url),contacts(id,email,verification_status,verification_provider,person_name,role_label),applications(id,subject,body,status,delivery_jobs(id,status,locked_at))').eq('search_id', recherche.id).order('rank'),
    supabase.from('preparations_adresses').select('id,statut,objectif,plafond_entreprises,examinees,pretes,sans_adresse,portails,rayon_km,elargissements,zone_epuisee,motif_fin').eq('search_id', recherche.id).maybeSingle(),
    supabase.rpc('mes_lots_recents', { _limite: 5 }),
  ])
  if (liens.error) return null
  let illisible = Boolean(prepa.error)
  let elements = new Map<string, any>()
  if (prepa.data) {
    const lus = await supabase.from('preparation_elements').select('search_company_id,statut,nature,motif,prochain_essai_le').eq('preparation_id', (prepa.data as any).id).range(0, 999)
    if (lus.error) illisible = true
    elements = new Map((lus.data ?? []).map((e: any) => [e.search_company_id, e]))
  }
  return { recherche, lignes: liens.data ?? [], preparation: prepa.data ?? null, elements, illisible, lots: Array.isArray(lots.data) ? lots.data : [] }
}

// Des liens deja regles sur le metier et la zone : la personne postule la-bas.
function Annonces({ profil }: { profil: any }) {
  const [groupes, setGroupes] = useState<{ metier: string; liens: { site: string; url: string }[] }[]>([])
  const criteres = profil ? JSON.stringify([profil.contract, profil.target_role, profil.target_roles, profil.city, profil.radius_km, profil.nationwide]) : ''
  useEffect(() => {
    let actuel = true
    const charger = async () => {
      const code = !profil || profil.nationwide || profil.contract === 'stage' ? null : await codeDeLaCommune(profil.city)
      if (actuel) setGroupes(profil ? liensOffres(profil, code) as any : [])
    }
    void charger()
    return () => { actuel = false }
  }, [criteres])
  if (!groupes.length) return null
  return (
    <View style={{ gap: 12 }}>
      <View>
        <Surtitre>Déjà publiées ailleurs</Surtitre>
        <SousTitre taille={28}>Les offres du moment pour toi</SousTitre>
      </View>
      {groupes.map(({ metier, liens }) => (
        <View key={metier} style={{ gap: 8 }}>
          <Texte fort>{metier}</Texte>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {liens.map(({ site, url }) => <Bouton key={site} contour titre={site} onPress={() => void Linking.openURL(url)} />)}
          </View>
        </View>
      ))}
      <Texte gris>Chaque lien ouvre le site avec ton métier et ta zone déjà remplis, annonces récentes en premier. Tu postules là-bas.</Texte>
    </View>
  )
}

export default function PourToi() {
  const { lancer: demande } = useLocalSearchParams<{ lancer?: string }>()
  const [donnees, setDonnees] = useState<Donnees | null>(null)
  const [locales, setLocales] = useState<Record<string, Decision>>({})
  const [enDecision, setEnDecision] = useState('')
  const [ordre, setOrdre] = useState<string[]>([])
  const [note, setNote] = useState('Chargement de tes entreprises…')
  const [etatTri, setEtatTri] = useState('')
  const [etatLot, setEtatLot] = useState('')
  const [lancement, setLancement] = useState(false)
  const [attenduJusqua, setAttenduJusqua] = useState(0)
  const [recherches, setRecherches] = useState<Record<string, string>>({})
  const [issues, setIssues] = useState<Record<string, string>>({})
  const [selection, setSelection] = useState<string[]>([])
  const [deplies, setDeplies] = useState<string[]>([])
  const [occupe, setOccupe] = useState(false)
  const numero = useRef(0)
  const suspens = useRef(new Set<string>())
  const visible = useRef(false)
  const lance = useRef('')

  const charger = useCallback(async () => {
    const n = ++numero.current
    const lues = await lire().catch(() => null)
    if (n !== numero.current) return
    if (!lues) return setNote('Tes entreprises n’ont pas pu être chargées. Vérifie ta connexion.')
    setNote('')
    setDonnees(lues)
    // Une decision locale s'efface une fois que la base la confirme.
    setLocales((avant) => Object.fromEntries(Object.entries(avant).filter(([id, d]) => lues.lignes.find((l) => l.id === id)?.decision !== d)))
  }, [])
  useAuFocus(useCallback(() => {
    visible.current = true
    charger()
    return () => { visible.current = false }
  }, [charger]))

  const recherche = donnees?.recherche
  const preparation = donnees?.preparation ?? null
  const lignes = (donnees?.lignes ?? []).map((l) => ({ ...l, decision: locales[l.id] ?? l.decision }))
  const demarrageAttendu = !preparation && attenduJusqua > 0
  const lectureEnSuspens = Boolean(donnees?.illisible)
  const mode = P.modeDuTri({ preparation, lectureEnSuspens, demarrageAttendu })
  const candidates = lignes.filter((l) => l.id === enDecision || (l.decision === 'pending' && (mode === 'ancien' || donnees?.elements.get(l.id)?.statut === 'prete')))
  const ordreVoulu: string[] = P.ordonnerPile(ordre, candidates)
  if (ordreVoulu.join() !== ordre.join()) setOrdre(ordreVoulu)
  const pile = ordreVoulu.map((id) => candidates.find((l) => l.id === id)!).map((l) => ({ ...l, badge: mode === 'preparation' ? P.badgeAdresse(donnees?.elements.get(l.id)?.nature) : '' }))
  const triees = lignes.filter((l) => l.decision !== 'pending' && l.id !== enDecision)
  const enCoursAilleurs = recherche?.status === 'running' && !abandonnee(recherche)
  const panneau = P.etatDuPanneau({ lancement, rechercheEnCours: enCoursAilleurs, rechercheTerminee: recherche?.status === 'ready', preparation, lectureEnSuspens, demarrageAttendu, pileVide: !pile.length })
  const textes = P.textesDuPanneau(panneau, { preparation, pileVide: !pile.length, dejaTrie: triees.length > 0 })
  const suivi = ['attente', 'suite', 'illisible'].includes(panneau) || enCoursAilleurs
  const attenteLots = delaiSuiviLots(donnees?.lots ?? [])

  // Une lecture toutes les 4 s tant que la preparation tourne, au rythme des
  // lots sinon ; jamais ecran cache ni application en arriere-plan.
  useEffect(() => {
    const delai = suivi ? 4000 : attenteLots
    if (delai === null || enDecision || lancement) return
    const minuteur = setInterval(() => {
      if (attenduJusqua && Date.now() > attenduJusqua) setAttenduJusqua(0)
      if (visible.current && AppState.currentState === 'active') charger()
    }, delai)
    return () => clearInterval(minuteur)
  }, [suivi, attenteLots, enDecision, lancement, attenduJusqua, charger])

  const lancer = useCallback(async (id: string) => {
    setLancement(true)
    setNote('')
    const { error } = await supabase.functions.invoke('search-companies', { body: { searchId: id } })
    if (!error) setAttenduJusqua(Date.now() + 15_000)
    await charger()
    if (error) setNote(messageErreur(await codeDeFonction(error)))
    setLancement(false)
  }, [charger])
  // Le dossier vient d'etre confirme : sa recherche part seule, une fois.
  useEffect(() => {
    if (demande !== '1' || recherche?.status !== 'draft' || lance.current === recherche.id) return
    lance.current = recherche.id
    router.setParams({ lancer: undefined })
    lancer(recherche.id)
  }, [demande, recherche, lancer])

  const echecLisible = (echec: any) => (echec.code === 'recherche_non_conclue' ? texteSansReponse(echec.raison) : messageErreur(echec.code))

  async function garder(ligne: any, suivre: (t: string) => void) {
    setEnDecision(ligne.id)
    setEtatTri('')
    suivre('On récupère son adresse…')
    try {
      const { error } = await supabase.rpc('decide_company', { _search_company_id: ligne.id, _decision: 'kept' })
      if (error) {
        setEnDecision('')
        setEtatTri(messageErreur(error.message))
        return false
      }
      const { echec, donnees: rendu } = await obtenirAdresse(ligne.id, suivre)
      if (echec) setIssues((avant) => ({ ...avant, [ligne.id]: echecLisible(echec) }))
      setEtatTri(P.messageGarde(nomAffiche(ligne, un(ligne.companies)), { echec, donnees: rendu } as any, echecLisible as any))
      return true
    } catch {
      // Coupure : la base dira ce qui a ete garde.
      setEnDecision('')
      setEtatTri('La connexion a été coupée. Ta liste est relue.')
      charger()
      return false
    }
  }
  function trancher(ligne: any, decision: Decision, enregistree: boolean) {
    setLocales((avant) => ({ ...avant, [ligne.id]: decision }))
    if (enregistree) {
      setEnDecision('')
      charger()
      return
    }
    setEtatTri('')
    supabase.rpc('decide_company', { _search_company_id: ligne.id, _decision: decision }).then(({ error }) => {
      if (error) {
        setLocales(({ [ligne.id]: _, ...reste }) => reste)
        setOrdre((avant) => [ligne.id, ...avant.filter((id) => id !== ligne.id)])
        setEtatTri(messageErreur(error.message))
      } else charger()
    })
  }

  const corriger = useCallback((id: string, enSuspens: boolean) => {
    if (enSuspens) suspens.current.add(id)
    else suspens.current.delete(id)
  }, [])
  const actions: Actions = {
    corriger,
    decider: async (ligne, decision) => {
      const { error } = await supabase.rpc('decide_company', { _search_company_id: ligne.id, _decision: decision })
      if (error) setIssues((avant) => ({ ...avant, [ligne.id]: messageErreur(error.message) }))
      await charger()
    },
    chercher: async (ligne) => {
      setIssues((avant) => ({ ...avant, [ligne.id]: '' }))
      try {
        const { echec } = await obtenirAdresse(ligne.id, (t) => setRecherches((avant) => ({ ...avant, [ligne.id]: t })))
        if (echec) setIssues((avant) => ({ ...avant, [ligne.id]: echecLisible(echec) }))
      } catch {
        setIssues((avant) => ({ ...avant, [ligne.id]: 'La connexion a été coupée. Ta liste est relue.' }))
      }
      setRecherches((avant) => ({ ...avant, [ligne.id]: '' }))
      await charger()
    },
    preparer: async (ligne) => {
      const { error } = await supabase.functions.invoke('prepare-application', { body: { searchCompanyId: ligne.id } })
      if (error) return messageErreur(await codeDeFonction(error))
      await charger()
      return ''
    },
    rpc: async (nom, parametres) => {
      const { error } = await supabase.rpc(nom, parametres)
      if (error) return messageErreur(error.message)
      await charger()
      return ''
    },
    selectionner: (id) => { setEtatLot(''); setSelection((avant) => (avant.includes(id) ? avant.filter((x) => x !== id) : [...avant, id])) },
  }

  const brouillons = triees.filter((l) => l.decision === 'kept' && un(l.applications)?.status === 'draft').map((l) => un(l.applications).id)
  const choisis = selection.filter((id) => brouillons.includes(id))
  async function valider() {
    if (choisis.some((id) => suspens.current.has(id))) return setEtatLot('Enregistre d’abord les corrections des messages sélectionnés. Aucun envoi n’est programmé.')
    setOccupe(true)
    setEtatLot('Programmation du lot…')
    const { error } = await supabase.rpc('approve_send_batch', { _application_ids: choisis })
    setOccupe(false)
    if (error) return setEtatLot(error.message === 'deja_ecrit' ? messageDejaEcrit(error.details as any) : messageErreur(error.message))
    setSelection([])
    setEtatLot(messageApresValidation(choisis.length))
    charger()
  }
  async function interrompre(id: string) {
    const { error } = await supabase.rpc('interrupt_send_batch', { _batch_id: id })
    setEtatLot(error ? messageErreur(error.message) : 'Envois non démarrés annulés. Un message déjà en cours peut encore partir.')
    await charger()
  }
  async function relancer(lot: any) {
    const { error } = await supabase.rpc('relancer_lot', { _batch_id: lot.id })
    setEtatLot(error ? messageRelance(error.message, error.details as any) : messageApresRelance(lot.a_relancer))
    await charger()
  }
  async function relancerPreparation() {
    setOccupe(true)
    const { error } = await supabase.rpc('relancer_preparation', { _search_id: recherche.id })
    setOccupe(false)
    if (error) return setEtatTri(P.messageRefusPreparation(error.message, preparation) || messageErreur(error.message))
    setEtatTri('')
    charger()
  }

  const compteur = lancement ? 'Recherche en cours'
    : pile.length ? (mode === 'preparation' ? `${P.pluriel(pile.length, 'carte prête', 'cartes prêtes')} à trier` : `${pile.length} à trier sur ${lignes.length}`)
      : panneau === 'attente' ? 'Préparation en cours' : triees.length ? 'Tout est trié' : ''
  const examinees = (categorie: string) => (mode === 'preparation' ? lignes.filter((l) => l.decision === 'pending' && P.categorieExaminee(donnees?.elements.get(l.id)?.statut) === categorie) : [])
  const reprise = ['attente', 'suite'].includes(panneau) ? P.repriseAnnoncee([...(donnees?.elements.values() ?? [])]) : null
  const zone = ['attente', 'suite', 'fini'].includes(panneau) ? P.texteZone(preparation) : ''
  const basculer = (cle: string) => setDeplies((avant) => (avant.includes(cle) ? avant.filter((x) => x !== cle) : [...avant, cle]))
  const arretee = recherche && !lancement && (['draft', 'failed'].includes(recherche.status) || abandonnee(recherche))

  return (
    <Page haut={<BandeauAuto />}>
      <Entree style={{ gap: 8 }}>
        <Titre>À toi de faire le tri.</Titre>
        {compteur ? <Text accessibilityLiveRegion="polite" style={{ fontFamily: F.fort, fontSize: 16, color: C.bleu }}>{compteur}</Text> : null}
      </Entree>
      <Etat>{note}</Etat>

      {donnees && !recherche ? (
        <Carte>
          <SousTitre>Commence par ton dossier.</SousTitre>
          <Texte>Sept questions, une à la fois, pour savoir quelles entreprises viser.</Texte>
          <Bouton large titre="Répondre au questionnaire" onPress={() => router.push('/dossier')} />
        </Carte>
      ) : null}
      {arretee ? (
        <Carte>
          <SousTitre>{recherche.status === 'draft' ? 'Ton dossier est prêt.' : 'La recherche s’est interrompue.'}</SousTitre>
          <Texte>{recherche.status === 'draft' ? 'Rien ne sera contacté à cette étape.' : 'Rien ne tourne en ce moment : tu peux la relancer.'}</Texte>
          <Bouton large titre="Chercher mes entreprises" onPress={() => lancer(recherche.id)} />
        </Carte>
      ) : null}

      {pile.length ? (
        <Entree rang={1} style={{ gap: 16 }}>
          <Pile lignes={pile} avecAdresse={mode === 'preparation'} garder={garder} trancher={trancher} />
          <Texte gris centre>{mode === 'preparation'
            ? 'Chaque carte a son adresse prête. À droite, tu la gardes : l’adresse compte dans ta formule. À gauche, rien n’est décompté. Rien n’est envoyé à cette étape.'
            : 'Glisse la carte à droite pour la garder, à gauche pour l’écarter. Rien n’est envoyé à cette étape.'}</Texte>
        </Entree>
      ) : null}
      <Etat>{etatTri}</Etat>

      {panneau !== 'cache' && !arretee && textes.titre ? (
        <Carte style={{ borderRadius: 24, minHeight: pile.length ? undefined : 260, justifyContent: 'center' }}>
          {['attente', 'suite', 'lancement'].includes(panneau) ? <Surtitre>{panneau === 'lancement' ? 'Recherche' : 'Préparation'}</Surtitre> : null}
          <Surligne mode={P.traitDuPanneau(panneau) as any} taille={pile.length ? 20 : 26} bas={3}><SousTitre taille={pile.length ? 20 : 26}>{textes.titre}</SousTitre></Surligne>
          {textes.texte ? <Texte>{textes.texte}</Texte> : null}
          {['attente', 'suite'].includes(panneau) && preparation ? <Jauge part={P.avancement(preparation)} hauteur={6} /> : null}
          {['attente', 'suite', 'fini'].includes(panneau) && preparation ? <Text style={{ fontFamily: F.mono, fontSize: 14, lineHeight: 21, color: C.encre }}>{P.compteursDePreparation(preparation).join(' · ')}</Text> : null}
          {reprise !== null ? <Texte gris>{P.texteReprise(reprise, (t: number) => heure(t))}</Texte> : null}
          {zone ? <Texte gris>{zone}</Texte> : null}
          {textes.relance ? <Bouton contour titre={textes.relance} onPress={relancerPreparation} inactif={occupe} /> : null}
        </Carte>
      ) : null}

      {[['portail', 'Recrutent par leur site carrières'], ['sans_adresse', 'Sans adresse trouvée']].map(([categorie, titre]) => {
        const liste = examinees(categorie)
        if (!liste.length) return null
        return (
          <View key={categorie}>
            <Lien titre={`${titre} · ${liste.length}`} onPress={() => basculer(categorie)} />
            {deplies.includes(categorie) ? liste.map((l) => (
              <View key={l.id} style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: C.bord }}>
                <Texte><Text style={{ fontFamily: F.fort }}>{nomAffiche(l, un(l.companies))}</Text>{un(l.companies)?.city ? ` · ${un(l.companies).city}` : ''}</Texte>
                {/^https?:\/\//.test(l.portail_url ?? '') ? <Lien titre="Son site carrières" onPress={() => Linking.openURL(l.portail_url)} /> : null}
              </View>
            )) : null}
          </View>
        )
      })}

      <Annonces profil={un(donnees?.recherche?.candidate_profiles)} />

      <Lots lots={donnees?.lots ?? []} interrompre={interrompre} relancer={relancer} />

      {triees.length ? (
        <View style={{ gap: 16 }}>
          <View>
            <SousTitre taille={28}>Tes entreprises triées</SousTitre>
            <Texte gris>{`${P.pluriel(triees.filter((l) => l.decision === 'kept').length, 'gardée', 'gardées')} · ${P.pluriel(triees.filter((l) => l.decision !== 'kept').length, 'écartée', 'écartées')}`}</Texte>
          </View>
          {GROUPES.map(([cle, titre]) => {
            const dans = triees.filter((l) => groupeDe(l) === cle)
            if (!dans.length) return null
            const repliable = cle === 'sans' || cle === 'ecartees'
            return (
              <View key={cle} style={{ gap: 12 }}>
                {repliable ? <Lien titre={`${titre} · ${dans.length}`} onPress={() => basculer(cle)} /> : <Texte fort>{titre} · {dans.length}</Texte>}
                {!repliable || deplies.includes(cle) ? dans.map((l) => <Fiche key={l.id} ligne={l} numero={l.rank} recherche={recherches[l.id] ?? ''} issue={issues[l.id] ?? ''} choisie={choisis.includes(un(l.applications)?.id)} actions={actions} />) : null}
              </View>
            )
          })}
        </View>
      ) : null}

      {brouillons.length ? (
        <Carte style={{ borderColor: C.bleu, borderWidth: 2 }}>
          <Surtitre>Ton prochain lot</Surtitre>
          <SousTitre taille={28}>{`${choisis.length} ${choisis.length > 1 ? 'candidatures sélectionnées' : 'candidature sélectionnée'}`}</SousTitre>
          <Texte>Dix au plus par lot. Elles partent de ton Gmail, une toutes les deux minutes. Tu peux interrompre à tout moment.</Texte>
          <Bouton large titre="Valider et programmer" inactif={occupe || !choisis.length || choisis.length > 10} onPress={valider} />
        </Carte>
      ) : null}
      <Etat>{etatLot}</Etat>
    </Page>
  )
}
