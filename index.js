require('dotenv').config();
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage, makeCacheableSignalKeyStore, Browsers } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = Number(process.env.PORT || 3000);
const PREFIX = process.env.PREFIX || '.';
const OWNER_NUMBER = String(process.env.OWNER_NUMBER || '237687960259').replace(/\D/g, '');
const ADMIN_KEY = process.env.ADMIN_KEY || 'DXS2026';
const CHANNEL_URL = process.env.CHANNEL_URL || 'https://whatsapp.com/channel/0029VbE0WHTKWEKo9iyxl43e';
const PANEL_URL = process.env.PANEL_URL || 'https://mon-bot-13-2.onrender.com/';
const SESSIONS_DIR = process.env.SESSIONS_DIR || './sessions';
const LOGO_PATH = path.join(__dirname, 'logo.jpg');

const sessions = {};
const warnings = {};
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function getNumber(jid) { if (!jid) return ''; return String(jid).split(':')[0].split('@')[0].replace(/\D/g, ''); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function getMessageText(m) {
    if (!m) return '';
    if (m.conversation) return m.conversation;
    if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
    if (m.imageMessage?.caption) return m.imageMessage.caption;
    if (m.videoMessage?.caption) return m.videoMessage.caption;
    if (m.buttonsResponseMessage?.selectedButtonId) return m.buttonsResponseMessage.selectedButtonId;
    if (m.listResponseMessage?.singleSelectReply?.selectedRowId) return m.listResponseMessage.singleSelectReply.selectedRowId;
    if (m.viewOnceMessage?.message) return getMessageText(m.viewOnceMessage.message);
    if (m.viewOnceMessageV2?.message) return getMessageText(m.viewOnceMessageV2.message);
    return '';
}
function isGroupJid(jid) { return String(jid || '').endsWith('@g.us'); }

function createMenu(number, isGroup) {
    return `╭━━━〔 *🤖 D×S BØT V14* 〕━━━╮
┃ 👑 OWNER : ${OWNER_NUMBER}
┃ ⚙️ PREFIX : [ ${PREFIX} ]
┃ 🚀 VERSION : 14.0 PRO
┃ 📡 BOTS ACTIFS : ${Object.keys(sessions).length}
┃ 📱 CHAT : ${isGroup? 'GROUPE' : 'PRIVÉ'}
┣━━━〔 *⚡ GENERAL* 〕━━━
┃ ➤ ${PREFIX}ping
┃ ➤ ${PREFIX}menu
┃ ➤ ${PREFIX}info
┃ ➤ ${PREFIX}owner
┣━━━〔 *👥 GROUPE* 〕━━━
┃ ➤ ${PREFIX}tagall | ${PREFIX}hidetag
┃ ➤ ${PREFIX}kick | ${PREFIX}promote | ${PREFIX}demote
┃ ➤ ${PREFIX}open | ${PREFIX}close
┃ ➤ ${PREFIX}antilink on/off | ${PREFIX}welcome on/off
┣━━━〔 *🛠️ OUTILS* 〕━━━
┃ ➤ ${PREFIX}vv
╰━━━━━━━━━━━━━━━━━━━━━━━╯
📢 ${CHANNEL_URL}
🌐 ${PANEL_URL}
> © D×S BOT V14 - Kčø4p tech`;
}

async function startSession(number) {
    number = getNumber(number);
    if (!number) throw new Error('Numéro invalide');
    const sessionPath = path.join(SESSIONS_DIR, number);
    if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const sock = makeWASocket({
        logger: pino({ level: 'silent' }),
        browser: Browsers.ubuntu('Chrome'),
        auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
        markOnlineOnConnect: false, syncFullHistory: false
    });
    sessions[number] = { sock, owner: number, antilink: false, welcome: true, connected: false };
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async update => {
        const { connection, lastDisconnect } = update;
        if (connection === 'open') {
            sessions[number].connected = true;
            sessions[number].botJid = sock.user?.id;
            console.log(`✅ CONNECTÉ : ${number}`);
        }
        if (connection === 'close') {
            sessions[number].connected = false;
            const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
            const shouldReconnect = statusCode!== DisconnectReason.loggedOut;
            console.log(`❌ DÉCONNECTÉ : ${number} | ${statusCode}`);
            delete sessions[number];
            if (shouldReconnect) setTimeout(() => startSession(number).catch(e=>console.error(e)), 5000);
            else { try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch {} }
        }
    });

    sock.ev.on('group-participants.update', async update => {
        try {
            const { id, participants, action } = update;
            if (action!== 'add' ||!sessions[number]?.welcome) return;
            const metadata = await sock.groupMetadata(id);
            for (const participant of participants) {
                if (getNumber(participant) === getNumber(sock.user?.id)) continue;
                await sock.sendMessage(id, { text: `👋 Bienvenue @${getNumber(participant)} dans *${metadata.subject}* 🎉\n\n📢 ${CHANNEL_URL}`, mentions: [participant] });
            }
        } catch(e){ console.error('welcome', e); }
    });

    sock.ev.on('messages.upsert', async event => {
        if (event.type!== 'notify') return;
        for (const msg of event.messages || []) {
            try {
                if (!msg?.message) continue;
                const from = msg.key?.remoteJid;
                if (!from || from === 'status@broadcast') continue;
                const isGroup = isGroupJid(from);
                const sender = msg.key?.participant || from;
                const senderNum = getNumber(sender);
                const botNum = getNumber(sock.user?.id || number);
                const ownerNum = getNumber(number);
                const globalOwner = getNumber(OWNER_NUMBER);
                const isOwner = msg.key?.fromMe || senderNum === ownerNum || senderNum === botNum || senderNum === globalOwner;
                const text = getMessageText(msg.message).trim();
                if (!text) continue;

                if (isGroup && sessions[number]?.antilink && /(https?:\/\/|www\.)/i.test(text)) {
                    const metadata = await sock.groupMetadata(from);
                    const p = metadata.participants.find(p => getNumber(p.id) === senderNum);
                    const isAdmin = p?.admin === 'admin' || p?.admin === 'superadmin';
                    if (!isOwner &&!isAdmin) {
                        const warnKey = `${from}_${senderNum}`;
                        warnings[warnKey] = (warnings[warnKey] || 0) + 1;
                        try { await sock.sendMessage(from, { delete: msg.key }); } catch {}
                        if (warnings[warnKey] < 3) await sock.sendMessage(from, { text: `⚠️ Anti-lien @${senderNum} ${warnings[warnKey]}/3`, mentions: [sender] });
                        else { await sock.sendMessage(from, { text: `❌ Expulsion @${senderNum}`, mentions: [sender] }); try { await sock.groupParticipantsUpdate(from, [sender], 'remove'); } catch {}; delete warnings[warnKey]; }
                        continue;
                    }
                }

                if (!text.startsWith(PREFIX)) continue;
                const parts = text.slice(PREFIX.length).trim().split(/\s+/);
                const command = (parts.shift() || '').toLowerCase();
                const args = parts;
                console.log(`[COMMAND] ${number} | ${command}`);

                if (command === 'menu') {
                    const menu = createMenu(number, isGroup);
                    if (fs.existsSync(LOGO_PATH)) await sock.sendMessage(from, { image: fs.readFileSync(LOGO_PATH), caption: menu });
                    else await sock.sendMessage(from, { text: menu });
                }
                if (command === 'ping') {
                    const start = Date.now();
                    const sent = await sock.sendMessage(from, { text: '🏓 Calcul...' });
                    const latency = Date.now() - start;
                    await sock.sendMessage(from, { text: `🏓 Pong ${latency}ms | Bot en ligne 🟢`, edit: sent.key }).catch(async () => await sock.sendMessage(from, { text: `🏓 Pong ${latency}ms` }));
                }
                if (command === 'antilink') { if (!isGroup) continue; if (!isOwner) return; sessions[number].antilink = args[0] === 'on'; await sock.sendMessage(from, { text: `Antilink ${sessions[number].antilink? 'activé' : 'désactivé'}` }); }
                if (command === 'welcome') { if (!isGroup) continue; if (!isOwner) return; sessions[number].welcome = args[0] === 'on'; await sock.sendMessage(from, { text: `Welcome ${sessions[number].welcome? 'activé' : 'désactivé'}` }); }
                if (command === 'vv' && msg.message?.viewOnceMessageV2) {
                    const quoted = msg.message.viewOnceMessageV2.message;
                    await sock.sendMessage(from, { forward: { key: msg.key, message: quoted } }).catch(async () => {
                        const media = await downloadMediaMessage({ message: quoted }, 'buffer', {}, { logger: pino({level:'silent'}), reuploadRequest: sock.updateMediaMessage });
                        if (media) await sock.sendMessage(from, { image: media, caption: '👁️ ViewOnce récupéré' });
                    });
                }

            } catch(e){ console.error(e); }
        }
    });

    return sock;
}

