import { type Href, router } from 'expo-router'
import { useCallback, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import { BandeauAuto } from '@/bandeau'
import { aReprendre } from '@/lib/brouillon'
import { useAuFocus } from '@/lib/focus'
import { envoyable, incertain, supabase, un } from '@/lib/supabase'
import { C, Carte, COCHE, Entree, Etat, F, FLECHE, Jauge, Lien, Page, Statut, Surtitre, Texte, Titre, toucher, Trace } from '@/ui'

const ETAPES = [
  ['dossier', 'Répondre au questionnaire'],
  ['recherche', 'Trouver les entreprises'],
  ['tri', 'Trier les entreprises'],
  ['contact', 'Trouver un contact'],
  ['message', 'Préparer un message'],
  ['gmail', 'Connecter Gmail'],
  ['lot', 'Valider un premier lot'],
]
type Suite = { titre: string; detail: string; bouton?: string; lien?: Href }
type Vue = { prenom: string; envoyees: number; file: string; incertaines: number; faites: Record<string, boolean>; suivante: string; suite: Suite; recentes: any[] }

// Les memes lectures que site/src/pages/app/accueil.astro.
async function lireAccueil(): Promise<Vue | null> {
  const [profils, recherches, envoyees, file, enCours, gmail, credits, recentes] = await Promise.all([
    supabase.from('candidate_profiles').select('id,first_name').order('created_at', { ascending: false }).limit(1),
    supabase.from('searches').select('id,status').order('created_at', { ascending: false }).limit(1),
    supabase.from('applications').select('id', { count: 'exact', head: true }).eq('status', 'sent'),
    supabase.from('delivery_jobs').select('id', { count: 'exact', head: true }).eq('status', 'queued'),
    supabase.from('delivery_jobs').select('id,status,locked_at').eq('status', 'sending'),
    supabase.from('gmail_connections').select('revoked_at').maybeSingle(),
    supabase.from('pack_entitlements').select('formule,credits_total,credits_used,starts_at,expires_at'),
    supabase.from('applications').select('id,status,sent_at,updated_at,search_companies(nom_usage,companies(name)),delivery_jobs(status,locked_at)').order('updated_at', { ascending: false }).limit(5),
  ])
  if ([profils, recherches, envoyees, file, enCours, gmail, credits, recentes].some((r) => r.error)) return null
  const profil = profils.data?.[0]
  const recherche = recherches.data?.[0]
  let lignes: any[] = []
  if (recherche) {
    const { data, error } = await supabase.from('search_companies').select('decision,contacts(verification_status),applications(id)').eq('search_id', recherche.id)
    if (error) return null
    lignes = data ?? []
  }
  const taches = (enCours.data ?? []) as any[]
  const incertaines = taches.filter(incertain).length
  const nbEnvoyees = envoyees.count ?? 0
  const nbFile = (file.count ?? 0) + taches.length - incertaines
  const details = [nbFile ? `${nbFile} en file d’envoi` : '', incertaines ? `${incertaines} à trancher` : ''].filter(Boolean)
  const faites: Record<string, boolean> = {
    dossier: Boolean(profil),
    recherche: recherche?.status === 'ready' && lignes.length > 0,
    tri: lignes.some((l) => l.decision === 'kept'),
    contact: lignes.some((l) => envoyable(un(l.contacts))),
    message: lignes.some((l) => un(l.applications)),
    gmail: Boolean(gmail.data && !gmail.data.revoked_at),
    lot: nbEnvoyees + nbFile + incertaines > 0,
  }
  const suivante = ETAPES.find(([id]) => !faites[id])?.[0] ?? 'fini'
  const maintenant = Date.now()
  const droits = (credits.data ?? []) as any[]
  const reste = droits.some((e) => Date.parse(e.starts_at) <= maintenant && Date.parse(e.expires_at) > maintenant && e.credits_total > e.credits_used)
  const suites: Record<string, Suite> = {
    dossier: { titre: 'Réponds au questionnaire', detail: 'Sept questions, une à la fois, pour savoir quelles entreprises viser.', bouton: 'Commencer', lien: '/dossier' },
    recherche: recherche?.status === 'running'
      ? { titre: 'Recherche en cours', detail: 'On lit le registre des entreprises. Reviens dans un instant.', bouton: 'Voir', lien: '/pour-toi' }
      : recherche?.status === 'ready'
        ? { titre: 'Aucune entreprise trouvée', detail: 'Refais le questionnaire en élargissant ta zone ou tes secteurs.', bouton: 'Recommencer', lien: '/dossier' }
        : { titre: 'Lance ta recherche', detail: 'On cherche les entreprises de tes secteurs, dans ta zone, qui emploient.', bouton: 'Lancer', lien: '/pour-toi' },
    tri: { titre: 'Trie tes entreprises', detail: 'Garde celles qui te parlent, écarte les autres.', bouton: 'Trier', lien: '/pour-toi' },
    contact: reste
      ? { titre: 'Trouve un contact', detail: 'On cherche l’adresse publiée par l’entreprise, du dirigeant au recrutement. Seules les adresses trouvées comptent.', bouton: 'Trouver', lien: '/pour-toi' }
      : { titre: 'Plus d’adresse disponible', detail: 'Les adresses de ta formule sont utilisées ou expirées. Tes entreprises restent gardées.' },
    message: { titre: 'Prépare un message', detail: 'On rédige ta lettre à partir de ton profil. Tu la relis avant tout envoi.', bouton: 'Préparer', lien: '/pour-toi' },
    gmail: { titre: 'Connecte ton Gmail', detail: 'Tes candidatures partiront de ton adresse. On ne lit jamais ta boîte.', bouton: 'Connecter', lien: '/reglages' },
    lot: { titre: 'Valide ton premier lot', detail: 'Relis tes lettres, puis choisis celles qui partent.', bouton: 'Relire', lien: '/pour-toi' },
    fini: { titre: 'Tes candidatures partent', detail: 'Suis leur envoi et prépare les suivantes.', bouton: 'Voir le suivi', lien: '/candidatures' },
  }
  return { prenom: profil?.first_name ?? '', envoyees: nbEnvoyees, file: details.length ? `${details.join(' · ')}.` : 'Aucune en attente d’envoi.', incertaines, faites, suivante, suite: suites[suivante], recentes: recentes.data ?? [] }
}

const LIBELLES: Record<string, string> = { draft: 'Brouillon', approved: 'En file d’envoi', queued: 'En file d’envoi', sent: 'Envoyée', failed: 'Échouée', cancelled: 'Annulée' }
function statutDe(c: any): [string, 'neutre' | 'bleue' | 'pleine' | 'marque'] {
  const tache = un(c.delivery_jobs)
  if (tache?.status === 'sending') return incertain(tache) ? ['À trancher', 'marque'] : ['Envoi en cours', 'bleue']
  return [LIBELLES[c.status] ?? c.status, c.status === 'sent' ? 'pleine' : ['approved', 'queued'].includes(c.status) ? 'bleue' : 'neutre']
}

export default function Accueil() {
  const [vue, setVue] = useState<Vue | null>(null)
  const [note, setNote] = useState('Chargement de ton espace…')
  useAuFocus(useCallback(() => {
    // L'application rouverte par le lien de connexion : le dossier commence reprend.
    if (aReprendre()) return router.dismissTo('/dossier')
    let courant = true
    lireAccueil().catch(() => null).then((lue) => {
      if (!courant) return
      setNote(lue ? '' : 'Ton espace n’a pas pu être chargé. Vérifie ta connexion.')
      if (lue) setVue(lue)
    })
    return () => { courant = false }
  }, []))

  const faites = vue ? ETAPES.filter(([id]) => vue.faites[id]).length : 0
  return (
    <Page haut={<BandeauAuto />}>
      <Entree style={{ gap: 4 }}>
        <Titre grand>{vue?.prenom ? `Bonjour, ${vue.prenom}.` : 'Bonjour.'}</Titre>
        <Texte gris style={{ fontSize: 17 }}>Voici où tu en es.</Texte>
      </Entree>
      <Etat>{note}</Etat>
      {vue ? (
        <>
          {vue.incertaines ? (
            <View style={{ backgroundColor: C.marqueur, borderRadius: 16, padding: 16 }}>
              <Texte>Un envoi est resté incertain : dis-nous si tu le retrouves dans tes messages envoyés.</Texte>
              <Lien titre="Trancher" onPress={() => router.push('/pour-toi')} />
            </View>
          ) : null}
          <Entree rang={1}>
            <View style={{ backgroundColor: C.bleu, borderRadius: 20, padding: 24, gap: 8 }}>
              <Text style={{ fontFamily: F.fort, fontSize: 15, letterSpacing: 0.7, textTransform: 'uppercase', color: C.feuille }}>Prochaine étape</Text>
              <Text style={{ fontFamily: F.titre, fontSize: 30, lineHeight: 33, letterSpacing: -0.7, color: C.feuille }}>{vue.suite.titre}</Text>
              <Texte style={{ color: C.feuille }}>{vue.suite.detail}</Texte>
              {vue.suite.bouton ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`${vue.suite.bouton} : ${vue.suite.titre}`} onPress={() => { toucher(); router.push(vue.suite.lien!) }}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, minHeight: 56, paddingLeft: 24, paddingRight: 8, borderRadius: 999, backgroundColor: C.feuille, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
                  <Text style={{ fontFamily: F.fort, fontSize: 17, color: C.bleu }}>{vue.suite.bouton}</Text>
                  <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: C.bleu, alignItems: 'center', justifyContent: 'center' }}><Trace d={FLECHE} boite={20} taille={18} epaisseur={2.2} couleur={C.feuille} /></View>
                </Pressable>
              ) : null}
            </View>
          </Entree>
          <Entree rang={2}>
            <Carte style={{ gap: 8 }}>
              <Surtitre>Candidatures envoyées</Surtitre>
              <Text style={{ fontFamily: F.titre, fontSize: 56, lineHeight: 60, color: C.encre }}>{vue.envoyees}</Text>
              <Texte gris>{vue.file}</Texte>
              <Lien titre="Voir le suivi" onPress={() => router.push('/candidatures')} />
            </Carte>
          </Entree>
          <Entree rang={3}>
            <Carte>
              <Surtitre>Ton parcours</Surtitre>
              <Text accessibilityLabel={`${faites} étapes faites sur ${ETAPES.length}`} style={{ fontFamily: F.titre, fontSize: 56, lineHeight: 60, color: C.encre }}>{faites}<Text style={{ fontSize: 28, color: C.encre2 }}> / {ETAPES.length}</Text></Text>
              <Jauge part={faites / ETAPES.length} />
              <View style={{ gap: 12 }}>
                {ETAPES.map(([id, libelle]) => {
                  const fait = vue.faites[id]
                  const suivante = vue.suivante === id
                  return (
                    <View key={id} accessible accessibilityLabel={`${libelle}, ${fait ? 'faite' : 'à faire'}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: fait ? 0 : 1.5, borderColor: suivante ? C.bleu : C.bordChamp, backgroundColor: fait ? C.bleu : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                        {fait ? <Trace d={COCHE} boite={18} taille={12} epaisseur={3} couleur={C.feuille} /> : null}
                      </View>
                      <Texte gris={!fait && !suivante} fort={suivante}>{libelle}</Texte>
                    </View>
                  )
                })}
              </View>
            </Carte>
          </Entree>
          <Entree rang={4} style={{ gap: 12 }}>
            <Surtitre>Candidatures récentes</Surtitre>
            {vue.recentes.length ? (
              <Carte style={{ paddingVertical: 4, gap: 0 }}>
                {vue.recentes.map((c, i) => {
                  const liaison = un(c.search_companies)
                  const [texte, teinte] = statutDe(c)
                  return (
                    <Pressable key={c.id} accessibilityRole="button" onPress={() => router.push('/candidatures')} style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, borderTopWidth: i ? 1 : 0, borderTopColor: C.bord }}>
                      <Texte fort style={{ flex: 1 }}>{liaison?.nom_usage || un(liaison?.companies)?.name || 'Entreprise'}</Texte>
                      <Statut teinte={teinte}>{texte}</Statut>
                    </Pressable>
                  )
                })}
              </Carte>
            ) : <Texte gris>Aucune candidature pour l’instant. Garde des entreprises pour préparer tes premières lettres.</Texte>}
          </Entree>
        </>
      ) : null}
    </Page>
  )
}
