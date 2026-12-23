import { defineConfig } from 'astro/config'

export default defineConfig({
  // Site statique : l’interface reste légère et n’active le client Supabase que
  // sur la page de connexion, une fois les variables publiques configurées.
  build: { inlineStylesheets: 'always' },
  devToolbar: { enabled: false },
  compressHTML: true,
})
