import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from '@whiskeysockets/baileys'
import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'
import pino from 'pino'
import qrcode from 'qrcode-terminal'

dotenv.config()

const BOT_NUMBER = (process.env.BOT_NUMBER || '60109044199').replace(/[^0-9]/g,'')
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_KEY = process.env.SUPABASE_KEY
const GROUP_INVITE = process.env.GROUP_INVITE || 'https://chat.whatsapp.com/E0x2vAzvbGV8WS1X95nNLx?s=sh&p=a&iam=2'

if(!SUPABASE_URL || !SUPABASE_KEY){
  console.error('❌ SUPABASE_URL / SUPABASE_KEY belum diisi di .env')
  process.exit(1)
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY)
const CODE_RE = /\b[A-Z0-9]{6}-[A-Z0-9]{5}-[A-Z0-9]{5}\b/
const delay = ms => new Promise(r=>setTimeout(r, ms))

async function startBot(){
  const { state, saveCreds } = await useMultiFileAuthState('./auth_info')
  const { version } = await fetchLatestBaileysVersion()

  const sock = makeWASocket({
    version,
    auth: state.creds ? { creds: state.creds, keys: state.keys } : state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['Story Clean','Chrome','1.0']
  })

  sock.ev.on('creds.update', saveCreds)

  // Pairing Code (tanpa scan QR) — hanya kalau belum terdaftar
  if(!sock.authState.creds.registered){
    try{
      await delay(3000)
      const code = await sock.requestPairingCode(BOT_NUMBER)
      console.log(`\n========================================`)
      console.log(` 📱 Pairing Code untuk +${BOT_NUMBER}:  ${code}`)
      console.log(` Buka HP -> WhatsApp -> Perangkat Tertaut -> Tautkan dengan nomor telepon`)
      console.log(` Masukkan kode: ${code} (berlaku 60 detik, minta lagi jika expired)`)
      console.log(`========================================\n`)
    }catch(e){
      console.log('Gagal minta pairing code, akan coba QR fallback:', e.message)
    }
  }

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u
    if(qr) { console.log('QR tersedia (alternatif scan):'); qrcode.generate(qr, {small:true}) }
    if(connection === 'open'){
      console.log('✅ Bot terhubung sebagai', sock.user?.id)
      // Auto join grup dari invite (hanya sekali, kalau sudah di dalam akan error tapi aman)
      try{
        const inviteCode = GROUP_INVITE.split('chat.whatsapp.com/')[1].split('?')[0].split('/')[0]
        await sock.groupAcceptInvite(inviteCode)
        console.log('✅ Berhasil join grup:', GROUP_INVITE)
      }catch(e){ console.log('Info join grup:', e.message) }
    }
    if(connection === 'close'){
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut
      console.log('Koneksi terputus, reconnect?', shouldReconnect)
      if(shouldReconnect) startBot()
    }
  })

  sock.ev.on('messages.upsert', async ({ messages }) => {
    for(const m of messages){
      if(!m.message || m.key.fromMe) continue
      const text = m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || m.message.videoMessage?.caption || ''
      const match = text.trim().toUpperCase().match(CODE_RE)
      if(!match) continue

      const code = match[0]
      const from = m.key.remoteJid // id grup
      const isGroup = from.endsWith('@g.us')
      if(!isGroup) continue

      console.log(`📩 Kode diterima: ${code} dari grup ${from}`)

      // Cari di Supabase
      const { data, error } = await supabase.from('jobs').select('*').eq('code', code).maybeSingle()
      if(error || !data){
        await sock.sendMessage(from, { text: `❌ Kode *${code}* tidak ditemukan / sudah expired.\nCoba upload ulang di web.` }, { quoted: m })
        continue
      }
      if(new Date(data.expires_at) < new Date()){
        await sock.sendMessage(from, { text: `⏰ Kode *${code}* sudah expired (30 menit).\nUpload ulang ya.` }, { quoted: m })
        continue
      }

      // Kirim balik file sebagai Dokumen biar tetap HD (tidak dikompres WA)
      try{
        await sock.sendMessage(from, { text: `✅ Kode valid! Memproses *${code}*...\nFile: ${data.file_name}` }, { quoted: m })
        // file_url adalah URL public Supabase Storage
        const fileUrl = data.file_url
        // Baileys bisa kirim via URL langsung
        await sock.sendMessage(from, {
          document: { url: fileUrl },
          mimetype: 'video/mp4', // WA akan deteksi otomatis, aman untuk foto juga
          fileName: data.file_name || `${code}.mp4`,
          caption: `✅ Story HD siap!\nKode: ${code}\nKirim sebagai dokumen agar tetap HD.`
        }, { quoted: m })
        console.log(`✅ Terkirim HD untuk ${code}`)
      }catch(e){
        console.error('Gagal kirim file:', e)
        await sock.sendMessage(from, { text: `❌ Gagal ambil file untuk ${code}.\nError: ${e.message}\nCoba upload ulang.` }, { quoted: m })
      }
    }
  })
}

startBot()
