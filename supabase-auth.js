import fs from 'fs'
import path from 'path'
import { useMultiFileAuthState } from '@whiskeysockets/baileys'

export async function useSupabaseAuthState(supabase){
  const localDir = './auth_info'
  const localFile = path.join(localDir, 'creds.json')
  const bucket = 'bot-auth'
  const remoteFile = 'creds.json'

  if(!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true })

  // 1. Coba download dari Supabase -> tulis ke local
  try{
    const { data, error } = await supabase.storage.from(bucket).download(remoteFile)
    if(!error && data){
      const buf = Buffer.from(await data.arrayBuffer())
      fs.writeFileSync(localFile, buf)
      console.log('✅ Auth dimuat dari Supabase')
    }
  }catch(e){ console.log('Info load auth:', e.message) }

  const { state, saveCreds: originalSave } = await useMultiFileAuthState(localDir)

  const saveCreds = async () => {
    await originalSave()
    // 2. Upload balik ke Supabase biar tidak hilang saat Railway restart
    try{
      if(fs.existsSync(localFile)){
        const buf = fs.readFileSync(localFile)
        await supabase.storage.from(bucket).upload(remoteFile, buf, { upsert: true, contentType: 'application/json' })
      }
    }catch(e){ /* jangan crash kalau upload gagal */ }
  }

  return { state, saveCreds }
}
