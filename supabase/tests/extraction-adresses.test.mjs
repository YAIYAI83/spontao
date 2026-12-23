import assert from 'node:assert/strict'
import test from 'node:test'
import { chronometre, chronometreLineaire } from './aide-duree.mjs'
import { SERVICES_PAR_CIBLAGE } from '../functions/_shared/contact-discovery.mjs'
import {
  WEBMAILS,
  adressesDeLaPage,
  choisirAdresse,
  horsSujetV2,
} from '../functions/_shared/extraction-adresses.mjs'

// Ce qui compte : relever toute adresse réellement écrite, quelle que soit sa
// forme, sans jamais en fabriquer une ; et ne choisir une boîte Orange ou Gmail
// que lorsqu'elle est bien celle de l'entreprise, pas celle de l'agence qui a
// fait le site.

const SITE = 'dupont-plomberie.fr'
const ACCUEIL = `https://www.${SITE}/`
const CONTACT = `https://www.${SITE}/contact`
const MENTIONS = `https://www.${SITE}/mentions-legales`

const lire = (html, url = ACCUEIL, domaineSite = SITE) => adressesDeLaPage(html, { url, domaineSite })
const emails = (adresses) => adresses.map((adresse) => adresse.email)
const trouver = (adresses, email) => adresses.find((adresse) => adresse.email === email)

// Protection Cloudflare : premier octet = clé, puis chaque caractère XOR clé.
function cloudflare(email, cle = 0x5a) {
  const octet = (n) => n.toString(16).padStart(2, '0')
  return octet(cle) + [...email].map((c) => octet(c.charCodeAt(0) ^ cle)).join('')
}

test('mailto : %40 décodé, ?subject retiré, plusieurs destinataires', () => {
  const adresses = lire(`
    <a href="mailto:recrutement%40dupont-plomberie.fr">Candidature</a>
    <a href="mailto:Contact@Dupont-Plomberie.fr?subject=Demande%20de%20devis&body=Bonjour">Devis</a>
    <a href="mailto:%20direction@dupont-plomberie.fr,compta@dupont-plomberie.fr">Direction</a>`)
  assert.deepEqual(emails(adresses), [
    'recrutement@dupont-plomberie.fr', 'contact@dupont-plomberie.fr',
    'direction@dupont-plomberie.fr', 'compta@dupont-plomberie.fr',
  ])
  assert.equal(trouver(adresses, 'recrutement@dupont-plomberie.fr').source, 'mailto')
  assert.equal(trouver(adresses, 'contact@dupont-plomberie.fr').horsDomaine, false)
  assert.ok(!adresses.some((adresse) => adresse.email.includes('subject') || adresse.email.startsWith('20')))
})

test('JSON-LD : email et contactPoint relus, l’auteur du site marqué crédit', () => {
  const jsonld = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Plumber',
    email: 'mailto:contact@dupont-plomberie.fr',
    contactPoint: [{ '@type': 'ContactPoint', contactType: 'Recrutement', email: 'jobs@dupont-plomberie.fr' }],
    creator: { '@type': 'Organization', name: 'Agence Pixel', email: 'mailto:agence.pixel@gmail.com' },
  })
  const adresses = lire(`<head><script type="application/ld+json">${jsonld}</script></head><body>Bienvenue</body>`)
  const contact = trouver(adresses, 'contact@dupont-plomberie.fr')
  assert.equal(contact.source, 'jsonld')
  assert.equal(contact.contexte, 'contact')
  assert.equal(trouver(adresses, 'jobs@dupont-plomberie.fr').contexte, 'recrutement')
  const agence = trouver(adresses, 'agence.pixel@gmail.com')
  assert.equal(agence.credit, true, 'le mailto: du JSON-LD ne doit pas blanchir l’auteur du site')
  assert.equal(agence.webmail, true)
  // JSON illisible : les adresses restent trouvées dans le texte du script.
  const casse = lire('<script type="application/ld+json">{"email": "info@dupont-plomberie.fr",}</script>')
  assert.deepEqual(emails(casse), ['info@dupont-plomberie.fr'])
})

test('JavaScript : adresse recollée par concaténation', () => {
  const adresses = lire(`
    <p>Écrivez-nous : <script>document.write('<a href="mailto:' + 'contact' + '@' + 'dupont-plomberie' + '.' + 'fr' + '">écrire</a>')</script></p>
    <script>var r = "recrutement"+"@"+"dupont-plomberie.fr";</script>`)
  assert.deepEqual(emails(adresses).sort(), ['contact@dupont-plomberie.fr', 'recrutement@dupont-plomberie.fr'])
  assert.ok(adresses.every((adresse) => adresse.source === 'js'))
})

