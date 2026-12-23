import { createClient } from 'npm:@supabase/supabase-js@2'

import { composeApplicationDraft, moisLisible, nomPourLettre } from '../_shared/application-draft.mjs'
import { creerResolveurDns } from '../_shared/dns.mjs'
import { cvSansIdentite, faitsDuCv, lignesDuCv } from '../_shared/lecture-cv.mjs'
import { configurationLettreIa, lettreParIa } from '../_shared/lettre-ia.mjs'
import {
  configurationRedactionIa,
  domaineDuCourriel,
  phrasePourLettre,
} from '../_shared/redaction-ia.mjs'
import {
  corsHeaders,
  jsonResponse,
  publicError,
  readBearerToken,
  readJsonBody,
  requireUuid,
} from '../_shared/request-guards.mjs'

function requiredEnvironment(name: string) {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`missing_environment:${name}`)
  return value
}

// contacts et applications sont uniques par search_company : PostgREST les
// rend comme un objet, pas une liste.
// deno-lint-ignore no-explicit-any
function enListe(valeur: any): any[] {
  return Array.isArray(valeur) ? valeur : valeur ? [valeur] : []
}

// DNS du système d'abord ; dns.mjs passe au DNS sur HTTPS quand il échoue.
const resolutionNative = (nom: string, type: string) => Deno.resolveDns(nom, type as Deno.RecordType)

// Les lignes du CV et ses faits, ou null : fichier absent, scanné, ancien .doc ou illisible.
// Lu avec les droits de la personne. Les lecteurs sont importés ici pour qu'une
// panne de leur côté laisse la lettre du questionnaire, jamais une erreur. On
// ne journalise qu'un code, jamais le contenu.
// deno-lint-ignore no-explicit-any
async function lireCv(client: any, chemin: string | null, metier: string) {
  if (!chemin) return null
  try {
    const { data, error } = await client.storage.from('cvs').download(chemin)
    if (error || !data) throw new Error('telechargement')
    const [{ getDocumentProxy }, { unzipSync }] = await Promise.all([
      import('npm:unpdf@3.1.0'),
      import('npm:fflate@0.8.4'),
    ])
    const lignes = await lignesDuCv(new Uint8Array(await data.arrayBuffer()), {
      ouvrirPdf: getDocumentProxy,
      dezipper: unzipSync,
    })
    const faits = faitsDuCv(lignes, { metier })
    console.log('prepare-application cv', faits ? 'lu' : lignes.length ? 'sans_rubrique' : 'sans_texte')
    return { lignes, faits }
  } catch (erreur) {
    console.error('prepare-application cv', (erreur as Error)?.name || 'erreur')
    return null
  }
}

