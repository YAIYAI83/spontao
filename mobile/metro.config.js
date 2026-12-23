const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

// L'application reprend les textes et regles du site (questionnaire, badges,
// lots) : une seule source, pas de copie qui diverge.
const config = getDefaultConfig(__dirname)
config.watchFolders = [path.resolve(__dirname, '../site/src/lib'), path.resolve(__dirname, '../site/src/donnees')]
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]
module.exports = config