test('« at » et « dot » : seulement quand les deux y sont', () => {
  assert.deepEqual(emails(lire('<p>Candidatures : recrutement AT dupont-plomberie DOT fr</p>')), ['recrutement@dupont-plomberie.fr'])
  assert.deepEqual(emails(lire('<p>Contact : prenom dot dupont at dupont-plomberie dot fr</p>')), ['prenom.dupont@dupont-plomberie.fr'])
  assert.deepEqual(emails(lire('<p>Écrivez à contact arobase dupont-plomberie dot fr</p>')), ['contact@dupont-plomberie.fr'])
  assert.deepEqual(lire('<p>Meet us at dupont-plomberie.fr, look at the website</p>'), [])
  assert.deepEqual(lire('<p>Find us at dupont-plomberie dot fr</p>'), [], '« us@ » serait une adresse inventée')
  assert.deepEqual(lire('<p>Point de vente : dupont dot fr</p>'), [])
})

test('adresse en commentaire HTML : non publiée', () => {
  const adresses = lire(`<!-- ancienne adresse : rh@dupont-plomberie.fr -->
    <p>Contact : contact@dupont-plomberie.fr</p>
    <!--[if IE]><p>ie@dupont-plomberie.fr</p><![endif]-->
    <script>var s = "<!--"; var t = 'secretariat@dupont-plomberie.fr';</script>
    <!-- jamais fermé : direction@dupont-plomberie.fr`)
  assert.deepEqual(emails(adresses), ['contact@dupont-plomberie.fr', 'secretariat@dupont-plomberie.fr'])
})

test('faux positifs de fichiers, exemples et boîtes techniques écartés', () => {
  const adresses = lire(`
    <img src="/img/logo@2x.png" srcset="/img/hero@3x.webp 3x"><link href="/css/style@1.5x.css">
    <script src="https://cdn.example.net/lib@4.2.min.js"></script>
    <input type="email" placeholder="jean.martin@dupont-plomberie.fr">
    <p>Format : prenom.nom@dupont-plomberie.fr, votre-email@exemple.fr, votre.email@gmail.com,
      nom@domaine.fr, email@email.com, test@dupont-plomberie.fr, contact@example.com</p>
    <p>Sécurité : rssi@dupont-plomberie.fr, security@dupont-plomberie.fr, abuse@dupont-plomberie.fr,
      dmarc-reports@dupont-plomberie.fr, mailer-daemon@dupont-plomberie.fr, hostmaster@dupont-plomberie.fr</p>
    <script>Sentry.init({dsn:"https://605a7baede844d278b89dc95ae0a9123@sentry.wixpress.com/1"})</script>
    <p>Prénom : prénom.nom@dupont-plomberie.fr</p>
    <p>Écrivez à accueil@dupont-plomberie.fr</p>`)
  assert.deepEqual(emails(adresses), ['accueil@dupont-plomberie.fr'])
  assert.ok(horsSujetV2('rssi@x.fr'))
  assert.ok(horsSujetV2('noreply@x.fr'), 'ce que la v1 écartait reste écarté')
  assert.ok(horsSujetV2('pas-une-adresse'))
  for (const boite of ['dataprotection', 'Data-Protection', 'protectiondesdonnees', 'donneespersonnelles', 'contactrgpd', 'dpofrance']) {
    assert.ok(horsSujetV2(`${boite}@x.fr`), boite)
  }
  assert.ok(!horsSujetV2('rh.adpo.paris@x.fr'), 'dpo au milieu d’un mot ne dit rien')
  assert.ok(!horsSujetV2('recrutement@x.fr'))
  assert.ok(!horsSujetV2('certification-qualite@x.fr'), 'un mot entier seulement')
})

test('Cloudflare : toujours décodé, avec sa source', () => {
  const adresses = lire(`
    <p>Recrutement : <a href="/cdn-cgi/l/email-protection#${cloudflare('recrutement@dupont-plomberie.fr')}">[email&#160;protected]</a></p>
    <p>Accueil : <span class="__cf_email__" data-cfemail="${cloudflare('accueil@dupont-plomberie.fr', 0x13)}">[email&#160;protected]</span></p>`)
  assert.deepEqual(emails(adresses), ['recrutement@dupont-plomberie.fr', 'accueil@dupont-plomberie.fr'])
  assert.ok(adresses.every((adresse) => adresse.source === 'cf'))
  assert.equal(adresses[0].contexte, 'recrutement')
})

