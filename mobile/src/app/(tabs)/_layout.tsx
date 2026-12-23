import { Tabs } from 'expo-router/js-tabs'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { C, F, Trace } from '@/ui'

const ONGLETS = [
  ['index', 'Accueil', 'M4 11 12 4l8 7M6 9.5V20h4.5v-5.5h3V20H18V9.5'],
  ['pour-toi', 'Pour toi', 'M12 3.5l2.1 5.4 5.4 2.1-5.4 2.1L12 18.5l-2.1-5.4L4.5 11l5.4-2.1z'],
  ['candidatures', 'Suivi', 'M3.5 6.5h17v11h-17zM3.5 7l8.5 6.5L20.5 7'],
  ['profil', 'Profil', 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c.8-3.7 3.8-5.5 7.5-5.5s6.7 1.8 7.5 5.5'],
  ['reglages', 'Réglages', 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5'],
]

export default function Onglets() {
  const { bottom } = useSafeAreaInsets()
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: C.papier },
        tabBarActiveTintColor: C.bleu,
        tabBarInactiveTintColor: C.encre2,
        tabBarStyle: { backgroundColor: C.feuille, borderTopColor: C.bordChoix, borderTopWidth: 1, height: 64 + bottom },
        tabBarItemStyle: { paddingTop: 6 },
        tabBarLabelStyle: { fontFamily: F.fort, fontSize: 12 },
        tabBarLabelPosition: 'below-icon',
        tabBarHideOnKeyboard: true,
      }}>
      {ONGLETS.map(([nom, titre, d]) => (
        <Tabs.Screen
          key={nom}
          name={nom}
          options={{
            title: titre,
            tabBarIcon: ({ focused, color }) => (
              <View style={{ alignItems: 'center' }}>
                {focused ? <View style={{ position: 'absolute', top: -7, width: 44, height: 3, borderRadius: 2, backgroundColor: C.bleu }} /> : null}
                <Trace d={d} couleur={String(color)} epaisseur={focused ? 2.2 : 1.7} />
              </View>
            ),
          }}
        />
      ))}
    </Tabs>
  )
}
