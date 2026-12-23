import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildCityLookupUrl,
  distanceKm,
  filterPostalCodesInRadius,
  resolveSearchArea,
  selectCity,
} from '../functions/_shared/geography.mjs'

test('préfère la commune dont le nom correspond exactement', () => {
  const rows = [
    { nom: 'Sainte-Foy-lès-Lyon' },
    { nom: 'Lyon', code: '69123' },
  ]
  assert.equal(selectCity(rows, 'lyon').code, '69123')
  assert.equal(buildCityLookupUrl('Lyon').searchParams.get('boost'), 'population')
})

test('calcule et borne les codes postaux autour du point de départ', () => {
  const origin = { latitude: 45.758, longitude: 4.8351 }
  const communes = [
    { codesPostaux: ['69001', '69002'], centre: { coordinates: [4.8351, 45.758] } },
    { codesPostaux: ['69110'], centre: { coordinates: [4.7926, 45.7362] } },
    { codesPostaux: ['75001'], centre: { coordinates: [2.3522, 48.8566] } },
  ]
  const result = filterPostalCodesInRadius(communes, origin, 10)
  assert.deepEqual(result.postalCodes, ['69001', '69002', '69110'])
  assert.equal(result.truncated, false)
  assert.ok(distanceKm(origin, { latitude: 48.8566, longitude: 2.3522 }) > 300)
})

test('une recherche France entière ne contacte pas le service géographique', async () => {
  const result = await resolveSearchArea({ nationwide: true }, {
    fetchImplementation: async () => { throw new Error('ne doit pas être appelé') },
  })
  assert.deepEqual(result.postalCodes, [])
})