test('entités et [at] : relus par texteReconnaissable', () => {
  const adresses = lire('<p>Contact : contact&#64;dupont-plomberie&#46;fr — RH : rh [at] dupont-plomberie [dot] fr</p>')
  assert.deepEqual(emails(adresses), ['contact@dupont-plomberie.fr', 'rh@dupont-plomberie.fr'])
  assert.ok(adresses.every((adresse) => adresse.source === 'texte'))
})

test('crédit d’agence en pied de page : rejeté, même sur la page contact', () => {
  const html = `<main><form>…</form></main>
    <footer><p>© 2026 Dupont Plomberie</p><p>Site réalisé par agence-web@gmail.com</p></footer>`
  const adresses = lire(html, CONTACT)
  const agence = trouver(adresses, 'agence-web@gmail.com')
  assert.equal(agence.credit, true)
  assert.equal(agence.webmail, true)
  assert.equal(agence.contexte, 'pied')
  assert.equal(choisirAdresse(adresses), null)
  // Hors pied, le crédit suffit à l'écarter.
  assert.equal(choisirAdresse(lire('<p>Conception : Julie Martin – julie.webdesign@gmail.com</p>', CONTACT)), null)
  assert.equal(choisirAdresse(lire('<meta name="author" content="dev.freelance@gmail.com"><p>Contact</p>', CONTACT)), null)
})

test('webmail de l’entreprise sur la page contact : accepté', () => {
  const adresses = lire('<main><h1>Nous joindre</h1><p>Contactez-nous : dupont.plomberie@orange.fr</p></main>', CONTACT)
  assert.deepEqual(adresses, [{
    email: 'dupont.plomberie@orange.fr',
    horsDomaine: true,
    webmail: true,
    contexte: 'contact',
    credit: false,
    editeur: false,
    source: 'texte',
    dansUnScript: false,
    contextePage: 'contact',
    url: CONTACT,
  }])
  const choisie = choisirAdresse(adresses)
  assert.equal(choisie.email, 'dupont.plomberie@orange.fr')
  assert.equal(choisie.webmail, true)
  assert.equal(choisie.horsDomaine, true)
  assert.equal(choisie.contexte, 'contact')
  assert.equal(choisie.url, CONTACT)
  assert.ok(WEBMAILS.has('orange.fr') && WEBMAILS.has('proton.me'))
})

test('webmail : contexte exigé, pied accepté seulement sur une page contact ou légale', () => {
  const pied = '<main><p>Plomberie et chauffage depuis 1990.</p></main><footer><p>Dupont Plomberie · dupont.plomberie@orange.fr · Site réalisé par Agence X</p></footer>'
  // Le crédit qui suit l'adresse ne la désigne pas.
  assert.equal(trouver(lire(pied, CONTACT), 'dupont.plomberie@orange.fr').credit, false)
  assert.equal(choisirAdresse(lire(pied, ACCUEIL)), null, 'pied de l’accueil : trop peu sûr')
  assert.equal(choisirAdresse(lire(pied, CONTACT))?.email, 'dupont.plomberie@orange.fr')
  assert.equal(choisirAdresse(lire(pied, MENTIONS))?.email, 'dupont.plomberie@orange.fr')
  // Sans indice autour, dans le corps de l'accueil : écartée.
  assert.equal(choisirAdresse(lire('<p>Nos chantiers récents. dupont.plomberie@orange.fr</p>', ACCUEIL)), null)
  // Dans un script ordinaire (commentaire d'auteur de thème…) : jamais.
  assert.equal(choisirAdresse(lire('<script>/* auteur : theme.dev@gmail.com */</script>', CONTACT)), null)
})

test('mentions légales : l’hébergeur qui suit l’éditeur ne fait pas un crédit', () => {
  const html = `<h2>Éditeur</h2><p>Dupont Plomberie, EI, SIRET 999 000 003 00017, dupont.plomberie@orange.fr</p>
    <h2>Hébergeur</h2><p>OVH SAS, 2 rue Kellermann, 59100 Roubaix</p>`
  const choisie = choisirAdresse(lire(html, MENTIONS))
  assert.equal(choisie.email, 'dupont.plomberie@orange.fr')
  assert.equal(choisie.contexte, 'legal')
  const inverse = `<p>Hébergeur : OVH SAS, Roubaix.</p><p>Directeur de la publication : M. Dupont, dupont.plomberie@orange.fr</p>`
  assert.equal(trouver(lire(inverse, MENTIONS), 'dupont.plomberie@orange.fr').credit, false)
})

test('adresse du domaine préférée au webmail, même écrite après', () => {
  const adresses = lire('<p>Contact : dupont.plomberie@orange.fr</p><p>Ou : secretariat@dupont-plomberie.fr</p>', CONTACT)
  const choisie = choisirAdresse(adresses)
  assert.equal(choisie.email, 'secretariat@dupont-plomberie.fr')
  assert.equal(choisie.horsDomaine, false)
  assert.equal(choisie.webmail, false)
})

