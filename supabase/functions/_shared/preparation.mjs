// Préparation des adresses en arrière-plan (migration 036) : ce que font le
// travailleur preparation-worker, chaque minute, et search-companies, pour les
// premières entreprises d'une recherche toute neuve.
//
// Décision produit du 2 octobre 2026 : dès qu'une recherche rend ses
// entreprises, leurs adresses se cherchent sans attendre la personne, et la
// pile de cartes ne montre que celles dont l'adresse est prête. « Garder »
// paie ensuite l'adresse (discover-contact) ; rien ne se paie ici.
//
// Règles tenues ici :
//   - la cascade tourne en mode préparation (cascade-adresses.mjs) : ni essai
//     demandé ni compté, aucune adresse publiée envoyée au vérificateur SMTP,
//     une adresse déduite gardée seulement confirmée, le résultat au cache
//     commun, et rien d'autre ne sort que { prete, nature, portail, motif } ;
//   - un budget propre, plus petit que celui du clic « Garder » : sessions du
//     vérificateur SMTP (par jour pour tout le produit, par compte, une par
//     minute au plus) et dollars de recherche web (par jour, par compte),
//     comptés en base (036 : preparation_consommation) ;
//   - chaque entreprise a le temps de finir : elle ne commence que s'il reste
//     de quoi lire son site et ouvrir une session SMTP, et son échéance passe
//     à la cascade, qui ne paie aucune étape qu'elle ne pourrait confirmer ;
//   - aucun contact, aucun débit, aucune adresse en base hors du cache (commun,
//     ou réservé au compte qui a payé le moteur : 038),
//     aucune adresse dans un journal : des codes et des identifiants ;
//   - quand plus rien n'est à examiner et que l'objectif n'est pas atteint, on
//     va chercher d'autres entreprises par la MÊME logique que search-companies
//     (recherche-entreprises.mjs) : pages suivantes, puis rayon élargi 10 → 25
//     → 50 km, jamais au-delà, jamais la France entière d'office ;
//   - l'ordre d'examen est celui de l'API (sc.rank), ou, si
//     PREPARATION_ORDRE_SCORE=oui, le score d'adresse puis le rang (039).
//
// Module pur, importable par Node et par Deno (ni `node:`, ni `Deno.*`) : la
// base, le réseau et la zone sont injectés, comme dans adresse-entreprise.mjs.
import { codePourJournal, smtpBorne } from './adresse-entreprise.mjs'
import { chercherAdresse, issueDePreparation } from './cascade-adresses.mjs'
import { ciblagePour } from './ciblage.mjs'
import { SERVICES_PAR_CIBLAGE } from './contact-discovery.mjs'
import { creerLecteur } from './lecture-web.mjs'
import { activiteEnClair, lirePresentation } from './presentation.mjs'
import {
  chercherEntreprises,
  critereDepuisProfil,
  entreeAjout,
  PAGE_DE_REPRISE,
  PAGES_PAR_APPEL,
  RAYONS_KM,
  rayonSuivant,
} from './recherche-entreprises.mjs'

// Un appel du travailleur : six entreprises au plus, trois à la fois, en
// 110 s environ (pg_net attend 120 s, le bail d'un élément dure 3 min).
export const ELEMENTS_PAR_APPEL = 6
export const CONCURRENCE = 3
export const DUREE_APPEL_MS = 110_000
// Une entreprise ne commence pas s'il reste moins que de quoi lire son site
// (30 s, optionsV2.echeanceMs) PUIS ouvrir une session SMTP (40 s, la réserve
// de smtpBorne) : commencée plus tard, elle ne pourrait confirmer aucune
// adresse déduite et serait reprise pour rien.
export const DEMARRAGE_MIN_MS = 70_000
// Son échéance : deux passages de lecture (le site, puis les pistes de la
// recherche web) et une session, soit autant que l'appel entier. Une voie qui
// commence tard a moins : la cascade le sait, et reporte ce qu'elle ne peut
// plus confirmer (temps_manquant) au lieu de le payer.
export const DUREE_PAR_ENTREPRISE_MS = 110_000
// Temps gardé pour lire la page d'accueil d'une entreprise prête.
export const PRESENTATION_MS = 9000
// Préparations élargies par appel : chacune lit au plus quatre pages de l'API.
export const PREPARATIONS_A_ELARGIR_PAR_APPEL = 2

