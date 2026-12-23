import { router } from 'expo-router'
import { useCallback, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import { BandeauAuto } from '@/bandeau'
import { useAuFocus } from '@/lib/focus'
import { supabase, un } from '@/lib/supabase'
import { Bouton, C, Carte, Entree, Etat, F, Page, Pastilles, SousTitre, Statut, Texte, Titre } from '@/ui'

type Teinte = 'neutre' | 'bleue' | 'pleine' | 'marque'
const COLONNES: [string, string, Teinte][] = [
  ['brouillon', 'Brouillon', 'neutre'],
  ['file', 'En file d’envoi', 'bleue'],
  ['envoyee', 'Envoyée', 'pleine'],
  ['reponse', 'Réponse', 'marque'],
  ['entretien', 'Entretien', 'marque'],
  ['acceptee', 'Acceptée', 'marque'],
  ['refusee', 'Refusée', 'neutre'],
  ['arretee', 'Arrêtée', 'neutre'],
]
const SUITES = [
  { id: '', libelle: 'Sans nouvelle' },
  { id: 'reponse', libelle: 'Réponse reçue' },
  { id: 'entretien', libelle: 'Entretien' },
  { id: 'acceptee', libelle: 'Acceptée' },
  { id: 'refusee', libelle: 'Refusée' },
]
function colonneDe(c: any) {
  if (c.status === 'draft') return 'brouillon'
  if (['failed', 'cancelled'].includes(c.status)) return 'arretee'
  return c.status === 'sent' ? c.suivi || 'envoyee' : 'file'
}
const dateCourte = (v?: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' }).format(new Date(v)) : '')

function Candidature({ c, enregistrer }: { c: any; enregistrer: (id: string, suivi: string) => void }) {
  const [ouverte, setOuverte] = useState(false)
  const liaison = un(c.search_companies)
  const societe = un(liaison?.companies)
  const [, libelle, teinte] = COLONNES.find(([id]) => id === colonneDe(c)) ?? COLONNES[0]
  const envoyee = c.status === 'sent'
  return (
    <Carte style={{ borderRadius: 16, paddingVertical: 16, paddingHorizontal: 20, gap: 8 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ fontFamily: F.fort, fontSize: 18, color: C.encre, flexShrink: 1 }}>{liaison?.nom_usage || societe?.name || 'Entreprise'}</Text>
        <Statut teinte={teinte}>{libelle}</Statut>
      </View>
      <Texte gris style={{ fontSize: 15 }}>{[societe?.city, un(c.contacts)?.email, dateCourte(c.sent_at || c.updated_at)].filter(Boolean).join(' · ')}</Texte>
      {envoyee && ouverte ? <Pastilles unique options={SUITES} valeurs={[c.suivi || '']} onToggle={(id) => { setOuverte(false); enregistrer(c.id, id) }} /> : null}
      {envoyee
        ? <Bouton contour titre={ouverte ? 'Fermer' : 'Indiquer la suite'} onPress={() => setOuverte(!ouverte)} />
        : <Bouton contour titre={c.status === 'draft' ? 'Relire la lettre' : 'Voir'} onPress={() => router.push('/pour-toi')} />}
    </Carte>
  )
}

export default function Candidatures() {
  const [liste, setListe] = useState<any[] | null>(null)
  const [etat, setEtat] = useState('Chargement…')
  const [vue, setVue] = useState(() => (globalThis.localStorage.getItem('spontaneo-vue-candidatures') === 'colonnes' ? 'colonnes' : 'liste'))

  const charger = useCallback(async (message = '') => {
    const { data, error } = await supabase.from('applications').select('id,status,suivi,sent_at,updated_at,search_companies(search_id,nom_usage,companies(name,city)),contacts(email)').order('updated_at', { ascending: false })
    if (error) return setEtat('Tes candidatures n’ont pas pu être chargées. Vérifie ta connexion.')
    setListe(data ?? [])
    setEtat(message)
  }, [])
  useAuFocus(useCallback(() => { charger() }, [charger]))

  async function enregistrer(id: string, suivi: string) {
    setEtat('Enregistrement…')
    const { error } = await supabase.rpc('set_application_followup', { _application_id: id, _suivi: suivi || null })
    if (error) setEtat('Le suivi n’a pas pu être enregistré. Réessaie dans un instant.')
    else await charger('Suivi enregistré.')
  }

  const envoyees = liste?.filter((c) => c.status === 'sent').length ?? 0
  const s = (n: number) => (n > 1 ? 's' : '')
  return (
    <Page haut={<BandeauAuto />}>
      <Entree style={{ gap: 8 }}>
        <Titre>Mes candidatures</Titre>
        {liste ? <Texte gris style={{ fontSize: 17 }}>{liste.length ? `${liste.length} candidature${s(liste.length)}, dont ${envoyees} envoyée${s(envoyees)}.` : 'Tes candidatures apparaîtront ici.'}</Texte> : null}
      </Entree>
      <Etat>{etat}</Etat>
      {liste?.length ? (
        <>
          <Pastilles unique options={[{ id: 'liste', libelle: 'Liste' }, { id: 'colonnes', libelle: 'Colonnes' }]} valeurs={[vue]} onToggle={(v) => { globalThis.localStorage.setItem('spontaneo-vue-candidatures', v); setVue(v) }} />
          <Texte gris>Une entreprise t’a répondu ? Indique-le sur la candidature : c’est toi qui tiens ce suivi, Spontao ne lit jamais ta boîte Gmail.</Texte>
          {vue === 'liste'
            ? liste.map((c, i) => <Entree key={c.id} rang={Math.min(i, 6)}><Candidature c={c} enregistrer={enregistrer} /></Entree>)
            : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} snapToInterval={296} decelerationRate="fast" style={{ marginHorizontal: -24 }} contentContainerStyle={{ gap: 16, paddingHorizontal: 24 }}>
                {COLONNES.map(([id, titre]) => {
                  const dans = liste.filter((c) => colonneDe(c) === id)
                  return (
                    <View key={id} style={{ width: 280, gap: 12, padding: 12, borderRadius: 20, backgroundColor: C.gris8 }}>
                      <SousTitre>{titre} {dans.length}</SousTitre>
                      {dans.map((c) => <Candidature key={c.id} c={c} enregistrer={enregistrer} />)}
                    </View>
                  )
                })}
              </ScrollView>
            )}
        </>
      ) : null}
      {liste && !liste.length ? (
        <Carte>
          <Texte>Aucune candidature pour l’instant. Garde des entreprises, trouve leur contact et prépare ta lettre : elle apparaîtra ici.</Texte>
          <Bouton titre="Voir mes entreprises" onPress={() => router.push('/pour-toi')} />
        </Carte>
      ) : null}
    </Page>
  )
}