test('recrutement@ préféré à contact@ ; le contexte départage ensuite', () => {
  const adresses = lire('<p>Contact : contact@dupont-plomberie.fr</p><p>Candidatures : recrutement@dupont-plomberie.fr</p>', ACCUEIL)
  assert.equal(choisirAdresse(adresses).email, 'recrutement@dupont-plomberie.fr')
  assert.equal(trouver(adresses, 'recrutement@dupont-plomberie.fr').contexte, 'recrutement')
  // Deux adresses personnelles du domaine : relevées, jamais choisies, même
  // écrites près de « recrutement » (boîtes nominatives, boites.mjs).
  const personnes = lire('<p>Standard : marc.durand@dupont-plomberie.fr</p><p>Ressources humaines : lea.petit@dupont-plomberie.fr</p>')
  assert.deepEqual(emails(personnes), ['marc.durand@dupont-plomberie.fr', 'lea.petit@dupont-plomberie.fr'])
  assert.equal(choisirAdresse(personnes), null)
  // À côté d'une boîte de fonction, c'est elle qui est choisie.
  const avecContact = lire('<p>Ressources humaines : lea.petit@dupont-plomberie.fr</p><p>Contact : contact@dupont-plomberie.fr</p>')
  assert.equal(choisirAdresse(avecContact).email, 'contact@dupont-plomberie.fr')
})

test('adresse d’une autre entreprise : relevée pour la mesure, jamais choisie', () => {
  const adresses = lire('<p>Contact : contact@partenaire-chauffage.fr</p><p>Recrutement : jobs@groupe-dupont.com</p>', CONTACT)
  assert.deepEqual(emails(adresses), ['contact@partenaire-chauffage.fr', 'jobs@groupe-dupont.com'])
  assert.ok(adresses.every((adresse) => adresse.horsDomaine && !adresse.webmail))
  assert.equal(choisirAdresse(adresses), null)
})

test('domaine enregistrable : sous-domaines du site et suffixes à deux niveaux', () => {
  const adresses = lire('<p>Contact : rh@lyon.dupont-plomberie.fr, info@dupont.co.uk, x@autre.co.uk</p>', ACCUEIL, 'www.dupont-plomberie.fr')
  assert.equal(trouver(adresses, 'rh@lyon.dupont-plomberie.fr').horsDomaine, false)
  const anglais = lire('<p>Contact : info@dupont.co.uk, x@autre.co.uk</p>', 'https://shop.dupont.co.uk/contact', null)
  assert.equal(trouver(anglais, 'info@dupont.co.uk').horsDomaine, false, 'domaine déduit de l’URL')
  assert.equal(trouver(anglais, 'x@autre.co.uk').horsDomaine, true)
  // Site perso chez Free : « @free.fr » n'est pas son domaine, c'est une boîte.
  const perso = lire('<p>Contact : dupont@free.fr</p>', 'http://dupont.plombier.free.fr/contact.html', 'dupont.plombier.free.fr')
  assert.equal(perso[0].horsDomaine, true)
  assert.equal(perso[0].webmail, true)
  // Sans domaine connu, rien n'est prouvé au domaine.
  assert.equal(adressesDeLaPage('<p>contact@x.fr</p>', {})[0].horsDomaine, true)
})

test('une adresse vue plusieurs fois garde sa meilleure occurrence', () => {
  const adresses = lire(`<main><p>Recrutement : <a href="mailto:rh@dupont-plomberie.fr">rh@dupont-plomberie.fr</a></p></main>
    <footer>rh@dupont-plomberie.fr</footer>`)
  assert.equal(adresses.length, 1)
  assert.equal(adresses[0].contexte, 'recrutement')
  assert.equal(adresses[0].source, 'mailto')
})

test('choisirAdresse sur plusieurs pages, entrées douteuses ignorées', () => {
  const candidats = [
    ...lire('<footer>dupont.plomberie@orange.fr</footer>', ACCUEIL),
    ...lire('<p>Écrivez-nous : dupont.plomberie@orange.fr</p>', CONTACT),
    null,
    { email: 'pas une adresse' },
    { email: 'rssi@dupont-plomberie.fr', horsDomaine: false, contexte: 'contact' },
  ]
  const choisie = choisirAdresse(candidats)
  assert.equal(choisie.email, 'dupont.plomberie@orange.fr')
  assert.equal(choisie.url, CONTACT)
  assert.equal(choisirAdresse([]), null)
  assert.equal(choisirAdresse(undefined), null)
  // Un webmail prétendu hors crédit mais sans l'indiquer : refusé par prudence.
  assert.equal(choisirAdresse([{ email: 'a@gmail.com', horsDomaine: true, webmail: true, contexte: 'contact' }]), null)
})