const un = (valeur) => (Array.isArray(valeur) ? valeur[0] : valeur) || null

// Le budget propre de la préparation, sous celui du clic « Garder ». Le
// vérificateur ouvre 300 sessions par 24 h glissantes pour tout le produit
// (vps/verificateur-smtp, une toutes les 30 s) : la préparation en prend au
// plus 120, 20 par compte, et une par minute au plus, pour qu'un créneau sur
// deux reste au clic. En dollars, sous IA_PLAFOND_USD_JOUR (1 $ par défaut,
// commun à tout le produit) : 0,40 $ par jour pour toutes les préparations,
// 0,10 $ par compte. Les variables PREPARATION_* permettent de baisser ces
// chiffres (ou d'espacer davantage les sessions), jamais de les dépasser.
export const LIMITES_PREPARATION = Object.freeze({
  sessionsJour: 120,
  sessionsCompte: 20,
  intervalleS: 60,
  usdJour: 0.4,
  usdCompte: 0.1,
})

/**
 * Le budget de la préparation, lu des variables d'environnement s'il est
 * posé : jamais au-delà de LIMITES_PREPARATION, et l'intervalle entre deux
 * sessions jamais en deçà. Une valeur illisible vaut la valeur par défaut.
 */
export function limitesPreparation(lire) {
  const valeur = (nom) => {
    const brut = typeof lire === 'function' ? lire(nom) : undefined
    return brut === undefined || brut === null || String(brut).trim() === '' ? Number.NaN : Number(brut)
  }
  const plafonne = (nom, defaut, entier) => {
    const lu = valeur(nom)
    const valide = Number.isFinite(lu) && lu >= 0 && lu <= defaut && (!entier || Number.isInteger(lu))
    return valide ? lu : defaut
  }
  const intervalle = valeur('PREPARATION_INTERVALLE_SMTP_S')
  return {
    sessionsJour: plafonne('PREPARATION_SESSIONS_SMTP_JOUR', LIMITES_PREPARATION.sessionsJour, true),
    sessionsCompte: plafonne('PREPARATION_SESSIONS_SMTP_COMPTE', LIMITES_PREPARATION.sessionsCompte, true),
    intervalleS: Number.isInteger(intervalle) && intervalle >= LIMITES_PREPARATION.intervalleS && intervalle <= 3600
      ? intervalle
      : LIMITES_PREPARATION.intervalleS,
    usdJour: plafonne('PREPARATION_USD_JOUR', LIMITES_PREPARATION.usdJour, false),
    usdCompte: plafonne('PREPARATION_USD_COMPTE', LIMITES_PREPARATION.usdCompte, false),
  }
}

/**
 * Entreprises par appel et voies parallèles, lus de PREPARATION_ELEMENTS_PAR_APPEL
 * et PREPARATION_CONCURRENCE s'ils sont posés : jamais au-delà du contrat (6 et
 * 3), parfois moins si la limite de temps CPU d'une exécution l'impose. Une
 * valeur illisible vaut la valeur par défaut. `lire(nom)` rend la variable.
 */
export function reglagesTournee(lire) {
  const entier = (nom, defaut) => {
    const valeur = Number(typeof lire === 'function' ? lire(nom) : undefined)
    return Number.isInteger(valeur) && valeur >= 1 && valeur <= defaut ? valeur : defaut
  }
  return {
    elementsMax: entier('PREPARATION_ELEMENTS_PAR_APPEL', ELEMENTS_PAR_APPEL),
    concurrence: entier('PREPARATION_CONCURRENCE', CONCURRENCE),
  }
}

/**
 * L'ordre d'examen par score d'adresse (039) : seulement si
 * PREPARATION_ORDRE_SCORE vaut « oui ». Toute autre valeur, ou son absence,
 * garde l'ordre de l'API (sc.rank), celui d'avant 039.
 */
export function ordreParScore(lire) {
  const valeur = typeof lire === 'function' ? lire('PREPARATION_ORDRE_SCORE') : undefined
  return String(valeur ?? '').trim().toLowerCase() === 'oui'
}

