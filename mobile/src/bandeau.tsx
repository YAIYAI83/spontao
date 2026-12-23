import { useCallback, useState } from 'react'
import { View } from 'react-native'

import { useAuFocus } from '@/lib/focus'
import { supabase, un } from '@/lib/supabase'
import { Bouton, C, Lien, Texte } from '@/ui'

/** Le mode automatique se voit sur chaque onglet : le lot du soir et la pause. */
export function BandeauAuto() {
  const [actif, setActif] = useState(false)
  const [lot, setLot] = useState<{ id: string; noms: string[] } | null>(null)
  const [message, setMessage] = useState('')
  const [ouvert, setOuvert] = useState(false)

  const charger = useCallback(async () => {
    // La visite est notee : sept jours sans visite arretent le mode automatique.
    await supabase.rpc('note_visit')
    const { data } = await supabase.from('auto_send_settings').select('actif').maybeSingle()
    setActif(Boolean(data?.actif))
    if (!data?.actif) return
    const { data: lots } = await supabase.from('send_batches').select('id,part_le,batch_items(position,applications(search_companies(companies(name))))').eq('origine', 'auto').eq('status', 'draft').order('part_le').limit(1)
    const premier: any = lots?.[0]
    setLot(premier ? {
      id: premier.id,
      noms: [...(premier.batch_items ?? [])].sort((a: any, b: any) => a.position - b.position).map((i: any) => un(un(un(i.applications)?.search_companies)?.companies)?.name).filter(Boolean),
    } : null)
  }, [])
  useAuFocus(useCallback(() => { charger().catch(() => {}) }, [charger]))
  if (!actif) return null

  async function annuler() {
    if (!lot) return
    const { error } = await supabase.rpc('cancel_auto_batch', { _batch_id: lot.id })
    setMessage(error ? 'Le lot n’a pas pu être annulé. Réessaie dans un instant.' : 'Lot de ce soir annulé. Rien ne part aujourd’hui.')
    if (!error) setLot(null)
  }
  async function pause() {
    const { error } = await supabase.rpc('pause_auto_send')
    if (error) setMessage('La pause n’a pas pu être enregistrée. Réessaie dans un instant.')
    else setActif(false)
  }
  const n = lot?.noms.length ?? 0
  return (
    <View style={{ backgroundColor: C.marqueur, paddingHorizontal: 24, paddingVertical: 12, gap: 8 }}>
      <Texte fort>{message || (n ? `Mode automatique : ${n} candidature${n > 1 ? 's partent' : ' part'} ce soir à 18 h.` : 'Mode automatique actif. Ton prochain lot sera préparé demain matin.')}</Texte>
      {n ? <Lien titre={ouvert ? 'Masquer le lot' : 'Voir le lot'} onPress={() => setOuvert(!ouvert)} /> : null}
      {ouvert ? lot?.noms.map((nom, i) => <Texte key={i}>{nom}</Texte>) : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {lot ? <Bouton contour titre="Annuler ce soir" onPress={annuler} /> : null}
        <Bouton contour titre="Pause" onPress={pause} />
      </View>
    </View>
  )
}