test('service visé : accepté, mais sans effet tant qu’une adresse n’a pas de poste', () => {
  // rangDuContact ne place quelqu'un dans le service que par son poste ou son
  // département ; une adresse lue sur une page n'a ni l'un ni l'autre. Le rang
  // ne dépend donc que de la boîte : « dsi@ » ne passe pas devant contact@.
  const candidats = [
    { email: 'dsi@x.fr', horsDomaine: false, contexte: 'autre', credit: false, source: 'texte' },
    { email: 'contact@x.fr', horsDomaine: false, contexte: 'contact', credit: false, source: 'texte' },
  ]
  const sansService = choisirAdresse(candidats)
  assert.equal(sansService.email, 'contact@x.fr')
  assert.deepEqual(choisirAdresse(candidats, { service: SERVICES_PAR_CIBLAGE.systemes }), sansService)
})

test('crédit d’agence : contact, SIRET, siège ou © dans le bloc de l’agence ne rendent pas la parole à l’entreprise', () => {
  const cas = [
    [MENTIONS, '<h2>Réalisation du site</h2><p>Julie Martin, micro-entreprise, SIRET 812 345 678 00019, julie.web@gmail.com</p>'],
    [MENTIONS, '<p>Site réalisé par Studio Pixel, siège : 3 rue X, Lyon. studio.pixel@gmail.com</p>'],
    [MENTIONS, '<p>Conception et réalisation du site</p><p>Studio Pixel</p><p>Email de contact : studio.pixel@gmail.com</p>'],
    [CONTACT, '<main><form></form></main><footer><p>Site réalisé par Julie Martin, contact : julie.martin.web@gmail.com</p></footer>'],
    [CONTACT, '<main><form></form></main><footer><p>Webdesign : Julie Martin © 2024 julie.martin.web@gmail.com</p></footer>'],
    // « éditeur » dans le même bloc que le crédit décrit l'agence.
    [CONTACT, '<p>Réalisation : Studio Pixel, éditeur de sites – studio.pixel@gmail.com</p>'],
  ]
  for (const [url, html] of cas) {
    const adresses = lire(html, url)
    assert.equal(adresses.length, 1, html)
    assert.equal(adresses[0].credit, true, html)
    assert.equal(choisirAdresse(adresses), null, html)
  }
})

test('crédit d’agence : texte du lien, webmaster et métiers du web, JSON-LD illisible', () => {
  const cas = [
    '<main><form></form></main><footer><a href="mailto:julie.web@gmail.com">Réalisation : Julie Web</a></footer>',
    '<p>Webmaster : julie.web@gmail.com</p>',
    '<p>Développement : julie.web@gmail.com</p>',
    '<p>Intégration : julie.web@gmail.com</p>',
    '<p>Graphisme : julie.web@gmail.com</p>',
    '<script type="application/ld+json">{"creator": {"email": "julie.web@gmail.com"},}</script><p>Contact</p>',
  ]
  for (const html of cas) {
    const adresses = lire(html, CONTACT)
    assert.equal(trouver(adresses, 'julie.web@gmail.com')?.credit, true, html)
    assert.equal(choisirAdresse(adresses), null, html)
  }
  // « webmaster@ » écrit plus haut ne fait pas de l'adresse suivante un crédit.
  const suite = lire('<p>Contact : webmaster@dupont-plomberie.fr, dupont.plomberie@orange.fr</p>', CONTACT)
  assert.equal(choisirAdresse(suite)?.email, 'dupont.plomberie@orange.fr')
})

test('crédit d’agence : une seule occurrence en crédit suffit à marquer l’adresse', () => {
  const adresses = lire('<main><p>Contact : julie.web@gmail.com</p></main><footer><p>Site réalisé par julie.web@gmail.com</p></footer>', CONTACT)
  assert.equal(trouver(adresses, 'julie.web@gmail.com').credit, true)
  assert.equal(choisirAdresse(adresses), null)
})