/**
 * Le service à privilégier pour ce profil, comme au clic « Garder »
 * (trouverEtEnregistrer) : la même entrée du cache sert aux deux, lue au nom du
 * même compte (commune, ou réservée à ce compte : 038).
 */
export function serviceDuProfil(profil) {
  const ciblage = ciblagePour({ metiers: profil?.target_roles || [], familles: profil?.job_families || [] })
  return { service: ciblage ? SERVICES_PAR_CIBLAGE[ciblage.id] || null : null, serviceId: ciblage?.id || null }
}

// Le compteur d'essais (021) borne ce que coûte une adresse ACHETÉE. Rien n'est
// acheté pendant la préparation : son coût est borné par le plafond
// d'entreprises, trois lancements par jour et le budget de la préparation.
// Retirés de la base de la cascade pour qu'aucune version de la cascade ne
// les appelle d'ici.
function sansEssais(base) {
  if (!base) return base
  const { peutEssayer, noterEssai, ...reste } = base
  return reste
}

/**
 * La base de la cascade pour UNE entreprise préparée, au nom du compte qui l'a
 * lancée : sans essais, avec le budget de la préparation. Chaque dépense notée
 * au journal des coûts est aussi comptée au budget de la préparation ; chaque
 * session SMTP y est réservée avant d'être ouverte.
 * prep : basePreparation (reserverSessionSmtp, noterDepense, depenseDuJour).
 */
export function baseCascadePreparation(baseCascade, { userId, prep, limites = LIMITES_PREPARATION } = {}) {
  const base = sansEssais(baseCascade)
  if (!base || !prep || !userId || typeof prep.reserverSessionSmtp !== 'function') return base
  return {
    ...base,
    journaliser: async (ligne) => {
      await base.journaliser(ligne)
      const cout = Number(ligne?.cout_usd) || 0
      if (cout > 0 && typeof prep.noterDepense === 'function') {
        try {
          await prep.noterDepense(userId, cout)
        } catch (erreur) {
          // La dépense reste au journal des coûts (plafond du produit) ; seule
          // la part du compte manquera.
          console.error('preparation depense_non_notee', codePourJournal(erreur))
        }
      }
    },
    reserverSessionSmtp: () => prep.reserverSessionSmtp(userId, limites),
    budgetPreparationEpuise: async () => {
      if (typeof prep.depenseDuJour !== 'function') return false
      const depense = await prep.depenseDuJour(userId)
      return Number(depense?.produit) >= limites.usdJour || Number(depense?.compte) >= limites.usdCompte
    },
  }
}

/**
 * Une entreprise réservée, de bout en bout : la cascade en mode préparation,
 * puis l'issue à écrire par terminer_element_preparation. Ne lève jamais.
 *
 * fiche : { nom, ville, siren, codePostal, adresse, nafLibelle?, service, serviceId } ou null
 * deps : { cascade (dépendances de chercherAdresse hors base), base (base de la
 *   cascade : cache, journal, budget), echeance (ms), maintenant, chercher }
 */
export async function preparerElement(fiche, { cascade = {}, base, echeance, maintenant = () => Date.now(), chercher = chercherAdresse } = {}) {
  // Entreprise retirée de la recherche, ou d'un autre compte : rien à chercher,
  // et rien qu'une reprise ne changerait.
  if (!fiche) return { statut: 'erreur', nature: null, motif: 'entreprise_absente', prochainEssai: null, portail: null }
  const fin = Number.isFinite(echeance) ? echeance : maintenant() + DUREE_PAR_ENTREPRISE_MS
  try {
    const resultat = await chercher(
      {
        nom: fiche.nom,
        ville: fiche.ville || null,
        siren: fiche.siren,
        codePostal: fiche.codePostal || null,
        adresse: fiche.adresse || null,
        ...(fiche.nafLibelle ? { nafLibelle: fiche.nafLibelle } : {}),
      },
      {
        ...cascade,
        // Un tour du vérificateur qui tomberait trop tard rend « en attente »
        // (reprise plus tard) au lieu de couper l'appel.
        smtp: smtpBorne(cascade.smtp || null, { echeance: fin, maintenant }),
        base: sansEssais(base),
        service: fiche.service || null,
        serviceId: fiche.serviceId || null,
        preparation: true,
        // Aucune étape payante qui ne laisserait plus le temps de confirmer.
        echeance: fin,
        horloge: maintenant,
      },
    )
    return issueDePreparation(resultat, null, maintenant())
  } catch (erreur) {
    return issueDePreparation(null, erreur, maintenant())
  }
}

