import assert from 'node:assert/strict'
import { test } from 'node:test'
import { traiterPurgeCv } from '../functions/_shared/cv-purge.mjs'

function fauxService({ retraitEchoue = false, reste = false } = {}) {
  const appels = []
  let lectures = 0
  return {
    appels,
    rpc: async (nom, args) => {
      appels.push([nom, args])
      if (nom === 'cv_purge_paths') {
        lectures += 1
        return { data: lectures === 1 || reste ? ['00000000-0000-4000-8000-000000000001/cv.pdf'] : [] }
      }
      if (nom === 'release_cv_purge') return { data: true }
      if (nom === 'finish_cv_purge') return { data: 2 }
      throw new Error(`appel inattendu : ${nom}`)
    },
    storage: {
      from: (bucket) => {
        assert.equal(bucket, 'cvs')
        return {
          remove: async (paths) => {
            appels.push(['storage.remove', paths])
            return retraitEchoue ? { error: new Error('storage_unavailable') } : { data: paths }
          },
        }
      },
    },
  }
}

test('la purge confirme le retrait Storage avant de vider les profils', async () => {
  const service = fauxService()
  const resultat = await traiterPurgeCv(service, 'compte', 'bail')
  assert.deepEqual(resultat, { termine: true, fichiersTraites: 1, profilsSansCv: 2 })
  assert.deepEqual(service.appels.map(([nom]) => nom), [
    'cv_purge_paths', 'storage.remove', 'cv_purge_paths', 'finish_cv_purge',
  ])
})

test('un retrait incomplet reste revendiqué et se reprend sans effacer le profil', async () => {
  const service = fauxService({ reste: true })
  const resultat = await traiterPurgeCv(service, 'compte', 'bail')
  assert.equal(resultat.termine, false)
  assert.deepEqual(service.appels.map(([nom]) => nom), [
    'cv_purge_paths', 'storage.remove', 'cv_purge_paths', 'release_cv_purge',
  ])
})

test('une erreur Storage n’annonce jamais la purge terminée', async () => {
  const service = fauxService({ retraitEchoue: true })
  await assert.rejects(traiterPurgeCv(service, 'compte', 'bail'), /cv_storage_remove_failed/)
  assert.deepEqual(service.appels.map(([nom]) => nom), ['cv_purge_paths', 'storage.remove'])
})