test('crédit : l’étiquette de l’éditeur dans un bloc suivant l’annule ; gîte et date de création n’en sont pas', () => {
  const editeur = '<p>Hébergement du site : OVH SAS, 2 rue Kellermann, Roubaix</p><p>Éditeur : Dupont Plomberie, dupont.plomberie@orange.fr</p>'
  assert.equal(choisirAdresse(lire(editeur, MENTIONS))?.email, 'dupont.plomberie@orange.fr')
  const ligne = '<p>Hébergeur : OVH SAS<br>Directeur de la publication : M. Dupont, dupont.plomberie@orange.fr</p>'
  assert.equal(choisirAdresse(lire(ligne, MENTIONS))?.email, 'dupont.plomberie@orange.fr', 'un <br> sépare deux blocs')
  assert.equal(choisirAdresse(lire('<p>Hébergement : gite.dupont@orange.fr</p>', CONTACT))?.email, 'gite.dupont@orange.fr')
  const creation = '<p>Date de création : 1990. Écrivez à dupont.plomberie@orange.fr</p>'
  assert.equal(choisirAdresse(lire(creation, CONTACT))?.email, 'dupont.plomberie@orange.fr')
})

test('JavaScript : une chaîne prolongée par une variable ne donne pas d’adresse', () => {
  for (const code of [
    "var m = ville + '.recrutement' + '@' + 'dupont-plomberie.fr';",
    "var m = prenom + '-rh' + '@' + 'dupont-plomberie.fr';",
    "var m = ville + 'recrutement' + '@' + 'dupont-plomberie.fr';",
    // Sans variable, la ponctuation de tête reste celle que le script écrit : pas d'adresse.
    "var m = '.recrutement' + '@' + 'dupont-plomberie.fr';",
    "var m = 'contact' + '@' + 'dupont-plomberie.co' + ext;",
    "var m = ville + 'recrutement@dupont-plomberie.fr';",
    "var m = 'contact@dupont-plomberie.fr' + suffixe;",
    "var m = '.recrutement@dupont-plomberie.fr';",
  ]) {
    assert.deepEqual(lire(`<p>Contact</p><script>${code}</script>`, CONTACT), [], code)
  }
  // Bordée de chaînes, l'adresse est bien celle que le script écrit.
  const lien = lire(`<script>var lien = '<a href="mailto:' + 'rh@dupont-plomberie.fr' + '">' + nom + '</a>';</script>`)
  assert.deepEqual(emails(lien), ['rh@dupont-plomberie.fr'])
  assert.equal(lien[0].source, 'js')
})

test('commentaires JavaScript : une ancienne adresse n’est pas publiée', () => {
  assert.deepEqual(lire('<script>// ancien : old.contact@dupont-plomberie.fr\nvar x = 1;</script>'), [])
  const adresses = lire(`<p>contact@dupont-plomberie.fr</p>
    <script>/* recrutement@dupont-plomberie.fr (ancien) */
      var site = "https://www.dupont-plomberie.fr/a"; var ouvre = '/*'; var accueil = 'accueil@dupont-plomberie.fr'; // fin
    </script>`)
  assert.deepEqual(emails(adresses), ['contact@dupont-plomberie.fr', 'accueil@dupont-plomberie.fr'], 'les chaînes « //… » et « /* » ne sont pas des commentaires')
  assert.equal(choisirAdresse(adresses).email, 'contact@dupont-plomberie.fr')
  // Une adresse lue dans un script passe après toute adresse visible du domaine.
  const script = lire("<script>var e = 'recrutement@dupont-plomberie.fr';</script><p>contact@dupont-plomberie.fr</p>")
  assert.equal(choisirAdresse(script).email, 'contact@dupont-plomberie.fr')
})

test('« at » seul : pas de mot anglais pris pour une boîte, pas de « www »', () => {
  for (const phrase of [
    'Shop at dupont-plomberie dot fr',
    'Visit our website at www dot dupont-plomberie dot fr',
    'Our catalogue is available at dupont-plomberie dot fr',
    'Écrivez-nous at dupont-plomberie dot fr',
    'Ecrivez-nous at dupont-plomberie dot fr',
    'More info at dupont-plomberie dot fr',
    'Book now at dupont-plomberie dot fr',
    'Contact : recrutement @ www dot dupont-plomberie dot fr',
  ]) {
    assert.deepEqual(lire(`<p>${phrase}</p>`), [], phrase)
  }
  // Étiquette d'adresse, forme prénom.nom, ou boîte générique en tête de bloc.
  const adresses = lire('<p>E-mail : marc at dupont-plomberie dot fr</p><p>lea dot petit at dupont-plomberie dot fr</p><p>contact at dupont-plomberie dot fr</p>')
  assert.deepEqual(emails(adresses), ['marc@dupont-plomberie.fr', 'lea.petit@dupont-plomberie.fr', 'contact@dupont-plomberie.fr'])
  assert.ok(adresses.every((adresse) => adresse.source === 'epele'), 'forme la moins sûre, signalée à l’appelant')
})