/**
 * Une tournée : `concurrence` voies prennent chacune une entreprise à la fois
 * (reserver), la préparent (traiter(element, echeance)) et la concluent
 * (conclure(element, issue)), tant qu'il reste le temps d'en finir une et au
 * plus `elementsMax` en tout. Réserver au fil de l'eau plutôt que d'un coup :
 * un élément réservé qu'on n'aurait pas le temps de traiter resterait bloqué
 * jusqu'à la fin de son bail et y perdrait un essai.
 */
export async function tourneePreparation({
  reserver,
  traiter,
  conclure,
  maintenant = () => Date.now(),
  dureeMs = DUREE_APPEL_MS,
  demarrageMinMs = DEMARRAGE_MIN_MS,
  concurrence = CONCURRENCE,
  elementsMax = ELEMENTS_PAR_APPEL,
  dureeParEntrepriseMs = DUREE_PAR_ENTREPRISE_MS,
} = {}) {
  const fin = maintenant() + dureeMs
  const bilan = { traites: 0, statuts: {}, conclusionsEchouees: 0, reservationEchouee: false }
  let reserves = 0
  let arret = false

  async function voie() {
    while (!arret && reserves < elementsMax && fin - maintenant() >= demarrageMinMs) {
      // Compté avant l'attente : deux voies ne dépassent pas elementsMax.
      reserves += 1
      let element
      try {
        element = await reserver()
      } catch (erreur) {
        reserves -= 1
        arret = true
        bilan.reservationEchouee = true
        console.error('preparation reservation_impossible', codePourJournal(erreur))
        return
      }
      if (!element) {
        reserves -= 1
        arret = true
        return
      }
      const echeance = Math.min(maintenant() + dureeParEntrepriseMs, fin)
      let issue
      try {
        issue = await traiter(element, echeance)
      } catch (erreur) {
        // preparerElement ne lève pas ; la lecture de la fiche, si.
        issue = issueDePreparation(null, erreur, maintenant())
      }
      try {
        await conclure(element, issue)
      } catch (erreur) {
        // Le bail expirera et l'élément sera repris : la cascade relira son
        // propre cache, sans rien repayer.
        bilan.conclusionsEchouees += 1
        console.error('preparation conclusion_impossible', String(element.element_id), codePourJournal(erreur))
      }
      bilan.traites += 1
      bilan.statuts[issue.statut] = (bilan.statuts[issue.statut] || 0) + 1
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, concurrence) }, () => voie()))
  return bilan
}

// Ce qui ne guérira pas d'une minute à l'autre : un profil illisible, une ville
// inconnue du référentiel. La zone est alors close plutôt que relue chaque
// minute pour rien.
const ERREURS_DEFINITIVES = new Set(['sectors_unknown', 'Ville introuvable.', 'Ville invalide.', 'Rayon invalide.'])
const definitive = (erreur) => ERREURS_DEFINITIVES.has(String(erreur?.message || ''))
// L'API refuse la requête elle-même (4xx hors 429) : ce rayon ne se lit pas
// plus loin, on passe au suivant plutôt que de buter dessus chaque minute.
// Ce que la base refuse pour de bon à l'élargissement (036).
const ELARGISSEMENT_DEFINITIF = new Set(['rayon_invalide', 'entreprises_invalides', 'page_invalide', 'preparation_not_found'])
const lectureRefusee = (erreur) => {
  const statut = Number(/^company_search_failed:(\d{3})$/.exec(String(erreur?.message || ''))?.[1])
  return statut >= 400 && statut < 500 && statut !== 429
}

