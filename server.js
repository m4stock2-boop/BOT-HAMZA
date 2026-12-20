const express = require('express');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());

let sock = null;
let lastQR = null;
let isConnected = false;
let currentNumber = null;

async function startBot(number) {
  if (sock) {
    try { sock.end(); } catch(e) {}
  }
  const authPath = path.join(__dirname, 'auth_' + number);
  const { state, saveCreds } = await useMultiFileAuthState(authPath);

  sock = makeWASocket({
    auth: state,
    printQRInTerminal: false,
    browser: ['Chrome', 'Chrome', '1.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      lastQR = await QRCode.toDataURL(qr);
      console.log('QR GENERATED');
    }

    if (connection === 'close') {
      isConnected = false;
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Connection closed, reconnect:', shouldReconnect);
      if (shouldReconnect) {
        setTimeout(() => startBot(number), 3000);
      }
    } else if (connection === 'open') {
      isConnected = true;
      lastQR = null;
      console.log('CONNECTED SUCCESSFULLY!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    try {
      const msg = messages[0];
      if (!msg.message || msg.key.fromMe) return;
      const from = msg.key.remoteJid;
      const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
      if (!text) return;
      console.log('Message from:', from, 'Text:', text);
      await sock.sendMessage(from, { text: 'Hello! Bot online hai ✅ Tumne likha: ' + text });
    } catch(e) { console.log(e); }
  });

  return sock;
}

app.get('/', (req, res) => {
  res.send(`
  <html><head><title>WhatsApp Bot</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>
  body{font-family:sans-serif;text-align:center;padding:20px;background:#f0f2f5}
  .box{background:white;padding:25px;border-radius:15px;max-width:400px;margin:auto;box-shadow:0 2px 10px rgba(0,0,0,0.1)}
  input{padding:12px;width:90%;margin:10px 0;border:1px solid #ddd;border-radius:8px;font-size:16px}
  button{padding:12px 20px;background:#25D366;color:white;border:none;border-radius:8px;font-size:16px;cursor:pointer;width:100%;margin:5px 0}
  #qrImg{width:250px;height:250px;margin:15px auto;display:none;border:1px solid #eee}
  .code{font-size:28px;letter-spacing:5px;font-weight:bold;color:#25D366;margin:15px}
  </style></head><body>
  <div class="box">
    <h2>🤖 WhatsApp Bot</h2>
    <p>Apna Number Likho (92 ke sath)</p>
    <input id="num" placeholder="923198707968" value="923198707968">
    <button onclick="getCode()">Pairing Code Lo</button>
    <button onclick="getQR()" style="background:#128C7E">QR Code Lo</button>
    <div id="result"></div>
    <img id="qrImg">
    <p id="status" style="color:#666"></p>
  </div>
  <script>
    async function getCode(){
      const n=document.getElementById('num').value;
      document.getElementById('result').innerHTML='Code ban raha hai...';
      const r=await fetch('/api/pair/'+n); const d=await r.json();
      if(d.code) document.getElementById('result').innerHTML='<div class="code">'+d.code+'</div><p>Is code ko WhatsApp > Linked Devices > Link with phone number me dalo</p>';
      else document.getElementById('result').innerHTML=d.message||'Error';
    }
    async function getQR(){
      const n=document.getElementById('num').value;
      document.getElementById('qrImg').style.display='none';
      document.getElementById('status').innerHTML='QR ban raha hai, 10 sec wait karo...';
      await fetch('/api/start/'+n);
      let tries = 0;
      let timer = setInterval(async()=>{
        tries++;
        const r=await fetch('/api/qr/'+n); const d=await r.json();
        if(d.qr){
          document.getElementById('qrImg').src=d.qr;
          document.getElementById('qrImg').style.display='block';
          document.getElementById('status').innerHTML='Ab is QR ko WhatsApp se scan karo';
          clearInterval(timer);
        } else if(tries > 6){
          document.getElementById('status').innerHTML='QR nahi bana, dobara QR button dabao';
          clearInterval(timer);
        } else {
          document.getElementById('status').innerHTML='QR ban raha hai... '+tries+' / 6';
        }
      },3000);
    }
    setInterval(async()=>{
      const n=document.getElementById('num').value;
      const r=await fetch('/api/status/'+n); const d=await r.json();
      if(d.connected) document.getElementById('status').innerHTML='✅ CONNECTED HO GAYA!';
    },5000);
  </script></body></html>
  `);
});

app.get('/api/start/:number', async (req, res) => {
  const number = req.params.number;
  currentNumber = number;
  lastQR = null;
  if (sock) { try { sock.end(); } catch(e){} sock = null; }
  await startBot(number);
  res.json({ message: 'Bot start ho raha hai' });
});

app.get('/api/pair/:number', async (req, res) => {
  try {
    const number = req.params.number;
    currentNumber = number;
    if (!sock || !isConnected) {
      await startBot(number);
    }
    await new Promise(r => setTimeout(r, 8000));
    if (!sock) return res.json({ message: 'Bot start nahi hua' });
    if (isConnected) return res.json({ message: 'Pehle se Connected hai!' });
    const code = await sock.requestPairingCode(number);
    res.json({ code });
  } catch (e) {
    console.log(e);
    res.json({ message: 'Connection Closed - Dobara Try karo' });
  }
});

app.get('/api/qr/:number', async (req, res) => {
  if (lastQR) {
    res.json({ qr: lastQR });
  } else {
    res.json({ qr: null, message: 'QR ban raha hai' });
  }
});

app.get('/api/status/:number', (req, res) => {
  res.json({ connected: isConnected });
});

app.get('/api/reset/:number', (req, res) => {
  const number = req.params.number;
  try {
    const p = path.join(__dirname, 'auth_' + number);
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
    if (sock) { try { sock.end(); } catch(e){} sock = null; }
    lastQR = null; isConnected = false;
    res.json({ message: 'Deleted - Ab dobara try karo' });
  } catch(e) { res.json({ message: 'Error: ' + e.message }); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Server running on ' + PORT));