test('exemples de formulaire : placeholder sous toutes ses formes, valeur préremplie, « ex : »', () => {
  const html = `<form>
    <label>Votre e-mail (ex : jean.dupont@gmail.com)</label><input type="email" name="email">
    <input type="email" data-placeholder="jean.martin@gmail.com">
    <input type="email" aria-placeholder="paul.durand@gmail.com">
    <input type="email" value="lucie.moreau@gmail.com">
    <p>Adresse attendue, e.g. lucas.bernard@outlook.fr</p>
  </form>`
  assert.deepEqual(lire(html, CONTACT), [])
  // Le champ caché qui porte le destinataire reste lu ; « au format PDF » n'est pas un exemple.
  const reel = lire(`<form><input type="hidden" name="destinataire" value="contact@dupont-plomberie.fr"></form>
    <p>Envoyez votre CV au format PDF à recrutement@dupont-plomberie.fr</p>`, CONTACT)
  assert.deepEqual(emails(reel), ['contact@dupont-plomberie.fr', 'recrutement@dupont-plomberie.fr'])
  assert.ok(horsSujetV2('jean.dupont@gmail.com') && horsSujetV2('contact@exemple.fr'))
  assert.ok(!horsSujetV2('jean.dupont@dupont-plomberie.fr'), 'un vrai Jean Dupont peut avoir sa boîte au domaine')
})

test('site hébergé chez un fournisseur de messagerie : ses boîtes ne sont pas « au domaine »', () => {
  const adresses = adressesDeLaPage('<footer>Accueil · dupont.plomberie@wanadoo.fr</footer><p>Site créé par agence.x@wanadoo.fr</p>', {
    url: 'http://perso.wanadoo.fr/dupont.plomberie/',
    domaineSite: 'perso.wanadoo.fr',
  })
  assert.ok(adresses.every((adresse) => adresse.horsDomaine && adresse.webmail))
  assert.equal(choisirAdresse(adresses), null)
  // Pas davantage pour un candidat venu d'ailleurs qui se dirait au domaine.
  assert.equal(choisirAdresse([{ email: 'agence.x@wanadoo.fr', horsDomaine: false, contexte: 'autre', credit: true }]), null)
})

test('boîte de recrutement déclinée (recrutement.lyon@) préférée à contact@', () => {
  const adresses = lire('<p>Contact : contact@dupont-plomberie.fr</p><p>Recrutement : recrutement.lyon@dupont-plomberie.fr</p>')
  const choisie = choisirAdresse(adresses)
  assert.equal(choisie.email, 'recrutement.lyon@dupont-plomberie.fr')
  assert.equal(choisie.rang, 4)
})

// chronometre(travail, plafond) : meilleur de trois essais au plus (aide-duree.mjs).

test('page énorme et pathologique : tronquée à 600 000 caractères, en temps borné', () => {
  const bruit = ['a'.repeat(200_000), '.'.repeat(50_000), ' "x" + "y" '.repeat(10_000), 'b'.repeat(300_000)].join(' ')
  const tronquee = chronometre(() => lire(`<p>Contact : contact@dupont-plomberie.fr</p>${bruit}<p>fin@dupont-plomberie.fr</p>`), 3000)
  assert.deepEqual(emails(tronquee.resultat), ['contact@dupont-plomberie.fr'], 'au-delà de 600 000 caractères, rien n’est lu')
  assert.ok(tronquee.duree < 3000, `trop lent : ${Math.round(tronquee.duree)} ms`)

  // Commentaires jamais fermés, texte sans balise, milliers d'adresses.
  const commentaires = chronometre(() => lire(`<p>a@dupont-plomberie.fr</p>${'<!--'.repeat(50_000)}`), 3000)
  assert.deepEqual(emails(commentaires.resultat), ['a@dupont-plomberie.fr'])
  assert.ok(commentaires.duree < 3000, `trop lent : ${Math.round(commentaires.duree)} ms`)
  const texte = Array.from({ length: 3000 }, (_, i) => `Contact : p${i}@dupont-plomberie.fr ${'mot '.repeat(40)}`).join('')
  const sansBalise = chronometre(() => lire(`<p>${texte}</p>`), 3000)
  assert.equal(sansBalise.resultat.length, 400, 'nombre d’occurrences plafonné')
  assert.ok(sansBalise.duree < 3000, `trop lent : ${Math.round(sansBalise.duree)} ms`)
})