/**
 * D'autres entreprises pour une préparation à élargir (a_elargir), par la même
 * logique que search-companies. Lit au plus `pagesMax` pages : les suivantes
 * au rayon courant, puis, la zone épuisée à ce rayon, le rayon suivant depuis
 * sa première page — les entreprises déjà dans la recherche sont écartées.
 * Une recherche France entière (ou d'un ancien profil sans rayon) ne
 * s'élargit jamais. Termine par UN appel à `ajouter` : les entreprises
 * nouvelles, où reprendre, et si la zone est épuisée.
 *
 * preparation : { id, page_suivante, rayon_km, rayon_depart_km }
 * deps : { profil, sirensConnus (Set), zone(rayonKm) → { postalCodes },
 *   ajouter({ entreprises, pageSuivante, rayonKm, zoneEpuisee }) → nombre ajouté,
 *   chercher, lire, attente, pagesMax }
 * Lève les pannes passagères (API, référentiel) : rien n'est écrit, a_elargir
 * reste posé, l'appel suivant recommence.
 */
export async function elargirPreparation(preparation, {
  profil,
  sirensConnus = new Set(),
  zone,
  ajouter,
  chercher = chercherEntreprises,
  lire,
  attente,
  pagesMax = PAGES_PAR_APPEL,
} = {}) {
  // Le mode (rayon ou France entière) est celui fixé à la création de la
  // préparation (rayon_depart_km), jamais le profil du moment : une personne
  // qui passe son profil en France entière ne fait pas refuser chaque
  // élargissement pour toujours. Une préparation lue sans ce champ retombe sur
  // le profil.
  const depart = preparation && Object.hasOwn(preparation, 'rayon_depart_km')
    ? (RAYONS_KM.includes(Number(preparation.rayon_depart_km)) ? Number(preparation.rayon_depart_km) : null)
    : (Boolean(profil?.nationwide) || !RAYONS_KM.includes(Number(profil?.radius_km)) ? null : Number(profil.radius_km))
  const nationale = depart === null
  let rayon = nationale ? null : Number(preparation?.rayon_km ?? depart)
  if (!nationale && !RAYONS_KM.includes(rayon)) rayon = depart
  let page = Number.isInteger(Number(preparation?.page_suivante)) && Number(preparation.page_suivante) >= 1
    ? Number(preparation.page_suivante)
    : PAGE_DE_REPRISE
  const conclure = async (entreprises, zoneEpuisee) => {
    const ajoutees = await ajouter({ entreprises: entreprises.map(entreeAjout), pageSuivante: page, rayonKm: rayon, zoneEpuisee })
    return { ajoutees: Number(ajoutees) || 0, pageSuivante: page, rayonKm: rayon, zoneEpuisee }
  }

  // Profil disparu : plus rien ne dit où chercher.
  if (!profil) return conclure([], true)
  let critere
  try {
    critere = critereDepuisProfil(profil)
  } catch (erreur) {
    if (definitive(erreur)) return conclure([], true)
    throw erreur
  }

  let budget = pagesMax
  // Borne de sûreté : un rayon par tour au plus, trois rayons.
  for (let tour = 0; tour < 2 * RAYONS_KM.length && budget > 0; tour += 1) {
    let lu
    try {
      const { postalCodes } = await zone(rayon)
      lu = await chercher(critere, {
        postalCodes: postalCodes || [],
        pageDebut: page,
        pages: Math.min(budget, PAGES_PAR_APPEL),
        ...(lire ? { lire } : {}),
        ...(attente !== undefined ? { attente } : {}),
      })
    } catch (erreur) {
      if (definitive(erreur)) return conclure([], true)
      if (!lectureRefusee(erreur)) throw erreur
      lu = { entreprises: [], pagesLues: 1, pageSuivante: page, epuise: true }
    }
    // Un tour du ciblage interroge chaque groupe : il vaut tout l'appel.
    budget -= critere.parBassins ? budget : Math.max(1, Number(lu.pagesLues) || 0)
    page = lu.pageSuivante
    const vues = new Set()
    const nouvelles = lu.entreprises.filter((entreprise) => {
      if (sirensConnus.has(entreprise.siren) || vues.has(entreprise.siren)) return false
      vues.add(entreprise.siren)
      return true
    })
    const dernierRayon = nationale || rayonSuivant(rayon) === null
    if (nouvelles.length) return conclure(nouvelles, Boolean(lu.epuise) && dernierRayon)
    if (lu.epuise) {
      if (dernierRayon) return conclure([], true)
      rayon = rayonSuivant(rayon)
      page = 1
    }
  }
  // Rien de nouveau dans le budget de cet appel : on note où reprendre.
  return conclure([], false)
}

