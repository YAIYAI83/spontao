import * as DocumentPicker from 'expo-document-picker'
import { router } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'

import { BandeauAuto } from '@/bandeau'
import { useAuFocus } from '@/lib/focus'
import { useSession } from '@/lib/session'
import { supabase, TYPES_CV } from '@/lib/supabase'
import { Bouton, C, Carte, Champ, Entree, Etat, F, Jauge, Page, Surtitre, Texte, Titre } from '@/ui'
import { TAILLES } from '../../../../site/src/donnees/questionnaire.js'

const CONTRATS: Record<string, string> = { stage: 'Stage', alternance: 'Alternance', premier_emploi: 'Premier emploi' }

export default function Profil() {
  const { session } = useSession()
  const [profil, setProfil] = useState<any>(undefined)
  const [note, setNote] = useState('Chargement…')
  const [prenom, setPrenom] = useState('')
  const [presentation, setPresentation] = useState('')
  const [competences, setCompetences] = useState(['', '', ''])
  const [etat, setEtat] = useState('')
  const [etatCv, setEtatCv] = useState('')
  const [occupe, setOccupe] = useState(false)
  const rempli = useRef('')

  useAuFocus(useCallback(() => {
    supabase.from('candidate_profiles').select('id,first_name,profile_summary,skills,cv_path,cv_original_name,contract,target_role,target_roles,city,radius_km,nationwide,company_size,available_from').order('created_at', { ascending: false }).limit(1).then(({ data, error }) => {
      if (error) return setNote('Ton profil n’a pas pu être chargé. Vérifie ta connexion.')
      const p: any = data?.[0] ?? null
      setNote('')
      setProfil(p)
      // Une saisie en cours survit au passage sur un autre onglet.
      if (p && rempli.current !== p.id) {
        rempli.current = p.id
        setPrenom(p.first_name ?? '')
        setPresentation(p.profile_summary ?? '')
        setCompetences([0, 1, 2].map((i) => p.skills?.[i] ?? ''))
      }
    })
  }, []))

  async function enregistrer() {
    if (prenom.trim().length < 2) return setEtat('Indique ton prénom.')
    if (presentation.trim().length < 20) return setEtat('Ta présentation demande 20 caractères au moins.')
    const modifications = { first_name: prenom.trim(), profile_summary: presentation.trim(), skills: [...new Set(competences.map((c) => c.trim()).filter(Boolean))] }
    setOccupe(true)
    setEtat('Enregistrement…')
    const { error } = await supabase.from('candidate_profiles').update(modifications).eq('id', profil.id)
    setOccupe(false)
    if (error) return setEtat('Ton profil n’a pas pu être enregistré. Réessaie dans un instant.')
    setProfil({ ...profil, ...modifications })
    setEtat('Enregistré. Tes prochaines lettres utiliseront ces informations ; celles déjà préparées ne changent pas.')
  }

  async function remplacerCv() {
    const resultat = await DocumentPicker.getDocumentAsync({ type: Object.values(TYPES_CV), copyToCacheDirectory: true })
    if (resultat.canceled) return
    const cv = resultat.assets[0]
    const extension = cv.name.split('.').pop()?.toLowerCase() ?? ''
    if (!TYPES_CV[extension]) return setEtatCv('Seuls les PDF et les fichiers Word sont acceptés.')
    if ((cv.size ?? 0) > 5 * 1024 * 1024) return setEtatCv('Ce fichier dépasse 5 Mo.')
    setOccupe(true)
    setEtatCv('Dépôt du CV dans ton espace privé…')
    const fini = (message: string) => { setEtatCv(message); setOccupe(false) }
    try {
      const chemin = `${session?.user.id}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}.${extension}`
      const contenu = Platform.OS === 'web' && cv.file ? cv.file : await (await fetch(cv.uri)).arrayBuffer()
      const depot = await supabase.storage.from('cvs').upload(chemin, contenu, { contentType: TYPES_CV[extension], upsert: false })
      if (depot.error) return fini('Le CV n’a pas pu être déposé. Réessaie dans quelques minutes.')
      const ancien = profil.cv_path
      const { error } = await supabase.from('candidate_profiles').update({ cv_path: chemin, cv_original_name: cv.name }).eq('id', profil.id)
      if (error) {
        await supabase.storage.from('cvs').remove([chemin])
        return fini('Le CV n’a pas été enregistré. Réessaie dans quelques minutes.')
      }
      setProfil({ ...profil, cv_path: chemin, cv_original_name: cv.name })
      // L'ancien fichier reste tant qu'un envoi peut encore le joindre.
      const { count } = await supabase.from('delivery_jobs').select('id', { count: 'exact', head: true }).in('status', ['queued', 'sending'])
      if (ancien && ancien !== chemin && count === 0) await supabase.storage.from('cvs').remove([ancien])
      fini('CV enregistré. Il sera joint à tes prochains envois.')
    } catch {
      fini('La connexion a été coupée. Vérifie le CV affiché ici avant de recommencer.')
    }
  }

  const criteres: [boolean, string][] = profil ? [
    [Boolean(profil.first_name), 'ton prénom'],
    [String(profil.profile_summary ?? '').length >= 20, 'ta présentation'],
    [(profil.skills ?? []).length > 0, 'au moins une compétence'],
    [Boolean(profil.cv_path), 'ton CV'],
    [(profil.target_roles ?? []).length > 0 && Boolean(profil.city), 'ton métier et ta ville'],
  ] : []
  const faits = criteres.filter(([ok]) => ok).length
  const manquants = criteres.filter(([ok]) => !ok).map(([, m]) => m)
  const objectifs = profil ? [
    ['Contrat', CONTRATS[profil.contract] || profil.contract || '—'],
    ['Métiers', (profil.target_roles ?? []).join(', ') || profil.target_role || '—'],
    ['Zone', profil.nationwide ? 'France entière' : `${profil.city}${profil.radius_km ? `, ${profil.radius_km} km autour` : ''}`],
    ['Taille', TAILLES.find((t: any) => t.id === profil.company_size)?.libelle || 'Peu importe'],
    ['Disponible', profil.available_from ? new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${profil.available_from}T00:00:00Z`)) : '—'],
  ] : []

  return (
    <Page haut={<BandeauAuto />}>
      <Entree style={{ gap: 4 }}>
        <Titre>Mon profil</Titre>
        <Texte gris style={{ fontSize: 17 }}>{session?.user.email}</Texte>
      </Entree>
      <Etat>{note}</Etat>
      {profil === null ? (
        <Carte><Texte>Pas encore de profil. Le questionnaire le crée en sept questions.</Texte><Bouton large titre="Répondre au questionnaire" onPress={() => router.push('/dossier')} /></Carte>
      ) : null}
      {profil ? (
        <>
          <Entree rang={1}>
            <Carte>
              <Surtitre>Profil complété</Surtitre>
              <Text style={{ fontFamily: F.titre, fontSize: 48, lineHeight: 52, color: C.encre }}>{Math.round((faits / criteres.length) * 100)} %</Text>
              <Jauge part={faits / criteres.length} />
              <Texte>{manquants.length ? `Il manque ${manquants.join(', ')}.` : 'Tout est prêt pour tes lettres.'}</Texte>
            </Carte>
          </Entree>
          <Entree rang={2}>
            <Carte>
              <Surtitre>Ce que ta lettre dit de toi</Surtitre>
              <Champ libelle="Prénom" value={prenom} onChangeText={setPrenom} maxLength={60} />
              <Champ libelle="Ta présentation en une ou deux phrases" multiline maxLength={500} value={presentation} onChangeText={setPresentation} aide="Ta lettre s’appuie d’abord sur ton CV. Cette phrase sert s’il est illisible (scan, ancien Word) et en mode automatique. Une IA (DeepSeek, en Chine) peut l’écrire, sans ton nom ni tes coordonnées." />
              <View style={{ gap: 8 }}>
                <Texte fort>Tes compétences (3 au plus)</Texte>
                {competences.map((c, i) => <Champ key={i} libelle="" accessibilityLabel={`Compétence ${i + 1}`} maxLength={80} value={c} onChangeText={(v) => setCompetences(competences.map((x, j) => (j === i ? v : x)))} />)}
              </View>
              <Bouton titre="Enregistrer" onPress={enregistrer} inactif={occupe} />
              <Etat>{etat}</Etat>
            </Carte>
          </Entree>
          <Entree rang={3}>
            <Carte>
              <Surtitre>Mon CV</Surtitre>
              <Texte>Tes lettres reprennent son contenu, et il est joint à chaque candidature. Actuel : <Text style={{ fontFamily: F.fort }}>{profil.cv_original_name || '—'}</Text></Texte>
              <Bouton contour titre="Remplacer mon CV" onPress={remplacerCv} inactif={occupe} />
              <Texte gris style={{ fontSize: 15 }}>PDF ou Word, 5 Mo au plus.</Texte>
              <Etat>{etatCv}</Etat>
            </Carte>
          </Entree>
          <Entree rang={4}>
            <Carte>
              <Surtitre>Mes objectifs</Surtitre>
              <View>
                {objectifs.map(([terme, valeur], i) => (
                  <View key={terme} style={{ flexDirection: 'row', gap: 16, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: C.bord }}>
                    <Texte gris style={{ width: 90 }}>{terme}</Texte><Texte fort style={{ flex: 1 }}>{valeur}</Texte>
                  </View>
                ))}
              </View>
              <Texte>Changer de métier, de ville ou de contrat relance une nouvelle recherche.</Texte>
              <Bouton contour titre="Modifier mes objectifs" onPress={() => router.push('/dossier')} />
            </Carte>
          </Entree>
        </>
      ) : null}
    </Page>
  )
}
