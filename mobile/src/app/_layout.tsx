import { IBMPlexMono_500Medium } from '@expo-google-fonts/ibm-plex-mono'
import { IBMPlexSans_400Regular, IBMPlexSans_600SemiBold } from '@expo-google-fonts/ibm-plex-sans'
import { Newsreader_600SemiBold, useFonts } from '@expo-google-fonts/newsreader'
import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { FournisseurSession, useSession } from '@/lib/session'
import { Ouverture } from '@/ouverture'
import { C } from '@/ui'

SplashScreen.preventAutoHideAsync()

function Navigation() {
  const { session, pret } = useSession()
  const [polices, erreurPolices] = useFonts({ Newsreader_600SemiBold, IBMPlexSans_400Regular, IBMPlexSans_600SemiBold, IBMPlexMono_500Medium })
  const affichable = pret && (polices || Boolean(erreurPolices))
  useEffect(() => {
    if (affichable) SplashScreen.hideAsync()
  }, [affichable])
  if (!affichable) return null
  return (
    <Ouverture>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.papier } }}>
        <Stack.Protected guard={Boolean(session)} redirectTo="bienvenue">
          <Stack.Screen name="(tabs)" />
        </Stack.Protected>
        <Stack.Protected guard={!session} redirectTo="(tabs)">
          <Stack.Screen name="bienvenue" />
          <Stack.Screen name="connexion" />
        </Stack.Protected>
        <Stack.Screen name="dossier" />
      </Stack>
    </Ouverture>
  )
}

export default function Racine() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <StatusBar style="dark" />
      <FournisseurSession>
        <Navigation />
      </FournisseurSession>
    </GestureHandlerRootView>
  )
}