/**
 * La base de la préparation sur un client Supabase au rôle serveur. Toutes les
 * écritures passent par les fonctions de 036 ; les lectures n'en sortent
 * jamais une adresse.
 */
export function basePreparation(client) {
  const rpc = async (nom, parametres) => {
    const { data, error } = await client.rpc(nom, parametres)
    if (error) throw new Error(error.message)
    return data
  }
  return {
    async demarrer(userId, searchId) {
      return rpc('demarrer_preparation', { _user: userId, _search_id: searchId })
    },
    // Une entreprise à la fois ; preparationId restreint à une préparation.
    // ordreScore : les mieux notées d'abord (039). Le paramètre n'est envoyé
    // que s'il est demandé : sans lui, l'appel est celui de 036, à l'identique.
    async reserver(preparationId = null, { ordreScore = false } = {}) {
      const lignes = await rpc('reserver_elements_preparation', {
        _max: 1,
        _preparation_id: preparationId,
        ...(ordreScore === true ? { _ordre_score: true } : {}),
      })
      return un(lignes)
    },
    async conclure(element, issue) {
      await rpc('terminer_element_preparation', {
        _element_id: element.element_id,
        _statut: issue.statut,
        _nature: issue.nature ?? null,
        _motif: issue.motif ?? null,
        _prochain_essai: issue.prochainEssai ?? null,
        // Le site carrières d'une entreprise qui recrute par lui : la base
        // l'écrit sur sa fiche (search_companies.portail_url).
        _portail: issue.statut === 'portail' ? issue.portail ?? null : null,
      })
    },
    // Le site prouvé d'une entreprise prête : la part commune du cache ou celle
    // de CE compte (038), jamais celle d'un autre.
    async lireSite(element) {
      const { data, error } = await client
        .from('adresses_entreprises')
        .select('site,reserve_au_compte,trouvee_le')
        .eq('siren', element.siren)
        .eq('statut', 'trouvee')
        .order('trouvee_le', { ascending: false })
      if (error) throw new Error('site_illisible')
      return (data || []).find((ligne) => ligne.site && (!ligne.reserve_au_compte || ligne.reserve_au_compte === element.user_id))?.site || null
    },
    async noterPresentation(element, { nomUsage = null, phrase = null, activite = null }) {
      const valeurs = {
        ...(nomUsage ? { nom_usage: nomUsage } : {}),
        ...(phrase ? { presentation: phrase } : {}),
        ...(activite ? { activite } : {}),
      }
      if (!Object.keys(valeurs).length) return
      const { error } = await client.from('search_companies').update(valeurs).eq('id', element.search_company_id)
      if (error) throw new Error('presentation_non_notee')
    },
    // Ce que la cascade doit savoir de l'entreprise, et le métier visé.
    async lireFiche(element) {
      const { data, error } = await client
        .from('search_companies')
        .select('id,activite,companies(name,city,siren,postal_code,address_line,activity_code,activity_label),searches(user_id,candidate_profiles(target_roles,job_families))')
        .eq('id', element.search_company_id)
        .maybeSingle()
      if (error) throw new Error('fiche_illisible')
      const entreprise = un(data?.companies)
      const recherche = un(data?.searches)
      // Recherche relancée, ou rattachée à un autre compte : rien à chercher.
      if (!entreprise || !recherche || recherche.user_id !== element.user_id) return null
      return {
        nom: String(entreprise.name || ''),
        ville: entreprise.city || null,
        siren: String(entreprise.siren || element.siren || ''),
        codePostal: entreprise.postal_code || null,
        adresse: entreprise.address_line || null,
        nafLibelle: entreprise.activity_label || null,
        // Une entreprise ajoutée par l'élargissement n'a pas encore d'activité.
        activite: data.activite || null,
        codeActivite: entreprise.activity_code || null,
        ...serviceDuProfil(un(recherche.candidate_profiles)),
      }
    },
    // Prises comme un bail de 3 minutes, à leur tour : une préparation dont
    // l'élargissement échoue laisse passer les autres (036).
    async preparationsAElargir(limite = PREPARATIONS_A_ELARGIR_PAR_APPEL) {
      const lignes = await rpc('prendre_preparations_a_elargir', { _limite: limite })
      return Array.isArray(lignes) ? lignes : []
    },
    // Élargissement impossible pour de bon : zone dite épuisée.
    async clore(preparationId) {
      await rpc('clore_zone_preparation', { _preparation_id: preparationId })
    },
    // Le budget de la préparation : 'ok', 'cadence' ou 'quota'.
    async reserverSessionSmtp(userId, limites = LIMITES_PREPARATION) {
      return rpc('reserver_session_smtp_preparation', {
        _user: userId,
        _max_produit: limites.sessionsJour,
        _max_compte: limites.sessionsCompte,
        _intervalle_s: limites.intervalleS,
      })
    },
    async noterDepense(userId, coutUsd) {
      await rpc('noter_depense_preparation', { _user: userId, _cout_usd: coutUsd })
    },
    async depenseDuJour(userId) {
      return un(await rpc('depense_preparation_du_jour', { _user: userId })) || { produit: 0, compte: 0 }
    },
    // Le profil de la recherche et les SIREN qu'elle contient déjà.
    async contexteElargissement(preparation) {
      const { data: recherche, error } = await client
        .from('searches')
        .select('id,user_id,candidate_profiles(target_role,target_roles,preferred_sector,city,radius_km,nationwide,job_families,sectors,company_size)')
        .eq('id', preparation.search_id)
        .maybeSingle()
      if (error || !recherche || recherche.user_id !== preparation.user_id) throw new Error('recherche_illisible')
      const { data: liens, error: erreurLiens } = await client
        .from('search_companies')
        .select('companies(siren)')
        .eq('search_id', preparation.search_id)
        .limit(2000)
      if (erreurLiens) throw new Error('recherche_illisible')
      const sirensConnus = new Set((liens || []).map((lien) => un(lien.companies)?.siren).filter(Boolean))
      return { profil: un(recherche.candidate_profiles), sirensConnus }
    },
    async ajouter(preparationId, { entreprises, pageSuivante, rayonKm, zoneEpuisee }) {
      return rpc('ajouter_entreprises_preparation', {
        _preparation_id: preparationId,
        _entreprises: entreprises,
        _page_suivante: pageSuivante,
        _rayon_km: rayonKm,
        _zone_epuisee: zoneEpuisee === true,
      })
    },
  }
}

