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
function loadBcast(sessionId){ try { const f = getBcastFile(sessionId); if(fs.existsSync(f)) return JSON.parse(fs.readFileSync(f)); } catch(e){} return []; }
function saveBcast(sessionId, list){ fs.writeFileSync(getBcastFile(sessionId), JSON.stringify(list)); }
async function startBot(sessionId) {
  if (activeSockets.has(sessionId)) return activeSockets.get(sessionId);
  const sessionPath = `sessions/${sessionId}`;
  if(!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, {recursive:true});
  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
  const sock = makeWASocket({ auth: state, logger: pino({level:'silent'}), markOnlineOnConnect:false, syncFullHistory:false, browser:['Chrome','Chrome','110.0.0.0'], getMessage: async()=>undefined });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('chats.update', (updates) => { for (const chat of updates) { if (chat.archived === true) archivedChats.add(chat.id); if (chat.archived === false) archivedChats.delete(chat.id); } });
  sock.ev.on('connection.update', (u)=>{ if(u.connection==='close'){ const r = u.lastDisconnect?.error instanceof Boom ? u.lastDisconnect.error.output.statusCode : 0; if(r!==DisconnectReason.loggedOut) setTimeout(()=>startBot(sessionId),5000); } else if(u.connection==='open') console.log(`Connected: ${sessionId}`); });
  let botEnabled = true;
  const groupCache = new Map();
  const alreadyReacted = new Set();
  async function getGroupInfo(jid){
    const c = groupCache.get(jid);
    if(c && Date.now()-c.time < 10*60*1000) return c;
    const meta = await sock.groupMetadata(jid);
    const admins = new Set(meta.participants.filter(p=>p.admin==='admin'||p.admin==='superadmin').map(p=>p.id));
    meta.participants.forEach(p=>{ if(p.lid) admins.add(p.lid); if(p.jid) admins.add(p.jid); });
    const info = { admins, memberCount: meta.participants.length, time: Date.now(), name: meta.subject };
    groupCache.set(jid, info); return info;
  }
  sock.ev.on('messages.upsert', async ({messages})=>{
    const msg = messages[0];
    if(!msg?.message) return;
    const remoteJid = msg.key.remoteJid;
    const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
    if(!text) return;
    const cmd = text.trim().toLowerCase();
    const isFromMe = msg.key.fromMe;
    const sender = msg.key.participant || msg.key.participantAlt || remoteJid;
    let broadcastGroups = loadBcast(sessionId);
    if(remoteJid.endsWith('@s.whatsapp.net')){
      if(isFromMe) return;
      if(cmd==='.bcastlist'){
        let target = broadcastGroups;
        if(target.length===0){ try{ const all = await sock.groupFetchAllParticipating(); target = Object.keys(all); }catch(e){} }
        let reply = `Total Groups: ${target.length}\n`;
        for(let i=0;i<target.length;i++){ try{ const g = await getGroupInfo(target[i]); reply += `${i+1}. ${g.name}\n`; }catch(e){ reply += `${i+1}. ${target[i]}\n`; } }
        await sock.sendMessage(remoteJid,{text:reply}); return;
      }
      if(cmd.startsWith('.broadcast ')){
        const bmsg = text.trim().slice(11).trim();
        if(!bmsg){ await sock.sendMessage(remoteJid,{text:'Likho: .broadcast tumhara message'}); return; }
        let targetGroups = broadcastGroups;
        try{ const all = await sock.groupFetchAllParticipating(); const allIds = Object.keys(all); if(targetGroups.length===0) targetGroups = allIds; }catch(e){}
        if(targetGroups.length===0){ await sock.sendMessage(remoteJid,{text:'Koi group nahi mila.'}); return; }
        await sock.sendMessage(remoteJid,{text:`Broadcast start: ${targetGroups.length} groups me...`});
        for(const gid of targetGroups){ try{ await sock.sendMessage(gid,{text:bmsg}); await delay(2000); }catch(e){} }
        await sock.sendMessage(remoteJid,{text:`Done! ${targetGroups.length} groups me bhej diya.`}); return;
      }
      return;
    }
    if(!remoteJid?.endsWith('@g.us')) return;
    if(alreadyReacted.has(msg.key.id)) return;
    try{
      const groupInfo = await getGroupInfo(remoteJid);
      if(cmd==='.addbcast'){ if(!broadcastGroups.includes(remoteJid)){ broadcastGroups.push(remoteJid); saveBcast(sessionId, broadcastGroups); } await sock.sendMessage(remoteJid,{text:'Ye group broadcast list me add ho gaya.'}); return; }
      if(cmd==='.delbcast'){ broadcastGroups = broadcastGroups.filter(g=>g!==remoteJid); saveBcast(sessionId, broadcastGroups); await sock.sendMessage(remoteJid,{text:'Ye group broadcast list se hata diya.'}); return; }
      if(isFromMe) return;
      if(!groupInfo.admins.has(sender)) return;
      if(cmd==='.status'){ await sock.sendMessage(remoteJid,{text: botEnabled ? `Bot ON hai Members: ${groupInfo.memberCount}` : 'Bot OFF hai'}); return; }
      if(cmd==='.off'){ botEnabled=false; await sock.sendMessage(remoteJid,{text:'Bot OFF hai'}); return; }
      if(cmd==='.on'){ botEnabled=true; await sock.sendMessage(remoteJid,{text:'Bot ON hai'}); return; }
      if(!botEnabled) return;
      if(cmd.startsWith('.')) return;
      if(groupInfo.memberCount <= 10) return;
      if(archivedChats.has(remoteJid)){ return; }
      alreadyReacted.add(msg.key.id);
      await delay(45000);
      await sock.sendMessage(remoteJid,{react:{text:'🚬', key: msg.key}});
    }catch(e){ console.log(e.message); }
  });
  activeSockets.set(sessionId, sock);
  return sock;
}
app.post('/api/pair', async (req,res)=>{
  const { number } = req.body;
  if(!number || number.length < 10) return res.json({success:false, message:'Sahi number likho jese 923001234567'});
  const clean = number.replace(/[^0-9]/g,'');
  try{
    const sessionPath = `sessions/${clean}`;
    const sockOld = activeSockets.get(clean);
    if(sockOld){ try{ sockOld.end(); }catch(e){} activeSockets.delete(clean); }
    if(fs.existsSync(sessionPath + '/creds.json')){
      try{ const creds = JSON.parse(fs.readFileSync(sessionPath + '/creds.json')); if(creds.registered) return res.json({success:false, message:'Ye number pehle se connected hai'}); }catch(e){}
    }
    const sock = await startBot(clean);
    await new Promise(r=>setTimeout(r, 3000));
    const code = await sock.requestPairingCode(clean);
    res.json({success:true, code});
  }catch(e){ console.log('Pair error:', e.message); res.json({success:false, message:'Connection Closed - Dobara Try karo, 10 sec wait kar ke'}); }
});
app.get('/api/reset/:number', async (req,res)=>{
  const clean = req.params.number.replace(/[^0-9]/g,'');
  const sock = activeSockets.get(clean);
  if(sock){ try{ sock.end(); }catch(e){} activeSockets.delete(clean); }
  try{ fs.rmSync(`sessions/${clean}`, {recursive:true, force:true}); }catch(e){}
  res.json({success:true, message:'Session delete ho gaya, ab dobara Pairing Code lo'});
});
app.get('/api/status/:number', async (req,res)=>{ const sock = activeSockets.get(req.params.number); res.json({connected: !!sock}); });
app.listen(PORT, '0.0.0.0', ()=> console.log(`Server ON hai - Port ${PORT}`));
