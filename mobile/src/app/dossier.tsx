import * as DocumentPicker from 'expo-document-picker'
import { router } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { BackHandler, Platform, Pressable, Text, View } from 'react-native'

import { garder, lire, oublier } from '@/lib/brouillon'
import { useSession } from '@/lib/session'
import { supabase, TYPES_CV } from '@/lib/supabase'
import { Bouton, C, Carte, Case, Champ, Entree, Etat, F, Jauge, Option, Page, Pastilles, Texte, Titre, toucher, Trace } from '@/ui'
import { CONTRATS, FAMILLES, metiersProposes, NIVEAUX, secteursPeuImporte, secteursProposes, TAILLES } from '../../../site/src/donnees/questionnaire.js'

const RAYONS = [
  { id: '10', libelle: '10 km' },
  { id: '25', libelle: '25 km' },
  { id: '50', libelle: '50 km' },
  { id: 'nationwide', libelle: 'France entière' },
]
type Item = { id: string; libelle: string; detail?: string }
const TOTAL = 7
const QUESTIONS = [
  ['Tu cherches quoi ?', 'Un seul choix : ta lettre le dira clairement.'],
  ['Ton niveau d’études ?', 'Le dernier diplôme obtenu ou en cours.'],
  ['Tes domaines ?', 'Jusqu’à trois. On te proposera des métiers adaptés juste après.'],
  ['Quel métier tu vises ?', 'Jusqu’à trois, ou écris le tien. Le premier choisi sera celui de ta lettre.'],
  ['Dans quel secteur ?', 'Jusqu’à quatre.'],
  ['Où et quand ?', 'La ville d’où tu pars, et jusqu’où tu peux aller.'],
  ['Ton CV, et toi en deux mots.', 'Le fichier sera déposé dans ton espace privé seulement après ta confirmation.'],
]
const libelle = (liste: Item[], id: string) => liste.find((e) => e.id === id)?.libelle || id
const moisLong = (mois: string) => new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${mois}-01T00:00:00Z`))

function prochainsMois(retenu: string): Item[] {
  const debut = new Date()
  const mois = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(debut.getFullYear(), debut.getMonth() + i, 1))
    return d.toISOString().slice(0, 7)
  })
  if (retenu && !mois.includes(retenu)) mois.unshift(retenu)
  return mois.map((id) => ({ id, libelle: moisLong(id) }))
}

/** Les communes proposees pendant la frappe, par l'API officielle. */
function Ville({ valeur, choisir }: { valeur: string; choisir: (v: string) => void }) {
  const [communes, setCommunes] = useState<{ nom: string; codeDepartement: string }[]>([])
  const [frappe, setFrappe] = useState(false)
  useEffect(() => {
    const saisie = valeur.trim()
    if (!frappe || saisie.length < 2 || (/^\d+$/.test(saisie) && ![2, 5].includes(saisie.length))) return
    const arret = new AbortController()
    const minuteur = setTimeout(async () => {
      const filtre = /^\d{5}$/.test(saisie) ? `codePostal=${saisie}` : /^(\d{2}|2[AB])$/i.test(saisie) ? `codeDepartement=${saisie.toUpperCase()}&boost=population` : `nom=${encodeURIComponent(saisie)}&boost=population`
      try {
        const reponse = await fetch(`https://geo.api.gouv.fr/communes?fields=nom,codesPostaux,codeDepartement,population&limit=${/^\d{2}$/.test(saisie) ? 500 : 7}&${filtre}`, { signal: arret.signal })
        const lues = reponse.ok ? await reponse.json() : []
        if (/^(\d{2}|2[AB])$/i.test(saisie)) lues.sort((a: any, b: any) => (b.population || 0) - (a.population || 0))
        setCommunes(lues.slice(0, 7))
      } catch { /* Sans suggestion, la saisie libre reste possible. */ }
    }, 180)
    return () => { clearTimeout(minuteur); arret.abort() }
  }, [valeur, frappe])
  return (
    <View style={{ gap: 4 }}>
      <Champ libelle="Ta ville" value={valeur} placeholder="Ex. Lyon ou 69003" maxLength={120} autoCorrect={false} onChangeText={(v) => { setFrappe(true); if (v.trim().length < 2) setCommunes([]); choisir(v) }} />
      {frappe && communes.length ? (
        <View style={{ borderWidth: 1, borderColor: C.bordChamp, borderRadius: 12, backgroundColor: C.feuille, overflow: 'hidden' }}>
          {communes.map((c, i) => (
            <Pressable key={`${c.nom}-${c.codeDepartement}-${i}`} accessibilityRole="button" onPress={() => { toucher(); setFrappe(false); setCommunes([]); choisir(c.nom) }}
              style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 48, paddingHorizontal: 16, backgroundColor: pressed ? C.bleu8 : 'transparent', borderTopWidth: i ? 1 : 0, borderTopColor: C.bord })}>
              <Texte>{c.nom}</Texte><Texte gris>{c.codeDepartement}</Texte>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  )
}

export default function Dossier() {
  const { session } = useSession()
  const [repris] = useState(lire)
  const [etape, setEtape] = useState(repris && session ? 7 : 1)
  const [relecture, setRelecture] = useState(false)
  const [attendSession, setAttendSession] = useState(false)
  const [contrat, setContrat] = useState<string>(repris?.contrat ?? '')
  const [niveau, setNiveau] = useState<string>(repris?.niveau ?? '')
  const [familles, setFamilles] = useState<string[]>(repris?.familles ?? [])
  const [metiers, setMetiers] = useState<string[]>(repris?.metiers ?? [])
  const [ecrits, setEcrits] = useState<string[]>(repris?.metiersEcrits ?? [])
  const [saisie, setSaisie] = useState('')
  const [secteurs, setSecteurs] = useState<string[]>(repris?.secteurs ?? [])
  const [peuImporte, setPeuImporte] = useState<boolean>(repris?.peuImporte ?? false)
  const [ville, setVille] = useState<string>(repris?.ville ?? '')
  const [rayon, setRayon] = useState<string>(repris?.rayon ?? '25')
  const [taille, setTaille] = useState<string>(repris?.taille ?? 'toutes')
  const [disponibilite, setDisponibilite] = useState<string>(repris?.disponibilite ?? '')
  const [prenom, setPrenom] = useState('')
  const [profil, setProfil] = useState('')
  const [competences, setCompetences] = useState('')
  const [cv, setCv] = useState<DocumentPicker.DocumentPickerAsset | null>(null)
  const [majeur, setMajeur] = useState(false)
  const [erreur, setErreur] = useState('')
  const [etat, setEtat] = useState('')
  const [occupe, setOccupe] = useState(false)
  const avance = useRef<ReturnType<typeof setTimeout>>(undefined)

  // De retour de la connexion : le dossier attendait a la porte du CV.
  if (attendSession && session) {
    setAttendSession(false)
    setEtape(7)
  }
  useEffect(() => () => clearTimeout(avance.current), [])

  const proposes: Item[] = secteursProposes(familles)
  const tousMetiers = [...new Set<string>([...metiersProposes(familles), ...ecrits])].map((m) => ({ id: m, libelle: m }))
  const listeCompetences = [...new Set(competences.split(',').map((c) => c.trim()).filter(Boolean))].slice(0, 3)
  const basculer = (liste: string[], id: string, max: number) => (liste.includes(id) ? liste.filter((x) => x !== id) : liste.length < max ? [...liste, id] : liste)

  function manque(numero: number) {
    if (numero === 1) return contrat ? '' : 'Choisis ce que tu cherches.'
    if (numero === 2) return niveau ? '' : 'Choisis ton niveau d’études.'
    if (numero === 3) return familles.length ? '' : 'Choisis au moins un domaine.'
    if (numero === 4) return metiers.length ? '' : 'Choisis ou écris au moins un métier.'
    if (numero === 5) return secteurs.length || peuImporte ? '' : 'Choisis au moins un secteur, ou « Peu importe ».'
    if (numero === 6) return ville.trim().length < 2 ? 'Indique ta ville.' : disponibilite ? '' : 'Indique à partir de quand tu es disponible.'
    if (!cv || !TYPES_CV[cv.name.split('.').pop()?.toLowerCase() ?? ''] || (cv.size ?? 0) > 5 * 1024 * 1024) return 'Ajoute ton CV : PDF ou Word, 5 Mo maximum.'
    if (prenom.trim().length < 2) return 'Indique ton prénom.'
    if (profil.trim().length < 20) return 'Décris ton profil en une ou deux phrases (20 caractères au moins).'
    if (!listeCompetences.length) return 'Ajoute au moins une compétence concrète.'
    return majeur ? '' : 'Confirme que tu as 18 ans ou plus et que tu cherches en France.'
  }

  function aller(numero: number) {
    clearTimeout(avance.current)
    setErreur('')
    setEtape(numero)
  }
  function suivant() {
    const probleme = manque(etape)
    if (probleme) return setErreur(probleme)
    if (etape === TOTAL) { setErreur(''); return setRelecture(true) }
    if (etape === 6 && !session) {
      garder({ contrat, niveau, familles, metiers, metiersEcrits: ecrits.filter((m) => metiers.includes(m)), secteurs, peuImporte, ville: ville.trim(), rayon, taille, disponibilite })
      setAttendSession(true)
      return router.push('/connexion')
    }
    aller(etape + 1)
  }
  function retour() {
    if (relecture) return setRelecture(false)
    if (etape > 1) return aller(etape - 1)
    if (router.canGoBack()) router.back()
    else router.replace('/')
  }
  // Le bouton retour d'Android recule d'une question, pas de tout l'ecran.
  useEffect(() => {
    if (etape === 1 && !relecture) return
    const abonnement = BackHandler.addEventListener('hardwareBackPress', () => { retour(); return true })
    return () => abonnement.remove()
  })
  function choisirEtAvancer(poser: (id: string) => void, id: string) {
    poser(id)
    clearTimeout(avance.current)
    avance.current = setTimeout(() => aller(etape + 1), 220)
  }
  function ajouterMetier() {
    const propre = saisie.replace(/\s+/g, ' ').trim()
    if (propre.length < 2) return setErreur('Écris au moins deux lettres.')
    if (metiers.length >= 3) return setErreur('Trois métiers au plus. Retire-en un pour ajouter celui-ci.')
    if (!ecrits.includes(propre)) setEcrits([...ecrits, propre])
    if (!metiers.includes(propre)) setMetiers([...metiers, propre])
    setSaisie('')
    setErreur('')
  }
  async function choisirCv() {
    const resultat = await DocumentPicker.getDocumentAsync({ type: Object.values(TYPES_CV), copyToCacheDirectory: true })
    if (!resultat.canceled) setCv(resultat.assets[0])
  }

  // Meme ordre que le site : le CV, le profil, la recherche ; tout est defait
  // si une etape echoue.
  async function enregistrer() {
    if (!cv) return
    setOccupe(true)
    setEtat('Dépôt du CV dans ton espace privé…')
    const fini = (message: string) => { setEtat(message); setOccupe(false) }
    try {
      const { data: utilisateur } = await supabase.auth.getUser()
      const id = utilisateur.user?.id
      if (!id) return fini('Ta session a expiré. Reconnecte-toi.')
      const extension = cv.name.split('.').pop()!.toLowerCase()
      const chemin = `${id}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}.${extension}`
      const contenu = Platform.OS === 'web' && cv.file ? cv.file : await (await fetch(cv.uri)).arrayBuffer()
      const depot = await supabase.storage.from('cvs').upload(chemin, contenu, { contentType: TYPES_CV[extension], upsert: false })
      if (depot.error) return fini('Le CV n’a pas pu être enregistré. Rien d’autre n’a été créé.')

      // Un metier suggere entre dans une phrase ; un metier ecrit reste tel quel.
      const enPhrase = metiers.map((m) => (ecrits.includes(m) ? m : m.charAt(0).toLowerCase() + m.slice(1)))
      const { data: fiche, error } = await supabase
        .from('candidate_profiles')
        .insert({
          user_id: id,
          cv_path: chemin,
          cv_original_name: cv.name,
          contract: contrat,
          education_level: niveau,
          job_families: familles,
          target_role: enPhrase[0],
          target_roles: enPhrase,
          sectors: peuImporte ? secteursPeuImporte(familles) : secteurs,
          preferred_sector: peuImporte ? null : secteurs.map((x) => libelle(proposes, x)).join(', ').slice(0, 500),
          city: ville.trim(),
          radius_km: rayon === 'nationwide' ? null : Number(rayon),
          nationwide: rayon === 'nationwide',
          company_size: taille,
          available_from: `${disponibilite}-01`,
          adult_confirmed: true,
          first_name: prenom.trim(),
          profile_summary: profil.trim(),
          skills: listeCompetences,
        })
        .select('id')
        .single()
      if (error || !fiche) {
        await supabase.storage.from('cvs').remove([chemin])
        return fini('Le dossier n’a pas pu être créé. Le CV déposé a été retiré.')
      }
      const recherche = await supabase.from('searches').insert({ user_id: id, candidate_profile_id: fiche.id, status: 'draft' })
      if (recherche.error) {
        await supabase.from('candidate_profiles').delete().eq('id', fiche.id)
        await supabase.storage.from('cvs').remove([chemin])
        return fini('La recherche n’a pas pu être créée. Le dossier a été annulé.')
      }
      oublier()
      router.dismissTo({ pathname: '/pour-toi', params: { lancer: '1' } })
    } catch {
      fini('La connexion a été coupée. Vérifie ton profil avant de recommencer.')
    }
  }

  if (relecture) {
    const lignes = [
      ['Tu cherches', libelle(CONTRATS, contrat)],
      ['Niveau', libelle(NIVEAUX, niveau)],
      ['Domaines', familles.map((f) => libelle(FAMILLES, f)).join(', ')],
      ['Métiers', metiers.join(', ')],
      ['Secteurs', peuImporte ? (secteursPeuImporte(familles).length ? 'Tous les secteurs de tes domaines' : 'Aucun secteur imposé') : secteurs.map((x) => libelle(proposes, x)).join(', ')],
      ['Zone', `${ville.trim()} · ${libelle(RAYONS, rayon)}`],
      ['Taille', libelle(TAILLES, taille)],
      ['Disponible', moisLong(disponibilite)],
      ['Prénom', prenom.trim()],
      ['Profil', profil.trim()],
      ['Points forts', listeCompetences.join(', ')],
      ['CV', cv?.name ?? ''],
    ]
    return (
      <Page key="relecture" etat="Ton dossier">
        <Entree><Titre>Voilà ce que tu nous donnes.</Titre></Entree>
        <Entree rang={1}>
          <Carte style={{ gap: 0, paddingVertical: 8 }}>
            {lignes.map(([terme, valeur], i) => (
              <View key={terme} style={{ flexDirection: 'row', gap: 16, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: C.bord }}>
                <Texte gris style={{ width: 100 }}>{terme}</Texte>
                <Texte fort style={{ flex: 1 }}>{valeur}</Texte>
              </View>
            ))}
          </Carte>
        </Entree>
        <Entree rang={2} style={{ gap: 16 }}>
          <Texte gris>L’étape suivante cherchera les entreprises de ces secteurs dans ta zone, uniquement celles qui emploient, et expliquera chaque résultat.</Texte>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <Bouton titre="Modifier" contour onPress={retour} inactif={occupe} />
            <View style={{ flex: 1 }}><Bouton large titre="Confirmer" onPress={enregistrer} inactif={occupe} /></View>
          </View>
          <Etat>{etat}</Etat>
        </Entree>
      </Page>
    )
  }

  const [question, aide] = QUESTIONS[etape - 1]
  return (
    <Page
      key={etape}
      etat="Ton dossier"
      haut={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 24, paddingTop: 12 }}>
          <Pressable accessibilityRole="button" accessibilityLabel={etape > 1 ? 'Question précédente' : 'Quitter le questionnaire'} onPress={retour} style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? C.gris8 : 'transparent' })}>
            <Trace d="M20 12H5 M11 5 L4 12 L11 19" epaisseur={2} />
          </Pressable>
          <View style={{ flex: 1 }}><Jauge part={etape / TOTAL} depart={(etape - 1) / TOTAL} hauteur={6} /></View>
          <Text accessibilityLiveRegion="polite" style={{ fontFamily: F.mono, fontSize: 14, color: C.encre2, width: 36, textAlign: 'right' }}>{etape}/{TOTAL}</Text>
        </View>
      }>
      <Entree style={{ gap: 8 }}>
        <Titre>{question}</Titre>
        <Texte gris style={{ fontSize: 17 }}>{etape === 6 && !session ? `${aide} Avant le CV, tu te connecteras pour retrouver tes réponses.` : aide}</Texte>
      </Entree>
      <Entree rang={1} style={{ gap: 24 }}>
        {etape === 1 ? <View style={{ gap: 12 }}>{(CONTRATS as Item[]).map((o) => <Option key={o.id} libelle={o.libelle} detail={o.detail} actif={contrat === o.id} onPress={() => choisirEtAvancer(setContrat, o.id)} />)}</View> : null}
        {etape === 2 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {(NIVEAUX as Item[]).map((o) => <View key={o.id} style={{ flexBasis: '45%', flexGrow: 1 }}><Option court libelle={o.libelle} actif={niveau === o.id} onPress={() => choisirEtAvancer(setNiveau, o.id)} /></View>)}
          </View>
        ) : null}
        {etape === 3 ? (
          <Pastilles options={FAMILLES} valeurs={familles} max={3} onToggle={(id) => {
            const suite = basculer(familles, id, 3)
            const permis = metiersProposes(suite)
            const ouverts = secteursProposes(suite).map((x: Item) => x.id)
            setFamilles(suite)
            setMetiers(metiers.filter((m) => ecrits.includes(m) || permis.includes(m)))
            setSecteurs(secteurs.filter((x) => ouverts.includes(x)))
            setErreur('')
          }} />
        ) : null}
        {etape === 4 ? (
          <>
            <Pastilles options={tousMetiers} valeurs={metiers} max={3} onToggle={(id) => { setMetiers(basculer(metiers, id, 3)); setErreur('') }} />
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <View style={{ flex: 1 }}><Champ libelle="" accessibilityLabel="Écris un métier" placeholder="Écris un métier…" value={saisie} onChangeText={setSaisie} maxLength={120} returnKeyType="done" onSubmitEditing={ajouterMetier} /></View>
              <Bouton contour titre="Ajouter" onPress={ajouterMetier} />
            </View>
          </>
        ) : null}
        {etape === 5 ? (
          <>
            <Pastilles options={proposes} valeurs={secteurs} max={4} onToggle={(id) => { setPeuImporte(false); setSecteurs(basculer(secteurs, id, 4)); setErreur('') }} />
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: peuImporte }} aria-checked={peuImporte} onPress={() => { toucher(); setPeuImporte(!peuImporte); setSecteurs([]); setErreur('') }}
              style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 999, borderWidth: peuImporte ? 2 : 1, borderStyle: peuImporte ? 'solid' : 'dashed', borderColor: peuImporte ? C.bleu : C.bordChamp, backgroundColor: peuImporte ? C.bleu8 : 'transparent' }}>
              <Texte>Peu importe</Texte>
            </Pressable>
          </>
        ) : null}
        {etape === 6 ? (
          <>
            <Ville valeur={ville} choisir={(v) => { setVille(v); setErreur('') }} />
            <View style={{ gap: 8 }}><Texte fort>Jusqu’à</Texte><Pastilles unique options={RAYONS} valeurs={[rayon]} onToggle={setRayon} /></View>
            <View style={{ gap: 8 }}><Texte fort>Taille des entreprises</Texte><Pastilles unique options={TAILLES} valeurs={[taille]} onToggle={setTaille} /></View>
            <View style={{ gap: 8 }}><Texte fort>Disponible à partir de</Texte><Pastilles unique options={prochainsMois(disponibilite)} valeurs={[disponibilite]} onToggle={(m) => { setDisponibilite(m); setErreur('') }} /></View>
          </>
        ) : null}
        {etape === 7 ? (
          <>
            <Pressable accessibilityRole="button" onPress={choisirCv} style={({ pressed }) => ({ alignItems: 'center', gap: 4, paddingVertical: 24, paddingHorizontal: 16, borderRadius: 16, borderWidth: 2, borderStyle: 'dashed', borderColor: cv ? C.bleu : C.regle, backgroundColor: pressed || cv ? C.bleu8 : C.feuille })}>
              <Text style={{ fontFamily: F.fort, fontSize: 17, color: C.bleu }}>{cv ? 'Changer de CV' : 'Choisir mon CV'}</Text>
              <Texte gris centre>{cv ? cv.name : 'PDF ou Word · 5 Mo maximum'}</Texte>
            </Pressable>
            <Champ libelle="Ton prénom" value={prenom} onChangeText={setPrenom} maxLength={60} autoComplete="given-name" textContentType="givenName" />
            <Champ libelle="Ton profil, en une ou deux phrases" value={profil} onChangeText={setProfil} multiline maxLength={500} placeholder="Ex. En BTS commerce, j’ai vendu en boutique pendant deux étés." aide="Des faits simples. Ta lettre s’appuie d’abord sur ton CV, puis sur cette phrase s’il est illisible. Une IA (DeepSeek, en Chine) peut l’écrire, sans ton nom ni tes coordonnées." />
            <Champ libelle="Trois compétences au plus" value={competences} onChangeText={setCompetences} placeholder="Ex. négociation, Excel, anglais" aide="Sépare-les par des virgules." />
            <Case coche={majeur} onPress={() => setMajeur(!majeur)}>J’ai 18 ans ou plus et je cherche en France.</Case>
          </>
        ) : null}
        {erreur ? <Texte fort style={{ color: C.danger }}>{erreur}</Texte> : null}
        <Bouton large titre={etape === TOTAL ? 'Relire ma recherche' : 'Continuer'} onPress={suivant} />
      </Entree>
    </Page>
  )
}
