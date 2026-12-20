const express = require('express');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const fs = require('fs');
const app = express();
const PORT = process.env.PORT || 8080;
app.use(express.json());
app.use(express.static('public'));

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const activeSockets = new Map();
const archivedChats = new Set();

function getBcastFile(sessionId){ return `sessions/${sessionId}/bcast.json`; }
function loadBcast(sessionId){
  try { const f = getBcastFile(sessionId); if(fs.existsSync(f)) return JSON.parse(fs.readFileSync(f)); } catch(e){}
  return [];
}
function saveBcast(sessionId, list){ fs.writeFileSync(getBcastFile(sessionId), JSON.stringify(list)); }

async function startBot(sessionId) {
  if (activeSockets.has(sessionId)) return activeSockets.get
