// Chronométrage des tests de complexité, robuste à la charge.
//
// `node --test` lance les fichiers de test en parallèle : sur une machine
// occupée, une mesure isolée peut doubler (« 152 ms » pour un plafond de
// 100 ms, alors que le cas seul en prend 20). Le travail est donc refait, trois
// fois au plus, tant qu'il dépasse son plafond, et le meilleur temps est
// rendu. Une charge passagère ralentit un essai, rarement les trois ; un
// calcul quadratique (les régressions que ces tests gardent : 186 s, 5 s,
// 2 min) dépasse le plafond à chaque essai. Le plafond lui-même ne change pas.
// Ce fichier n'est pas un test (*.test.mjs) : `node --test` ne le lance pas.

const ESSAIS = 3

/** { resultat, duree } du meilleur essai d'un travail synchrone. */
export function chronometre(travail, plafondMs = Infinity, essais = ESSAIS) {
  let meilleur = null
  for (let essai = 0; essai < essais; essai += 1) {
    const debut = performance.now()
    const resultat = travail()
    const duree = performance.now() - debut
    if (!meilleur || duree < meilleur.duree) meilleur = { resultat, duree }
    if (meilleur.duree < plafondMs) break
  }
  return meilleur
}

/** { resultat, duree } du meilleur essai d'un travail asynchrone. */
export async function chronometreAsync(travail, plafondMs = Infinity, essais = ESSAIS) {
  let meilleur = null
  for (let essai = 0; essai < essais; essai += 1) {
    const debut = performance.now()
    const resultat = await travail()
    const duree = performance.now() - debut
    if (!meilleur || duree < meilleur.duree) meilleur = { resultat, duree }
    if (meilleur.duree < plafondMs) break
  }
  return meilleur
}

/**
 * Linéaire, pour un cas dont le plafond ne laisse qu'une petite marge (le cas
 * seul en prend le tiers) : `fabriquer(k)` rend l'entrée à l'échelle k,
 * `travail(entree)` la traite. Sous le plafond au meilleur de trois essais,
 * c'est réglé. Au-dessus (machine chargée), le quart de l'entrée est mesuré
 * aussitôt : un calcul linéaire prend au moins le quart du temps, un calcul
 * quadratique le seizième ; le temps doit aussi rester sous `plafondDurMs`
 * (2 s : le plafond de CPU d'une fonction Edge). Rend { resultat, duree, ok,
 * detail }.
 */
export function chronometreLineaire(fabriquer, travail, { plafondMs, plafondDurMs = 2000, rapportMax = 6 } = {}) {
  const entree = fabriquer(1)
  const { resultat, duree } = chronometre(() => travail(entree), plafondMs)
  if (duree < plafondMs) return { resultat, duree, ok: true, detail: `${Math.round(duree)} ms` }
  const petite = fabriquer(0.25)
  const quart = chronometre(() => travail(petite)).duree
  const ok = duree < plafondDurMs && duree < rapportMax * quart + 20
  return { resultat, duree, ok, detail: `${Math.round(duree)} ms, ${Math.round(quart)} ms pour le quart` }
}

/** chronometreLineaire pour un travail asynchrone. */
export async function chronometreLineaireAsync(fabriquer, travail, { plafondMs, plafondDurMs = 2000, rapportMax = 6 } = {}) {
  const entree = fabriquer(1)
  const { resultat, duree } = await chronometreAsync(() => travail(entree), plafondMs)
  if (duree < plafondMs) return { resultat, duree, ok: true, detail: `${Math.round(duree)} ms` }
  const petite = fabriquer(0.25)
  const quart = (await chronometreAsync(() => travail(petite))).duree
  const ok = duree < plafondDurMs && duree < rapportMax * quart + 20
  return { resultat, duree, ok, detail: `${Math.round(duree)} ms, ${Math.round(quart)} ms pour le quart` }
}

/**
 * Rejoue un scénario chronométré (trois fois au plus) jusqu'à ce que
 * `verifier(resultat)` passe ; rend le dernier résultat. Pour les tests dont
 * l'assertion porte sur des instants mesurés pendant le scénario.
 */
export async function jusquAReussite(scenario, verifier, essais = ESSAIS) {
  let resultat
  for (let essai = 0; essai < essais; essai += 1) {
    resultat = await scenario()
    if (verifier(resultat)) return resultat
  }
  return resultat
}
