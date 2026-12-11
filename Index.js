const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const groupCache = new Map();
const alreadyReacted = new Set();
let botEnabled = true;
let lastReadTime = 0;
let isRateLimited = false;
async function getGroupInfo(sock, jid) {
    const cached = groupCache.get(jid);
    if (cached && Date.now() - cached.time < 10 * 60 * 1000) return cached;
    const meta = await sock.groupMetadata(jid);
    const admins = new Set(meta.participants.filter(p => p.admin === 'admin' || p.admin === 'superadmin').map(p => p.id));
    meta.participants.forEach(p => { if (p.lid) admins.add(p.lid); if (p.jid) admins.add(p.jid); });
    const info = { admins, memberCount: meta.participants.length, time: Date.now() };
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
        if (!remoteJid?.endsWith('@g.us')) return;
        if (alreadyReacted.has(msg.key.id)) return;
        try {
            const sender = msg.key.participant || msg.key.participantAlt || remoteJid;
            const groupInfo = await getGroupInfo(sock, remoteJid);
            const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
            if (!text) return;
            const cmd = text.trim().toLowerCase();
            if (cmd === '.status') { await sock.sendMessage(remoteJid, { text: botEnabled ? `✅ Bot *ON* hai\nMembers: ${groupInfo.memberCount}` : '❌ Bot *OFF* hai' }); return; }
            if (cmd === '.off') { if (!groupInfo.admins.has(sender)) return; botEnabled = false; await sock.sendMessage(remoteJid, { text: '❌ Bot OFF hai' }); return; }
            if (cmd === '.on') { if (!groupInfo.admins.has(sender)) return; botEnabled = true; await sock.sendMessage(remoteJid, { text: '✅ Bot ON hai' }); return; }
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
