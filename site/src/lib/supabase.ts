import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.PUBLIC_SUPABASE_URL?.trim()
const anonymousKey = import.meta.env.PUBLIC_SUPABASE_ANON_KEY?.trim()

export const supabaseConfigured = Boolean(url && anonymousKey)

let client: SupabaseClient | null = null

export function getSupabaseClient() {
  if (!supabaseConfigured || !url || !anonymousKey) return null
  if (!client) {
    client = createClient(url, anonymousKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  }
  return client
}
