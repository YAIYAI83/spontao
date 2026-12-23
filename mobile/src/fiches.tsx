import { useEffect, useState } from 'react'
import { Linking, Text, View } from 'react-native'

import { libelleAdresse } from '@/lib/adresses'
import { envoyable, incertain, messageErreur, supabase, un } from '@/lib/supabase'
import { Bouton, C, Carte, Case, Champ, Etat, F, Lien, Statut, Surligne, Surtitre, Texte } from '@/ui'
import { correctionsNonEnregistrees } from '../../site/src/lib/brouillon.js'
import { adresseAffichee, identiteEntreprise } from '../../site/src/lib/identite-entreprise.js'
import { RELANCE_INERTE_MS, texteConfirmationRelance, texteDuLot } from '../../site/src/lib/lots-ecran.js'

export type Actions = {
  decider: (ligne: any, decision: 'kept' | 'removed') => Promise<void>
  chercher: (ligne: any) => Promise<void>
  preparer: (ligne: any) => Promise<string>
  rpc: (nom: string, parametres: object) => Promise<string>
  selectionner: (id: string) => void
  corriger: (id: string, enSuspens: boolean) => void
}

const STATUTS: Record<string, [string, 'neutre' | 'bleue' | 'pleine']> = {
  approved: ['En file d’envoi', 'bleue'],
  queued: ['En file d’envoi', 'bleue'],
  sent: ['Envoyée', 'pleine'],
  failed: ['Échouée', 'neutre'],
  cancelled: ['Annulée', 'neutre'],
}

function Brouillon({ candidature, actions }: { candidature: any; actions: Actions }) {
  const [enregistre, setEnregistre] = useState({ subject: candidature.subject ?? '', body: candidature.body ?? '' })
  const [courant, setCourant] = useState(enregistre)
  const [etat, setEtat] = useState('')
  const [occupe, setOccupe] = useState(false)
  const modifie = correctionsNonEnregistrees(courant, enregistre, occupe)
  const { corriger } = actions
  useEffect(() => {
    corriger(candidature.id, modifie)
    return () => corriger(candidature.id, false)
  }, [candidature.id, modifie, corriger])

  async function enregistrer() {
    const envoye = courant
    setOccupe(true)
    setEtat('Enregistrement…')
    const { error } = await supabase.rpc('update_application_draft', { _application_id: candidature.id, _subject: envoye.subject, _body: envoye.body })
    setOccupe(false)
    if (error) return setEtat(messageErreur(error.message))
    setEnregistre(envoye)
    setEtat('Correction enregistrée.')
  }
  return (
    <View style={{ gap: 12 }}>
      <Champ libelle="Objet" value={courant.subject} onChangeText={(subject) => { setEtat(''); setCourant({ ...courant, subject }) }} />
      <Champ libelle="Message" multiline value={courant.body} onChangeText={(body) => { setEtat(''); setCourant({ ...courant, body }) }} style={{ minHeight: 220 }} />
      <Bouton contour titre="Enregistrer mes corrections" onPress={enregistrer} inactif={!modifie || occupe} />
      <Etat>{etat || (modifie ? 'Corrections non enregistrées : enregistre-les avant de valider le lot.' : '')}</Etat>
    </View>
  )
}

