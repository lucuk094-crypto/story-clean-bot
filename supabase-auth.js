import { initAuthCreds } from '@whiskeysockets/baileys'
import { createClient } from '@supabase/supabase-js'

export async function useSupabaseAuthState(supabase) {
  const bucket = 'bot-auth'
  const file = 'auth_info.json'

  // pastikan bucket ada (buat manual di Supabase Storage: bot-auth private)
  let creds, keys = {}

  // 1. Coba download dari Supabase
  try {
    const { data, error } = await supabase.storage.from(bucket).download(file)
    if (!error && data) {
      const json = JSON.parse(await data.text())
      creds = json.creds
      keys = json.keys || {}
      console.log('✅ Auth dimuat dari Supabase')
    }
  } catch(e) { console.log('Info load auth:', e.message) }

  if (!creds) {
    creds = initAuthCreds()
    console.log('ℹ️ Auth baru dibuat')
  }

  const saveCreds = async () => {
    try {
      const payload = JSON.stringify({ creds, keys })
      const blob = new Blob([payload], { type: 'application/json' })
      await supabase.storage.from(bucket).upload(file, blob, { upsert: true, contentType: 'application/json' })
      // console.log('💾 Auth disimpan ke Supabase')
    } catch(e) { console.log('Gagal simpan auth:', e.message) }
  }

  return {
    state: {
      creds,
      keys: {
        get: (type, ids) => {
          const data = {}
          for (const id of ids) if (keys[`${type}-${id}`]) data[id] = keys[`${type}-${id}`]
          return data
        },
        set: (data) => {
          for (const cat in data) for (const id in data[cat]) keys[`${cat}-${id}`] = data[cat][id]
          saveCreds()
        }
      }
    },
    saveCreds
  }
}
