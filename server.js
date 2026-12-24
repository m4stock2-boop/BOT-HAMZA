const express = require('express');
const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());

let sock = null;
let lastQR = null;
let isConnected = false;
let lastDisconnectReason = '';
let isRestarting = false;

// === AUTO REACT SETTING ===
let autoReactEnabled = true; // شروع میں ON ہوگا

async function startBot(number, fresh = false) {
  if (sock) { try { sock.end(); } catch(e){} sock = null; }
  lastQR = null;
  isConnected = false;
  isRestarting = false;
  const authPath = path.join(__dirname, 'auth_' + number);
  if (fresh && fs.existsSync(authPath)) {
    fs.rmSync(authPath, { recursive: true, force: true });
  }
  const { state, saveCreds } = await useMultiFileAuthState(authPath);
  const { version } = await fetchLatestBaileysVersion();
  console.log('Using WA Version:', version);
  sock = makeWASocket({ version, auth: state, printQRInTerminal: false, browser: ['Chrome', 'Chrome', '1.0'], syncFullHistory: false, markOnlineOnConnect: false });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (update) => {
    const { connection, qr, lastDisconnect } = update;
    if (qr) {
      lastQR = await QRCode.toDataURL(qr);
      console.log('QR GENERATED');
    }
    if (connection === 'close') {
      isConnected = false;
      lastDisconnectReason = lastDisconnect?.error?.message || 'Unknown';
      console.log('Closed Reason:', lastDisconnectReason);
      if ((lastDisconnectReason.includes('restart required') || lastDisconnectReason.includes('Stream Errored')) && !isRestarting) {
        isRestarting = true;
        console.log('Restarting for pairing...');
        setTimeout(() => startBot(number, false), 3000);
      }
    } else if (connection === 'open') {
      isConnected = true;
      lastQR = null;
      isRestarting = false;
      console.log('CONNECTED! Bot Online ✅');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    try {
      const msg = messages[0];
      if (!msg.message || msg.key.fromMe) return;
      const from = msg.key.remoteJid;
      const isGroup = from.endsWith('@g.us');
      const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';

      // === ON / OFF COMMANDS - صرف تم یا Admin چلا سکتا ہے ===
      if (text === '.autoreact on') {
        autoReactEnabled = true;
        await sock.sendMessage(from, { text: '✅ Auto React ON ho gaya' });
        return;
      }
      if (text === '.autoreact off') {
        autoReactEnabled = false;
        await sock.sendMessage(from, { text: '❌ Auto React OFF ho gaya' });
        return;
      }
      if (text === '.autoreact status') {
        await sock.sendMessage(from, { text: autoReactEnabled ? '✅ Auto React ON hai' : '❌ Auto React OFF hai' });
        return;
      }

      // === AUTO REACT LOGIC ===
      if (autoReactEnabled && isGroup) {
        // Sirf Text message par react karo - Voice / Image / Sticker par nahi
        const isTextOnly = msg.message.conversation || msg.message.extendedTextMessage;
        if (!isTextOnly) return;

        // Group ki info lo
        const metadata = await sock.groupMetadata(from);
        // 10 se zyada member hon to hi react karo
        if (metadata.participants.length <= 10) return;

        // Sirf Admin ka message ho to hi react karo
        const sender = msg.key.participant || msg.key.remoteJid;
        const senderInfo = metadata.participants.find(p => p.id === sender);
        const isAdmin = senderInfo?.admin === 'admin' || senderInfo?.admin === 'superadmin';
        if (!isAdmin) return;

        // Sirf 1 React bhejo
        await sock.sendMessage(from, { react: { text: '🚬
          ', key: msg.key } });
        console.log('React bhej diya Admin ko');
        return;
      }

      // === NORMAL REPLY - Sirf Personal chat me ===
      if (!isGroup && text) {
        await sock.sendMessage(from, { text: 'Hello! Bot online hai ✅ Tumne likha: ' + text });
        console.log('Reply bhej diya');
      }

    } catch(e) { console.log('Reply Error:', e.message); }
  });
  return sock;
}

app.get('/', (req, res) => {
  res.send(`
  <html><head><title>WhatsApp Bot</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>
  body{font-family:sans-serif;text-align:center;padding:20px;background:#f0f2f5}
  .box{background:white;padding:25px;border-radius:15px;max-width:400px;margin:auto}
  input{padding:12px;width:90%;margin:10px 0;border:1px solid #ddd;border-radius:8px;font-size:16px}
  button{padding:12px 20px;background:#25D366;color:white;border:none;border-radius:8px;font-size:16px;cursor:pointer;width:100%;margin:5px 0}
  #qrImg{width:260px;height:260px;margin:15px auto;display:none;border:1px solid #eee}
  .code{font-size:28px;letter-spacing:5px;font-weight:bold;color:#25D366;margin:15px}
  </style></head><body><div class="box">
  <h2>🤖 WhatsApp Bot</h2><p>Apna Number Likho (92 ke sath)</p>
  <input id="num" value="923198707968">
  <button onclick="getCode()">Pairing Code Lo</button>
  <button onclick="getQR()" style="background:#128C7E">QR Code Lo</button>
  <div id="result"></div><img id="qrImg"><p id="status"></p></div>
  <script>
  async function getCode(){
    const n=document.getElementById('num').value;
    document.getElementById('result').innerHTML='Code ban raha hai...';
    const r=await fetch('/api/pair/'+n); const d=await r.json();
    if(d.code) document.getElementById('result').innerHTML='<div class="code">'+d.code+'</div>';
    else document.getElementById('result').innerHTML=d.message||'Error';
  }
  async function getQR(){
    const n=document.getElementById('num').value;
    document.getElementById('qrImg').style.display='none';
    document.getElementById('status').innerHTML='QR ban raha hai, 15 sec wait karo...';
    await fetch('/api/start/'+n);
    let tries=0;
    let timer=setInterval(async()=>{
      tries++;
      const r=await fetch('/api/qr/'+n); const d=await r.json();
      if(d.qr){ document.getElementById('qrImg').src=d.qr; document.getElementById('qrImg').style.display='block'; document.getElementById('status').innerHTML='Ab is QR ko scan karo'; clearInterval(timer); }
      else if(tries>8){ document.getElementById('status').innerHTML='QR nahi bana, dobara QR button dabao'; clearInterval(timer); }
      else document.getElementById('status').innerHTML='QR ban raha hai... '+tries+' / 8';
    },3000);
  }
  setInterval(async()=>{ const n=document.getElementById('num').value; const r=await fetch('/api/status/'+n); const d=await r.json(); if(d.connected) document.getElementById('status').innerHTML='✅ CONNECTED HO GAYA!'; },5000);
  </script></body></html>`);
});

app.get('/api/start/:number', async (req, res) => {
  await startBot(req.params.number, true);
  res.json({ message: 'Fresh start' });
});

app.get('/api/pair/:number', async (req, res) => {
  try {
    if (!sock) await startBot(req.params.number, false);
    await new Promise(r => setTimeout(r, 5000));
    if (isConnected) return res.json({ message: 'Pehle se Connected hai!' });
    const code = await sock.requestPairingCode(req.params.number);
    res.json({ code });
  } catch(e) { res.json({ message: 'Connection Closed - Dobara Try karo | ' + lastDisconnectReason }); }
});

app.get('/api/qr/:number', (req, res) => { res.json({ qr: lastQR }); });
app.get('/api/status/:number', (req, res) => { res.json({ connected: isConnected }); });
app.get('/api/reset/:number', (req, res) => {
  try {
    const p = path.join(__dirname, 'auth_' + req.params.number);
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
    if (sock) { try { sock.end(); } catch(e){} sock = null; }
    lastQR = null; isConnected = false;
    res.json({ message: 'Deleted' });
  } catch(e) { res.json({ message: e.message }); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('Server running on ' + PORT);
  const files = fs.readdirSync(__dirname).filter(f => f.startsWith('auth_'));
  if (files.length > 0) {
    const num = files[0].replace('auth_', '');
    console.log('Auto starting bot for', num);
    startBot(num, false);
  }
});
