// Une invocation traite au plus 100 objets d'un seul compte. Les appels RPC
// gardent une revendication durable : une panne réseau n'oublie pas le reste.
export async function traiterPurgeCv(service, utilisateur, jeton) {
  const argumentsPurge = { _user_id: utilisateur, _lease_token: jeton }
  const { data: chemins, error: listeErreur } = await service.rpc('cv_purge_paths', argumentsPurge)
  if (listeErreur || !Array.isArray(chemins) || chemins.some((chemin) => typeof chemin !== 'string')) {
    throw new Error('cv_purge_paths_unavailable')
  }

  if (chemins.length) {
    const { error: stockageErreur } = await service.storage.from('cvs').remove(chemins)
    if (stockageErreur) throw new Error('cv_storage_remove_failed')
  }

  // La réponse de Storage seule ne prouve pas que tout a disparu : relire les
  // métadonnées après l'appel et ne solder que lorsque le dossier est vide.
  const { data: restants, error: verificationErreur } = await service.rpc('cv_purge_paths', argumentsPurge)
  if (verificationErreur || !Array.isArray(restants)) throw new Error('cv_purge_verify_failed')
  if (restants.length) {
    const { data: libere, error: liberationErreur } = await service.rpc('release_cv_purge', argumentsPurge)
    if (liberationErreur || libere !== true) throw new Error('cv_purge_release_failed')
    return { termine: false, fichiersTraites: chemins.length }
  }

  const { data: profils, error: finErreur } = await service.rpc('finish_cv_purge', argumentsPurge)
  if (finErreur || !Number.isInteger(profils)) throw new Error('cv_purge_finish_failed')
  return { termine: true, fichiersTraites: chemins.length, profilsSansCv: profils }
}