/**
 * Lit sur le site prouvé ce que fait l'entreprise, et le note sur sa carte.
 * Un confort : faute de temps ou de page lisible, la carte garde le registre.
 * Ne lève jamais, et ne change rien à l'issue de la préparation.
 */
export async function presenterElement(element, fiche, { base, cascade = {}, restantMs = 0, lireAccueil } = {}) {
  if (typeof base?.lireSite !== 'function' || typeof base.noterPresentation !== 'function') return
  try {
    const activite = fiche?.activite ? null : activiteEnClair(fiche?.codeActivite)
    let lue = null
    const site = restantMs >= PRESENTATION_MS ? await base.lireSite(element) : null
    if (site) {
      const lire = lireAccueil || ((url) => creerLecteur({
        fetchImplementation: cascade.fetchImplementation,
        resolveur: cascade.resolveur,
        domainesExclus: cascade.domainesExclus,
        echeanceMs: PRESENTATION_MS - 1000,
        requetesMax: 4,
      }).lire(url))
      lue = await lirePresentation({ site, nomOfficiel: fiche?.nom, lire })
    }
    await base.noterPresentation(element, { ...(lue || {}), activite })
  } catch (erreur) {
    console.error('preparation presentation_impossible', String(element?.element_id), codePourJournal(erreur))
  }
}