// API ROUTES
app.get('/', (req,res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.get('/api/status', (req,res) => {
    const all = Object.keys(sessions);
    const isAdmin = req.query.admin === ADMIN_KEY;
    const bots = isAdmin? all : all.map(n => n.slice(0,4)+'****'+n.slice(-4));
    res.json({ total: all.length, bots, totalBots: all.length, uptime: process.uptime() });
});

app.post('/api/pair', async (req,res) => {
    try {
        const num = getNumber(req.body.number);
        if (!num) return res.status(400).json({ error: 'Numéro invalide' });
        let sock = sessions[num]?.sock;
        if (!sock) sock = await startSession(num);
        await sleep(2000);
        const code = await sock.requestPairingCode(num);
        res.json({ code, number: num });
    } catch(e){ console.error(e); res.status(500).json({ error: e.message }); }
});

app.post('/api/delete', (req,res) => {
    if (req.body.admin!== ADMIN_KEY) return res.status(403).json({ error: 'Non autorisé' });
    const num = getNumber(req.body.number);
    const p = path.join(SESSIONS_DIR, num);
    try { if (sessions[num]) delete sessions[num]; if (fs.existsSync(p)) fs.rmSync(p,{recursive:true,force:true}); res.json({ success: true }); }
    catch(e){ res.status(500).json({ error: e.message }); }
});

app.listen(PORT, () => console.log(`🚀 Serveur sur port ${PORT} | ADMIN_KEY=${ADMIN_KEY}`));

// Restore sessions au démarrage - CORRIGÉ
if (fs.existsSync(SESSIONS_DIR)) {
  fs.readdirSync(SESSIONS_DIR).forEach(n => {
    if (/^\d+$/.test(n)) startSession(n).catch(console.error);
  });
}
