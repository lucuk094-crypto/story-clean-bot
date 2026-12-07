import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from '@whiskeysockets/baileys'
import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'
import pino from 'pino'
import express from 'express'
import QRCode from 'qrcode'

dotenv.config()

const BOT_NUMBER = (process.env.BOT_NUMBER || '60109044199').replace(/[^0-9]/g,'')
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_KEY = process.env.SUPABASE_KEY
const GROUP_INVITE = process.env.GROUP_INVITE || 'https://chat.whatsapp.com/E0x2vAzvbGV8WS1X95nNLx?s=sh&p=a&iam=2'

if(!SUPABASE_URL || !SUPABASE_KEY){
  console.error('❌ SUPABASE_URL / SUPABASE_KEY belum diisi di .env')
  // jangan exit, tetap jalan biar QR bisa dilihat
}

const supabase = SUPABASE_URL && SUPABASE_KEY ? createClient(SUPABASE_URL, SUPABASE_KEY) : null
const CODE_RE = /\b[A-Z0-9]{6}-[A-Z0-9]{5}-[A-Z0-9]{5}\b/
const delay = ms => new Promise(r=>setTimeout(r, ms))

let lastQR = null
let lastQRTime = 0

// Web server kecil untuk menampilkan QR sebagai gambar (biar tidak berantakan di logs)
const app = express()
app.get('/', (req,res)=> res.send(`<h3>Story Clean Bot</h3><p>Status: ${lastQR ? 'Scan QR di /qr' : 'Menunggu...'} <a href="/qr">Lihat QR</a></p><p>Bot: +${BOT_NUMBER}</p>`))
app.get('/qr', async (req,res)=>{
  if(!lastQR) return res.send('<h3>QR belum tersedia, tunggu 10 detik dan refresh</h3><p>Jika sudah terhubung, QR akan hilang.</p>')
  try{
    const dataUrl = await QRCode.toDataURL(lastQR, { width: 300, margin: 1 })
    res.send(`<div style="text-align:center;font-family:sans-serif"><h3>Scan QR ini dengan WA +${BOT_NUMBER}</h3><p>WA -> Perangkat Tertaut -> Tautkan Perangkat -> Scan</p><img src="${dataUrl}" style="border:1px solid #ddd"/><p><small>Berlaku 60 detik, refresh jika expired. QR terakhir: ${new Date(lastQRTime).toLocaleString('id-ID')}</small></p><meta http-equiv="refresh" content="15"><p><a href="/qr">Refresh</a></p></div>`)
  }catch(e){ res.status(500).send('Gagal buat QR: '+e.message) }
})
const PORT = process.env.PORT || 3000
app.listen(PORT, ()=> console.log(`🌐 QR server jalan di port ${PORT} -> buka /qr untuk scan`))

async function startBot(){
  // Coba pakai Supabase untuk simpan auth (biar tidak hilang di Railway free tanpa Volume)
  let state, saveCreds
  try{
    if(supabase){
      const { useSupabaseAuthState } = await import('./supabase-auth.js')
      const a = await useSupabaseAuthState(supabase)
      state = a.state; saveCreds = a.saveCreds
    } else throw new Error('no supabase')
  }catch(e){
    const a = await useMultiFileAuthState('./auth_info')
    state = a.state; saveCreds = a.saveCreds
  }
  const { version } = await fetchLatestBaileysVersion()

  const sock = makeWASocket({
    version,
    auth: state.creds ? { creds: state.creds, keys: state.keys } : state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['Story Clean','Chrome','1.0']
  })

  sock.ev.on('creds.update', saveCreds)

  // Pairing Code (opsional) - tetap coba kalau belum terdaftar
  if(!sock.authState.creds.registered){
    try{
      await delay(3000)
      const code = await sock.requestPairingCode(BOT_NUMBER)
      console.log(`\n========================================`)
      console.log(` 📱 Pairing Code untuk +${BOT_NUMBER}:  ${code}`)
      console.log(` Alternatif: buka /qr di Railway URL untuk scan QR`)
      console.log(`========================================\n`)
    }catch(e){
      console.log('Pairing code gagal, pakai QR di /qr:', e.message)
    }
  }

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u
    if(qr){
      lastQR = qr
      lastQRTime = Date.now()
      console.log('📱 QR baru tersedia! Buka https://'+process.env.RAILWAY_PUBLIC_DOMAIN+'/qr atau /qr di Railway untuk scan (jangan scan ASCII berantakan di logs)')
    }
    if(connection === 'open'){
      console.log('✅ Bot terhubung sebagai', sock.user?.id)
      lastQR = null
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
      const from = m.key.remoteJid
      const isGroup = from.endsWith('@g.us')
      if(!isGroup) continue
      console.log(`📩 Kode diterima: ${code} dari grup ${from}`)
      if(!supabase){
        await sock.sendMessage(from, { text: `❌ Supabase belum dikonfigurasi.\nKode ${code} diterima tapi file tidak bisa diambil.` }, { quoted: m })
        continue
      }
      const { data, error } = await supabase.from('jobs').select('*').eq('code', code).maybeSingle()
      if(error || !data){
        await sock.sendMessage(from, { text: `❌ Kode *${code}* tidak ditemukan / sudah expired.\nCoba upload ulang di web.` }, { quoted: m })
        continue
      }
      if(new Date(data.expires_at) < new Date()){
        await sock.sendMessage(from, { text: `⏰ Kode *${code}* sudah expired (30 menit).\nUpload ulang ya.` }, { quoted: m })
        continue
      }
      try{
        await sock.sendMessage(from, { text: `✅ Kode valid! Memproses *${code}*...\nFile: ${data.file_name}` }, { quoted: m })
        const fileUrl = data.file_url
        await sock.sendMessage(from, {
          document: { url: fileUrl },
          mimetype: 'video/mp4',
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