Deno.serve(async (request) => {
  const cors = corsHeaders(
    request.headers.get('origin'),
    Deno.env.get('ALLOWED_ORIGINS') || '',
  )
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, cors)

  try {
    const supabaseUrl = requiredEnvironment('SUPABASE_URL')
    const anonKey = requiredEnvironment('SUPABASE_ANON_KEY')
    const serviceKey = requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY')
    const accessToken = readBearerToken(request.headers.get('authorization'))
    const body = await readJsonBody(request)
    const searchCompanyId = requireUuid(body.searchCompanyId, 'search_company_id')

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const serviceClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: userData, error: userError } = await userClient.auth.getUser(accessToken)
    if (userError || !userData.user) throw new TypeError('authorization_required')

    const { data: link, error: linkError } = await userClient
      .from('search_companies')
      .select(`
        id,
        decision,
        activite,
        nom_usage,
        presentation,
        relevance_reason,
        companies(name,website_url,siren),
        contacts(id,email,person_name,verification_status,source_url),
        applications(id,status),
        searches(candidate_profiles(first_name,target_role,contract,profile_summary,available_from,skills,cv_path))
      `)
      .eq('id', searchCompanyId)
      .single()
    if (linkError || !link) throw new Error('search_company_not_found')
    if (link.decision !== 'kept') throw new TypeError('search_company_not_ready')

    const contactRows = enListe(link.contacts)
    // Une adresse publiée par l'entreprise est envoyable (vérification
    // facultative pendant la bêta) ; une adresse vérifiée l'est aussi.
    const contact = contactRows.find((row) => ['verified', 'published'].includes(row.verification_status))
    if (!contact) throw new TypeError('search_company_not_ready')

    // Lue comme une liste vide, une candidature déjà validée aurait été
    // réécrite en brouillon : le verrou dépend de cette lecture.
    const applicationRows = enListe(link.applications)
    const existingApplication = applicationRows[0]
    if (existingApplication && existingApplication.status !== 'draft') {
      throw new TypeError('application_already_locked')
    }

    const company = Array.isArray(link.companies) ? link.companies[0] : link.companies
    const search = Array.isArray(link.searches) ? link.searches[0] : link.searches
    const profile = Array.isArray(search?.candidate_profiles)
      ? search.candidate_profiles[0]
      : search?.candidate_profiles

    // deno-lint-ignore no-explicit-any
    let cv: any = null
    let ecriteParIa = false
    const composer = (phraseEntreprise: string | null) => composeApplicationDraft({
      candidate: {
        firstName: profile?.first_name,
        targetRole: profile?.target_role,
        contract: profile?.contract,
        profileSentence: profile?.profile_summary,
        availableFrom: moisLisible(profile?.available_from),
        skills: profile?.skills,
      },
      company: {
        name: nomPourLettre(link.nom_usage, company?.name),
        relevanceReason: link.relevance_reason,
      },
      contact: { name: contact.person_name },
      phraseEntreprise,
      cv,
    })
    // La lettre modèle d'abord : un profil trop pauvre est refusé avant toute
    // lecture de site ou dépense chez un fournisseur d'IA.
    let draft = composer(null)
    // Un brouillon existant n'est jamais réécrit : inutile de relire le CV.
    if (!existingApplication) {
      const lu = await lireCv(userClient, profile?.cv_path, profile?.target_role || '')
      cv = lu?.faits ?? null
      if (cv) draft = composer(null)

      // L'objet et le message par IA (lettre-ia.mjs), éteints tant que
      // LETTRE_IA n'est pas « oui ». Une panne ou un refus laisse la lettre
      // ci-dessus. Le journal ne porte qu'un code et des nombres de jetons.
      const configuration = configurationLettreIa((nom: string) => Deno.env.get(nom), userData.user.id)
      const texteCv = configuration && lu ? cvSansIdentite(lu.lignes, { prenom: profile?.first_name }) : null
      if (configuration && lu && !texteCv) console.log('prepare-application lettre_ia identite_ou_rubriques_introuvables')
      if (configuration && texteCv) {
        const { code, lettre, jetons } = await lettreParIa({
          configuration,
          cv: texteCv,
          candidat: {
            prenom: profile?.first_name,
            metier: profile?.target_role,
            contrat: profile?.contract,
            disponibilite: moisLisible(profile?.available_from),
          },
          entreprise: { nom: nomPourLettre(link.nom_usage, company?.name), activite: link.activite, presentation: link.presentation },
          contact: { nom: contact.person_name },
        })
        console.log('prepare-application lettre_ia', code, jetons.join('+'))
        if (lettre) {
          draft = { ...draft, ...lettre }
          ecriteParIa = true
        }
      }
    }

    // Rédaction par IA : éteinte tant que REDACTION_IA n'est pas « oui » avec
    // une clé payante (redaction-ia.mjs). Seulement ici, pour un premier
    // brouillon que la personne relit et valide : jamais dans auto-prepare. Un
    // brouillon existant n'est jamais réécrit, l'appel serait payé pour rien.
    // Le SIREN sert à écarter un entrepreneur individuel, dont le nom est celui
    // d'une personne. Toute panne laisse la lettre modèle ; on ne journalise
    // qu'un code.
    const redaction = configurationRedactionIa((nom: string) => Deno.env.get(nom))
    if (redaction && !existingApplication && !ecriteParIa) {
      const issue = await phrasePourLettre({
        configuration: redaction,
        entreprise: { nom: company?.name, siren: company?.siren },
        candidat: { metier: profile?.target_role, contrat: profile?.contract, competences: profile?.skills },
        sources: {
          sourceUrl: contact.source_url,
          siteUrl: company?.website_url,
          domaineCourriel: domaineDuCourriel(contact.email),
        },
      }, { resolveur: creerResolveurDns({ natif: resolutionNative }) })
      console.log('prepare-application redaction_ia', issue.code, issue.pagesLues)
      if (issue.phrase) draft = composer(issue.phrase)
    }

    const row = {
      user_id: userData.user.id,
      search_company_id: searchCompanyId,
      contact_id: contact.id,
      subject: draft.subject,
      body: draft.body,
      status: 'draft',
    }
    // Une seconde préparation ne doit jamais réécrire une correction déjà
    // enregistrée, ni ramener en brouillon un message approuvé entre-temps.
    const { error: saveError } = await serviceClient
      .from('applications')
      .upsert(row, { onConflict: 'search_company_id', ignoreDuplicates: true })
    if (saveError) throw saveError

    const { data: saved, error: readError } = await userClient
      .from('applications')
      .select('id,subject,body,status')
      .eq('search_company_id', searchCompanyId)
      .single()
    if (readError || !saved) throw readError || new Error('application_save_failed')
    if (saved.status !== 'draft') throw new TypeError('application_already_locked')

    return jsonResponse(saved, 200, cors)
  } catch (error) {
    const response = publicError(error)
    return jsonResponse({ error: response.code }, response.status, cors)
  }
})