// Une fonction Supabase dispose d'environ 2 s de calcul : une page hostile ne
// doit pas faire échouer toute la recherche. Les versions quadratiques
// prenaient plus de 20 s sur les deux premiers cas.
// Sous le plafond au meilleur de trois essais ; sur une machine chargée par la
// suite parallèle, linéaire et sous ces 2 s (aide-duree.mjs, chronometreLineaire).
test('page hostile : balises jamais fermées, milliers de scripts, suites d’espaces', () => {
  const fois = (motif, n) => motif.repeat(Math.round(n))
  for (const bruit of ['<script ', '<footer ', '<a href="mailto:x@dupont-plomberie.fr" ', '<b ']) {
    const mesure = chronometreLineaire((k) => `<p>a@dupont-plomberie.fr</p>${fois(bruit, 74_000 * k)}`, lire, { plafondMs: 1000 })
    assert.ok(emails(mesure.resultat).includes('a@dupont-plomberie.fr'), bruit)
    assert.ok(mesure.ok, `${bruit} trop lent : ${mesure.detail}`)
  }
  const adresses = (n) => Array.from({ length: Math.round(n) }, (_, i) => `x${i}@dupont-plomberie.fr`).join(' ')
  const scripts = chronometreLineaire((k) => `${fois('<script></script>', 10_000 * k)}${adresses(18_000 * k)}`, lire, { plafondMs: 1000 })
  assert.equal(scripts.resultat.length, 400)
  assert.ok(scripts.ok, `trop lent : ${scripts.detail}`)
  // Chaque occurrence d'une adresse répétée cherche son script, même au-delà
  // du plafond par adresse : une recherche par dichotomie, pas un parcours.
  const repetee = chronometreLineaire((k) => `${fois('<script></script>', 17_500 * k)}${fois('a@x.fr ', 42_000 * k)}`, lire, { plafondMs: 500 })
  assert.deepEqual(emails(repetee.resultat), ['a@x.fr'])
  assert.ok(repetee.ok, `trop lent : ${repetee.detail}`)
  // Les exemples retirés laissaient de longues suites d'espaces (1,5 s avant correction).
  const espaces = chronometreLineaire((k) => `<p>a@dupont-plomberie.fr</p>${fois(' placeholder=a', 42_000 * k)}`, lire, { plafondMs: 1000 })
  assert.deepEqual(emails(espaces.resultat), ['a@dupont-plomberie.fr'])
  assert.ok(espaces.ok, `trop lent : ${espaces.detail}`)
})

// — Corrections de la relecture (vague 2) —

test('domaine enregistrable : celui de dns.mjs, un client d’hébergeur n’a pas tout l’hébergeur', () => {
  // L'ancienne liste locale ignorait webflow.io : toute adresse « @…webflow.io »
  // passait pour être au domaine du site « dupont.webflow.io ».
  const adresses = lire('<p>Contact : contact@dupont.webflow.io, hello@webflow.io, x@autre.webflow.io</p>', 'https://dupont.webflow.io/contact', 'dupont.webflow.io')
  assert.equal(trouver(adresses, 'contact@dupont.webflow.io').horsDomaine, false)
  assert.equal(trouver(adresses, 'hello@webflow.io').horsDomaine, true)
  assert.equal(trouver(adresses, 'x@autre.webflow.io').horsDomaine, true)
  const odoo = lire('<p>Contact : rh@autre.odoo.com</p>', 'https://dupont.odoo.com/contact', 'dupont.odoo.com')
  assert.equal(odoo[0].horsDomaine, true)
})

test('bloc de l’éditeur : la boîte de l’entreprise y est marquée, jamais celle d’un tiers qui suit', () => {
  const editeur = lire('<h2>Éditeur du site</h2><p>Dupont Plomberie SARL, 5 rue du Port, 83000 Toulon</p><p>E-mail : contact.plombier83@orange.fr</p>', MENTIONS)
  assert.equal(editeur[0].editeur, true)
  const publication = lire('<p>Directeur de la publication : Jean Dupont – jdupont83@gmail.com</p>', MENTIONS)
  assert.equal(publication[0].editeur, true)
  for (const tiers of [
    '<p>Éditeur : Dupont Plomberie SARL.</p><p>Photographies : Studio Lumière – studio.lumiere@gmail.com</p>',
    '<p>Éditeur : Dupont Plomberie SARL.</p><p>Hébergeur : Petit Hébergeur, petit.hebergeur@gmail.com</p>',
    '<p>Éditeur : Dupont Plomberie SARL.</p><p>Médiateur de la consommation : mediateur.conso@gmail.com</p>',
    '<p>Éditeur : Dupont Plomberie SARL.</p><p>Maintenance et référencement : Paul Martin, paul.martin.web@gmail.com</p>',
    '<p>Contact : contact.plombier83@orange.fr</p>',
  ]) {
    assert.equal(lire(tiers, MENTIONS).at(-1).editeur, false, tiers)
  }
})
