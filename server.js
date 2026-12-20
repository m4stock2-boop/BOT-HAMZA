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
      lastQR = null;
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

  // Bot Auto Reply - Yahan apna reply badal sakte ho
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

// Home Page - QR + Pairing dono
app.get('/', (req, res) => {
  res.send(`
  <html><head><title>WhatsApp Bot</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>