/**
 * Un appel du travailleur : d'abord les préparations à élargir (quelques
 * requêtes à l'API, de nouvelles entreprises en file), puis une tournée.
 *
 * deps : { base (basePreparation), dependances() → dépendances de la cascade
 *   pour UNE entreprise, baseCascade(userId) → cache, journal et budget de la
 *   cascade, zone(profil, rayonKm) → { postalCodes } (rayonKm nul : France
 *   entière), limites (limitesPreparation), maintenant, dureeMs, elementsMax,
 *   concurrence, lire, attente, chercher (cascade, pour les tests),
 *   preparationId (une seule préparation, sans élargissement : search-companies),
 *   ordreScore (ordreParScore : les mieux notées d'abord, 039) }
 */
export async function appelDuTravailleur({
  base,
  dependances,
  baseCascade,
  zone,
  maintenant = () => Date.now(),
  dureeMs = DUREE_APPEL_MS,
  demarrageMinMs = DEMARRAGE_MIN_MS,
  elementsMax = ELEMENTS_PAR_APPEL,
  concurrence = CONCURRENCE,
  preparationId = null,
  limites = LIMITES_PREPARATION,
  lire,
  attente,
  chercher,
  ordreScore = false,
} = {}) {
  const debut = maintenant()
  const bilan = { elargies: 0, ajoutees: 0, elargissementsEchoues: 0, elargissementsClos: 0, tournee: null }

  if (!preparationId) {
    let aElargir = []
    try {
      aElargir = await base.preparationsAElargir(PREPARATIONS_A_ELARGIR_PAR_APPEL)
    } catch (erreur) {
      console.error('preparation elargissement_illisible', codePourJournal(erreur))
    }
    for (const preparation of aElargir) {
      try {
        const contexte = await base.contexteElargissement(preparation)
        const fait = await elargirPreparation(preparation, {
          ...contexte,
          zone: (rayonKm) => zone(contexte.profil, rayonKm),
          ajouter: (ajout) => base.ajouter(preparation.id, ajout),
          ...(lire ? { lire } : {}),
          ...(attente !== undefined ? { attente } : {}),
        })
        bilan.elargies += 1
        bilan.ajoutees += fait.ajoutees
      } catch (erreur) {
        bilan.elargissementsEchoues += 1
        console.error('preparation elargissement_echoue', String(preparation.id), codePourJournal(erreur))
        // Un refus que rien ne guérira (rayon ou entrées refusés par la base,
        // préparation disparue) : la zone est dite épuisée, plutôt que de
        // revenir en tête de file à chaque minute. Une panne passagère laisse
        // courir le bail (3 min) : les autres préparations passent devant.
        if (ELARGISSEMENT_DEFINITIF.has(String(erreur?.message || ''))) {
          try {
            await base.clore(preparation.id)
            bilan.elargissementsClos += 1
          } catch (fermeture) {
            console.error('preparation cloture_impossible', String(preparation.id), codePourJournal(fermeture))
          }
        }
      }
    }
  }

  bilan.tournee = await tourneePreparation({
    reserver: () => (ordreScore === true ? base.reserver(preparationId, { ordreScore: true }) : base.reserver(preparationId)),
    traiter: async (element, echeance) => {
      const fiche = await base.lireFiche(element)
      // Dépendances neuves pour chaque entreprise : le résolveur DNS garde sa
      // mémoire le temps d'une recherche, pas d'une tournée.
      const cascade = dependances()
      const issue = await preparerElement(fiche, {
        cascade,
        // Au nom du compte qui a lancé la préparation : son budget.
        base: baseCascadePreparation(baseCascade(element.user_id), { userId: element.user_id, prep: base, limites }),
        echeance,
        maintenant,
        ...(chercher ? { chercher } : {}),
      })
      // La carte va s'afficher : ce que fait l'entreprise se lit avant.
      if (issue.statut === 'prete') await presenterElement(element, fiche, { base, cascade, restantMs: echeance - maintenant() })
      return issue
    },
    conclure: (element, issue) => base.conclure(element, issue),
    maintenant,
    dureeMs: Math.max(0, debut + dureeMs - maintenant()),
    demarrageMinMs,
    elementsMax,
    concurrence,
  })
  return bilan
}