/** Une entreprise triee : son adresse, sa lettre, et la prochaine action. */
export function Fiche({ ligne, numero, recherche, issue, choisie, actions }: { ligne: any; numero: number; recherche: string; issue: string; choisie: boolean; actions: Actions }) {
  const [ouverte, setOuverte] = useState(false)
  const [etat, setEtat] = useState('')
  const [occupe, setOccupe] = useState(false)
  const societe = un(ligne.companies)
  const contact = un(ligne.contacts)
  const candidature = un(ligne.applications)
  const tache = un(candidature?.delivery_jobs)
  const identite = identiteEntreprise(ligne, societe)
  const gardee = ligne.decision === 'kept'
  const adresse = envoyable(contact)
  const statut = tache?.status === 'sending' && !incertain(tache) ? (['Envoi en cours', 'bleue'] as const) : STATUTS[candidature?.status]
  const portail = /^https?:\/\//.test(ligne.portail_url ?? '') ? ligne.portail_url : ''

  async function faire(attente: string, action: () => Promise<string | void>) {
    setOccupe(true)
    setEtat(attente)
    const fin = await action().catch(() => 'La connexion a été coupée. Réessaie dans un instant.')
    setEtat(fin || '')
    setOccupe(false)
  }
  return (
    <Carte style={{ borderRadius: 16, paddingVertical: 20, paddingHorizontal: 20, gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: C.bleu, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontFamily: F.fort, fontSize: 15, color: C.feuille }}>{numero}</Text></View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontFamily: F.titre, fontSize: 23, lineHeight: 26, color: C.encre }}>{identite.nom}</Text>
          {identite.activite ? <Texte fort>{identite.activite}</Texte> : null}
          <Texte gris style={{ fontSize: 15 }}>{adresseAffichee(societe)}</Texte>
        </View>
      </View>
      {statut ? <Statut teinte={statut[1]}>{statut[0]}</Statut> : null}
      {adresse ? <Texte>{libelleAdresse(contact)}</Texte> : null}
      {gardee && !adresse && portail ? <><Texte>Cette entreprise recrute par son site carrières : pas d’envoi par e-mail, rien n’est décompté.</Texte><Lien titre="Postuler sur son site" onPress={() => Linking.openURL(portail)} /></> : null}
      {gardee && !adresse && !portail && ligne.sans_adresse_le ? <Texte>Aucune adresse trouvée pour cette entreprise : rien n’est décompté.</Texte> : null}
      {recherche ? <Surligne mode="anime" bas={2} hauteur={0.5}><Texte fort>{recherche}</Texte></Surligne> : <Etat>{issue}</Etat>}

      {incertain(tache) ? (
        <View style={{ gap: 12, padding: 16, borderRadius: 16, backgroundColor: C.marqueurClair }}>
          <Texte fort>Cet envoi est resté incertain.</Texte>
          <Texte>Ouvre tes messages envoyés dans Gmail : y vois-tu cette candidature ? Spontao ne lit jamais ta boîte.</Texte>
          <Bouton titre="Oui, elle est partie" inactif={occupe} onPress={() => faire('Enregistrement…', () => actions.rpc('resolve_uncertain_send', { _job_id: tache.id, _found_in_sent: true, _stuck_for: '15 minutes' }))} />
          <Bouton contour titre="Non, je ne la vois pas" inactif={occupe} onPress={() => faire('Enregistrement…', () => actions.rpc('resolve_uncertain_send', { _job_id: tache.id, _found_in_sent: false, _stuck_for: '15 minutes' }))} />
        </View>
      ) : null}

      {candidature?.status === 'draft' ? (
        <>
          <Lien titre={ouverte ? 'Replier la lettre' : 'Relire la lettre'} onPress={() => setOuverte(!ouverte)} />
          {/* Repliee, la lettre reste montee : une correction en cours n'est pas perdue. */}
          <View style={ouverte ? undefined : { display: 'none' }}><Brouillon key={candidature.id} candidature={candidature} actions={actions} /></View>
          <Case coche={choisie} onPress={() => actions.selectionner(candidature.id)}>Ajouter au prochain lot</Case>
        </>
      ) : null}
      {candidature?.status === 'sent' ? (
        <><Lien titre={ouverte ? 'Replier la lettre' : 'Voir la lettre envoyée'} onPress={() => setOuverte(!ouverte)} />{ouverte ? <><Texte fort>{candidature.subject}</Texte><Texte>{candidature.body}</Texte></> : null}</>
      ) : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {gardee && adresse && !candidature ? <Bouton titre="Préparer le message" inactif={occupe} onPress={() => faire('Préparation du message…', () => actions.preparer(ligne))} /> : null}
        {gardee && !adresse && !portail && !ligne.sans_adresse_le ? <Bouton titre="Trouver le contact" inactif={occupe || Boolean(recherche)} onPress={() => { actions.chercher(ligne) }} /> : null}
        {['cancelled', 'failed'].includes(candidature?.status) ? <Bouton titre="Reprendre ce message" inactif={occupe} onPress={() => faire('Reprise du message…', () => actions.rpc('resume_applications', { _application_ids: [candidature.id] }))} /> : null}
        {!candidature && !recherche ? <Bouton contour titre={gardee ? 'Écarter' : 'Garder'} inactif={occupe} onPress={() => faire('', () => actions.decider(ligne, gardee ? 'removed' : 'kept'))} /> : null}
      </View>
      <Etat>{etat}</Etat>
    </Carte>
  )
}

/** Les cinq derniers lots : ou ils en sont, les interrompre, les relancer. */
export function Lots({ lots, interrompre, relancer }: { lots: any[]; interrompre: (id: string) => Promise<void>; relancer: (lot: any) => Promise<void> }) {
  const [confirmer, setConfirmer] = useState('')
  const [occupe, setOccupe] = useState('')
  const [inerte, setInerte] = useState('')
  useEffect(() => {
    if (!inerte) return
    const minuteur = setTimeout(() => setInerte(''), RELANCE_INERTE_MS)
    return () => clearTimeout(minuteur)
  }, [inerte])
  if (!lots.length) return null
  return (
    <Carte style={{ gap: 0 }}>
      <Surtitre>Tes derniers lots</Surtitre>
      {lots.map((lot, i) => {
        const id = String(lot.id)
        const texte = texteDuLot(lot)
        const agir = async (action: () => Promise<void>) => { setOccupe(id); await action(); setOccupe('') }
        return (
          <View key={id} style={{ gap: 8, paddingVertical: 16, borderTopWidth: i ? 1 : 0, borderTopColor: C.bord }}>
            <Texte fort>{texte.titre}</Texte>
            <Texte gris>{texte.quand}</Texte>
            {texte.notes.map((n: string) => <Texte key={n} style={{ fontSize: 15 }}>{n}</Texte>)}
            {confirmer === id ? (
              <>
                <Texte fort>{texteConfirmationRelance(lot.a_relancer)}</Texte>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Bouton contour titre="Annuler" onPress={() => setConfirmer('')} />
                  <Bouton titre="Oui, relancer" inactif={occupe === id} onPress={() => agir(async () => { await relancer(lot); setConfirmer('') })} />
                </View>
              </>
            ) : texte.action ? (
              <Bouton contour titre={texte.action.libelle} inactif={occupe === id || (inerte === id && texte.action.type === 'relancer')}
                onPress={() => (texte.action!.type === 'relancer' ? setConfirmer(id) : agir(async () => { await interrompre(id); setInerte(id) }))} />
            ) : null}
          </View>
        )
      })}
    </Carte>
  )
}
