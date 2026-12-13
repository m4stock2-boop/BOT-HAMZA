const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const fs = require('fs');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const groupCache = new Map();
const alreadyReacted = new Set();
let botEnabled = true;
let lastReadTime = 0;
let isRateLimited = false;

// --- BROADCAST LIST (saved file me) ---
let broadcastGroups = [];
try { if (fs.existsSync('bcast.json')) broadcastGroups = JSON.parse(fs.readFileSync('bcast.json')); } catch(e) {}
function saveBcast(){ fs.writeFileSync('bcast.json', JSON.stringify(broadcastGroups)); }

async function getGroupInfo(sock, jid) {
    const cached = groupCache.get(jid);
    if (cached && Date.now() - cached.time < 10 * 60 * 1000) return cached;
    const meta = await sock.groupMetadata(jid);
    const admins = new Set(meta.participants.filter(p => p.admin === 'admin' || p.admin === 'superadmin').map(p => p.id));
    meta.participants.forEach(p => { if (p.lid) admins.add(p.lid); if (p.jid) admins.add(p.jid); });
    const info = { admins, memberCount: meta.participants.length, time: Date.now(), name: meta.subject };
    groupCache.set(jid, info);
    return info;
}
async function safeRead(sock, key) {
    if (isRateLimited) return;
    const now = Date.now();
    const wait = 3000 - (now - lastReadTime);
    if (wait > 0) await delay(wait);
    try { await sock.readMessages([key]); lastReadTime = Date.now(); console.log(`👀 Instant Read kar diya`); }
    catch (e) { if (e.message.includes('rate-overlimit')) { isRateLimited = true; setTimeout(() => { isRateLimited = false; }, 60000); } }
}
async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    const sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }), markOnlineOnConnect: false, syncFullHistory: false, keepAliveIntervalMs: 15000, connectTimeoutMs: 60000, defaultQueryTimeoutMs: 60000, browser: ['Chrome', 'Chrome', '110.0.0.0'], getMessage: async () => undefined });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) { console.log('=== SCAN KAREIN ==='); qrcode.generate(qr, { small: true }); }
        if (connection === 'close') { const reason = lastDisconnect?.error instanceof Boom ? lastDisconnect.error.output.statusCode : 0; if (reason !== DisconnectReason.loggedOut) setTimeout(startBot, 5000); }
        else if (connection === 'open') { console.log('🎉 Connected! Bot ON hai'); }
    });
    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg?.message || msg.key.fromMe) return;
        const remoteJid = msg.key.remoteJid;
        const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
        if (!text) return;
        const cmd = text.trim().toLowerCase();
        const sender = msg.key.participant || msg.key.participantAlt || remoteJid;

        // ===== PERSONAL SE BROADCAST (HIDE WALA) =====
        if (remoteJid.endsWith('@s.whatsapp.net')) {
            if (cmd === '.bcastlist') {
                let reply = `📋 Selected Groups: ${broadcastGroups.length}\n`;
                for (let i=0;i<broadcastGroups.length;i++) {
                    try { const g = await getGroupInfo(sock, broadcastGroups[i]); reply += `${i+1}. ${g.name}\n`; } catch(e){ reply += `${i+1}. ${broadcastGroups[i]}\n`; }
                }
                await sock.sendMessage(remoteJid, { text: reply });
                return;
            }
            if (cmd.startsWith('.broadcast ')) {
                const bmsg = text.trim().slice(11).trim();
                if (!bmsg) { await sock.sendMessage(remoteJid, { text: 'Likho: .broadcast tumhara message' }); return; }
                if (broadcastGroups.length === 0) { await sock.sendMessage(remoteJid, { text: 'Koi group selected nahi hai. Pehle group me ja ke .addbcast likho.' }); return; }
                await sock.sendMessage(remoteJid, { text: `🚀 Broadcast start: ${broadcastGroups.length} groups ko bheja ja raha hai...` });
                for (const gid of broadcastGroups) {
                    try {
                        await sock.sendMessage(gid, { text: bmsg });
                        console.log(`✅ Bcast sent to ${gid}`);
                        await delay(2000); // ban se bachne ke liye gap
                    } catch(e){ console.log(`❌ Fail ${gid}: ${e.message}`); }
                }
                await sock.sendMessage(remoteJid, { text: `✅ Done! ${broadcastGroups.length} groups me bhej diya.` });
                return;
            }
            return;
        }

        // ===== GROUP WALA HISSA =====
        if (!remoteJid?.endsWith('@g.us')) return;
        if (alreadyReacted.has(msg.key.id)) return;
        try {
            const groupInfo = await getGroupInfo(sock, remoteJid);
            if (cmd === '.status') { await sock.sendMessage(remoteJid, { text: botEnabled ? `✅ Bot *ON* hai\nMembers: ${groupInfo.memberCount}` : '❌ Bot *OFF* hai' }); return; }
            if (cmd === '.off') { if (!groupInfo.admins.has(sender)) return; botEnabled = false; await sock.sendMessage(remoteJid, { text: '❌ Bot OFF hai' }); return; }
            if (cmd === '.on') { if (!groupInfo.admins.has(sender)) return; botEnabled = true; await sock.sendMessage(remoteJid, { text: '✅ Bot ON hai' }); return; }

            // Add / Remove broadcast group (admin only, hide - group me koi extra msg nahi)
            if (cmd === '.addbcast') {
                if (!groupInfo.admins.has(sender)) return;
                if (!broadcastGroups.includes(remoteJid)) { broadcastGroups.push(remoteJid); saveBcast(); }
                await sock.sendMessage(remoteJid, { text: '✅ Ye group broadcast list me add ho gaya.' });
                return;
            }
            if (cmd === '.delbcast') {
                if (!groupInfo.admins.has(sender)) return;
                broadcastGroups = broadcastGroups.filter(g => g !== remoteJid); saveBcast();
                await sock.sendMessage(remoteJid, { text: '❌ Ye group broadcast list se hata diya.' });
                return;
            }

            if (!groupInfo.admins.has(sender)) return;
            if (!botEnabled) return;
            if (cmd.startsWith('.')) return;
            if (groupInfo.memberCount <= 10) return;
            await safeRead(sock, msg.key);
            alreadyReacted.add(msg.key.id);
            console.log(`📩 Admin TEXT, 45s baad react hoga...`);
            await delay(45000);
            await sock.sendMessage(remoteJid, { react: { text: '🚬', key: msg.key } });
            console.log(`✅ Reacted 🚬`);
        } catch (e) { console.error(e.message); }
    });
}
startBot();
