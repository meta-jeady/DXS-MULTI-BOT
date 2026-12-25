require('dotenv').config();
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage, makeCacheableSignalKeyStore, Browsers, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const sharp = require('sharp');
const config = require('./config');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = Number(process.env.PORT || 3000);
const PREFIX = config.PREFIX || '.';
const OWNER_NUMBER = String(config.OWNER_NUMBER).replace(/\D/g, '');
const CHANNEL_URL = process.env.CHANNEL_URL || 'https://whatsapp.com/channel/0029VbE0WHTKWEKo9iyxl43e';
const PANEL_URL = process.env.PANEL_URL || 'https://mon-bot-13-2.onrender.com/';
const SESSIONS_DIR = config.SESSION_DIR || './sessions';
const LOGO_PATH = path.join(__dirname, config.LOGO_PATH || 'logo.jpg');

const sessions = {};
const warnings = {};
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function getNumber(jid) {
  if (!jid) return '';
  return String(jid).split(':')[0].split('@')[0].replace(/\D/g, '');
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function isGroupJid(jid) { return String(jid || '').endsWith('@g.us'); }

function getMessageText(m) {
  if (!m) return '';
  if (m.conversation) return m.conversation;
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
  if (m.imageMessage?.caption) return m.imageMessage.caption;
  if (m.videoMessage?.caption) return m.videoMessage.caption;
  if (m.viewOnceMessage?.message) return getMessageText(m.viewOnceMessage.message);
  if (m.viewOnceMessageV2?.message) return getMessageText(m.viewOnceMessageV2.message);
  if (m.viewOnceMessageV2Extension?.message) return getMessageText(m.viewOnceMessageV2Extension.message);
  return '';
}

function createMenu(isGroup) {
  return `╭━━━〔 *🤖 ${config.BOT_NAME} ${config.VERSION}* 〕━━━╮
┃ 👑 OWNER: ${config.OWNER_NAME} ${OWNER_NUMBER}
┃ ⚙️ PREFIX: [ ${PREFIX} ]
┃ 📡 BOTS: ${Object.keys(sessions).length}
┃ 📱 CHAT: ${isGroup ? 'GROUPE' : 'PRIVÉ'}
┣━━━〔 *⚡ 18 COMMANDES* 〕━━━
┃ 1 ➤ ${PREFIX}menu
┃ 2 ➤ ${PREFIX}ping
┃ 3 ➤ ${PREFIX}info
┃ 4 ➤ ${PREFIX}owner
┃ 5 ➤ ${PREFIX}tagall [txt]
┃ 6 ➤ ${PREFIX}hidetag [txt]
┃ 7 ➤ ${PREFIX}kick @user
┃ 8 ➤ ${PREFIX}promote @user
┃ 9 ➤ ${PREFIX}demote @user
┃ 10 ➤ ${PREFIX}open
┃ 11 ➤ ${PREFIX}close
┃ 12 ➤ ${PREFIX}antilink on/off
┃ 13 ➤ ${PREFIX}welcome on/off
┃ 14 ➤ ${PREFIX}vv
┃ 15 ➤ ${PREFIX}antivv on/off
┃ 16 ➤ ${PREFIX}s
┃ 17 ➤ ${PREFIX}toimg
┃ 18 ➤ ${PREFIX}invite
╰━━━━━━━━━━━━━━━━━━━━━━━╯
📢 ${CHANNEL_URL}
🌐 ${PANEL_URL}
${config.SIGNATURE}`;
}

async function startSession(number) {
  number = getNumber(number);
  if (!number) throw new Error('Numéro invalide');
  if (sessions[number]?.sock) return sessions[number].sock;

  const sessionPath = path.join(SESSIONS_DIR, number);
  if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
  const { version } = await fetchLatestBaileysVersion();
  console.log('WA Version:', version.join('.'));

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    browser: Browsers.ubuntu('Chrome'),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
    },
    markOnlineOnConnect: false,
    syncFullHistory: false,
    connectTimeoutMs: 60000,
    keepAliveIntervalMs: 30000
  });

  let readyResolve;
  sock._ready = new Promise(r => { readyResolve = r; });

  sessions[number] = {
    sock,
    owner: number,
    antilink: config.ANTILINK_DEFAULT,
    welcome: config.WELCOME_DEFAULT,
    antivv: true,
    connected: false
  };

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) readyResolve();

    if (connection === 'open') {
      sessions[number].connected = true;
      console.log(`✅ ${number} CONNECTÉ`);
    }

    if (connection === 'close') {
      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
      console.log('❌ Close', number, statusCode, lastDisconnect?.error?.message);
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      const wasConnected = sessions[number]?.connected;
      delete sessions[number];

      if (shouldReconnect && wasConnected) {
        setTimeout(() => startSession(number).catch(() => {}), 5000);
      } else if (!shouldReconnect) {
        try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch {}
      }
    }
  });

  sock.ev.on('group-participants.update', async (update) => {
    try {
      const { id, participants, action } = update;
      if (!sessions[number]?.welcome) return;
      const metadata = await sock.groupMetadata(id);
      const logo = fs.existsSync(LOGO_PATH) ? fs.readFileSync(LOGO_PATH) : null;
      const date = new Date().toLocaleDateString('fr-FR');

      for (const participant of participants) {
        const pNum = getNumber(participant);
        if (pNum === getNumber(sock.user?.id)) continue;
        let text = null;
        if (action === 'add') text = `╭━━━〔 *🎉 WELCOME* 〕━━━╮\n┃ 👋 Salut @${pNum}!\n┃ 🏷️ *${metadata.subject}*\n┃ 👥 ${metadata.participants.length} membres\n┃ 📅 ${date}\n╰━━━━━━━━━━━━━━━━━━━╯\n${config.SIGNATURE}`;
        if (action === 'remove') text = `╭━━━〔 *👋 BYE BYE* 〕━━━╮\n┃ 😢 @${pNum} a quitté\n┃ 🏷️ *${metadata.subject}*\n┃ 👥 Reste: ${metadata.participants.length}\n┃ 📅 ${date}\n╰━━━━━━━━━━━━━━━━━━━╯\n${config.SIGNATURE}`;
        if (!text) continue;
        if (logo) await sock.sendMessage(id, { image: logo, caption: text, mentions: [participant] });
        else await sock.sendMessage(id, { text, mentions: [participant] });
      }
    } catch (e) { console.log('Welcome Error:', e.message); }
  });

  sock.ev.on('messages.upsert', async (event) => {
    if (event.type !== 'notify') return;
    for (const msg of event.messages || []) {
      try {
        if (!msg?.message) continue;
        const from = msg.key?.remoteJid;
        if (!from || from === 'status@broadcast') continue;
        const isGroup = isGroupJid(from);
        const sender = msg.key?.participant || from;
        const senderNum = getNumber(sender);
        const isOwner = msg.key?.fromMe || senderNum === number || senderNum === OWNER_NUMBER;
        const text = getMessageText(msg.message).trim();
        const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

        const viewOnceRaw = msg.message?.viewOnceMessage || msg.message?.viewOnceMessageV2 || msg.message?.viewOnceMessageV2Extension;
        if (viewOnceRaw?.message && sessions[number]?.antivv && !msg.key.fromMe) {
          try {
            const inner = viewOnceRaw.message;
            const mType = Object.keys(inner)[0];
            const buffer = await downloadMediaMessage({ message: inner }, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
            if (mType.includes('image')) await sock.sendMessage(from, { image: buffer, caption: `👁️ AntiVV de @${senderNum}`, mentions: [sender] });
            else if (mType.includes('video')) await sock.sendMessage(from, { video: buffer, caption: `👁️ AntiVV de @${senderNum}`, mentions: [sender] });
            else if (mType.includes('audio')) await sock.sendMessage(from, { audio: buffer, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: msg });
          } catch (e) { console.log('AntiVV error:', e.message); }
        }

        if (isGroup && sessions[number]?.antilink && text) {
          const linkRegex = /(https?:\/\/|www\.|chat\.whatsapp\.com|wa\.me|t\.me)/i;
          if (linkRegex.test(text) && !isOwner) {
            const meta = await sock.groupMetadata(from);
            const p = meta.participants.find(x => getNumber(x.id) === senderNum);
            if (!p?.admin) {
              const key = `${from}_${senderNum}`;
              warnings[key] = (warnings[key] || 0) + 1;
              try { await sock.sendMessage(from, { delete: msg.key }); } catch {}
              if (warnings[key] < 3) await sock.sendMessage(from, { text: `🚫 @${senderNum} Lien interdit! Avertissement ${warnings[key]}/3`, mentions: [sender] });
              else {
                await sock.sendMessage(from, { text: `💥 @${senderNum} KICKÉ - 3 liens`, mentions: [sender] });
                await sock.groupParticipantsUpdate(from, [sender], 'remove');
                delete warnings[key];
              }
              continue;
            }
          }
        }

        if (!text.startsWith(PREFIX)) continue;
        const parts = text.slice(PREFIX.length).trim().split(/\s+/);
        const command = (parts.shift() || '').toLowerCase();
        const args = parts.join(' ');
        const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];

        if (command === 'menu') {
          const menu = createMenu(isGroup);
          if (fs.existsSync(LOGO_PATH)) await sock.sendMessage(from, { image: fs.readFileSync(LOGO_PATH), caption: menu }, { quoted: msg });
          else await sock.sendMessage(from, { text: menu }, { quoted: msg });
        }
        else if (command === 'ping') {
          const start = Date.now();
          await sock.sendMessage(from, { text: `🏓 Pong *${Date.now() - start}ms*\n${config.SIGNATURE}` }, { quoted: msg });
        }
        else if (command === 'info') {
          const meta = isGroup ? await sock.groupMetadata(from) : null;
          await sock.sendMessage(from, { text: `*🤖 ${config.BOT_NAME} ${config.VERSION}*\n👑 Owner: ${OWNER_NUMBER}\n📡 Bots: ${Object.keys(sessions).length}\n💾 Uptime: ${Math.floor(process.uptime() / 60)}min\n${isGroup ? `👥 Groupe: ${meta.subject}\n👤 Membres: ${meta.participants.length}` : '📱 Privé'}` }, { quoted: msg });
        }
        else if (command === 'owner') {
          await sock.sendMessage(from, { contacts: { displayName: config.OWNER_NAME, contacts: [{ vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:${config.OWNER_NAME}\nTEL;type=CELL;type=VOICE;waid=${OWNER_NUMBER}:+${OWNER_NUMBER}\nEND:VCARD` }] } }, { quoted: msg });
        }
        else if (command === 'tagall') {
          if (!isGroup) return await sock.sendMessage(from, { text: '❌ Groupe seulement' }, { quoted: msg });
          const meta = await sock.groupMetadata(from);
          let txt = args ? `${args}\n\n` : '';
          for (const p of meta.participants) txt += `@${getNumber(p.id)}\n`;
          await sock.sendMessage(from, { text: txt.trim(), mentions: meta.participants.map(p => p.id) }, { quoted: msg });
        }
        else if (command === 'hidetag') {
          if (!isGroup || !isOwner) return;
          const meta = await sock.groupMetadata(from);
          await sock.sendMessage(from, { text: args || '👋', mentions: meta.participants.map(p => p.id) });
        }
        else if (command === 'kick' || command === 'promote' || command === 'demote') {
          if (!isGroup || !isOwner || !mentioned[0]) return;
          await sock.groupParticipantsUpdate(from, [mentioned[0]], command === 'kick' ? 'remove' : command);
        }
        else if (command === 'open' || command === 'close') {
          if (!isGroup || !isOwner) return;
          await sock.groupSettingUpdate(from, command === 'open' ? 'not_announcement' : 'announcement');
        }
        else if (command === 'antilink' || command === 'welcome' || command === 'antivv') {
          if (!isOwner) return;
          sessions[number][command] = args === 'on';
          await sock.sendMessage(from, { text: `${command} ${sessions[number][command] ? 'ON ✅' : 'OFF ❌'}` }, { quoted: msg });
        }
        else if (command === 'vv') {
          if (!quoted) return await sock.sendMessage(from, { text: '❌ Réponds à une vue unique avec .vv' }, { quoted: msg });
          try {
            let qInner = quoted.viewOnceMessage?.message || quoted.viewOnceMessageV2?.message || quoted.viewOnceMessageV2Extension?.message || quoted;
            const buffer = await downloadMediaMessage({ message: qInner }, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
            const mType = Object.keys(qInner)[0];
            if (mType.includes('image')) await sock.sendMessage(from, { image: buffer, caption: '✅ Vue unique récupérée' }, { quoted: msg });
            else if (mType.includes('video')) await sock.sendMessage(from, { video: buffer, caption: '✅ Vue unique récupérée' }, { quoted: msg });
            else if (mType.includes('audio')) await sock.sendMessage(from, { audio: buffer, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: msg });
          } catch (e) { await sock.sendMessage(from, { text: `❌ Erreur .vv : ${e.message}` }, { quoted: msg }); }
        }
        else if (command === 's' || command === 'sticker') {
          const q = quoted || msg.message;
          if (!q?.imageMessage) return await sock.sendMessage(from, { text: '❌ Réponds à une image avec .s' }, { quoted: msg });
          const buffer = await downloadMediaMessage({ message: q }, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
          const webp = await sharp(buffer).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp().toBuffer();
          await sock.sendMessage(from, { sticker: webp }, { quoted: msg });
        }
        else if (command === 'toimg') {
          if (!quoted?.stickerMessage) return await sock.sendMessage(from, { text: '❌ Réponds à un sticker avec .toimg' }, { quoted: msg });
          const buffer = await downloadMediaMessage({ message: quoted }, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
          const png = await sharp(buffer).png().toBuffer();
          await sock.sendMessage(from, { image: png }, { quoted: msg });
        }
        else if (command === 'invite') {
          if (!isGroup || !isOwner) return await sock.sendMessage(from, { text: '❌ Groupe + Owner seulement' }, { quoted: msg });
          try {
            const code = await sock.groupInviteCode(from);
            const meta = await sock.groupMetadata(from);
            await sock.sendMessage(from, { text: `╭━━━〔 *🔗 INVITATION* 〕━━━╮\n┃ 🏷️ ${meta.subject}\n┃ 🔗 https://chat.whatsapp.com/${code}\n╰━━━━━━━━━━━━━━━━━━━╯` }, { quoted: msg });
          } catch { await sock.sendMessage(from, { text: '❌ Je dois être admin.' }, { quoted: msg }); }
        }
      } catch (e) { console.error(e.message); }
    }
  });

  return sock;
}

app.get('/api/status', (req, res) => {
  const bots = Object.entries(sessions).filter(([, s]) => s.connected).map(([n]) => n);
  res.json({ total: bots.length, bots, uptime: process.uptime() });
});

app.post('/api/pair', async (req, res) => {
  try {
    const num = getNumber(req.body.number);
    if (!num || num.length < 10) return res.status(400).json({ error: 'Numéro invalide, format 2376XXXXXXXX' });
    if (sessions[num]?.connected) return res.json({ error: 'Déjà connecté', number: num });

    if (sessions[num]) {
      try { sessions[num].sock.end(); } catch {}
      delete sessions[num];
      await sleep(1000);
    }
    // Toujours repartir propre pour un nouveau pairing
    fs.rmSync(path.join(SESSIONS_DIR, num), { recursive: true, force: true });

    const sock = await startSession(num);
    await Promise.race([sock._ready, sleep(20000)]);
    await sleep(2000);

    if (!sessions[num]) throw new Error('Connexion fermée par WhatsApp, réessaie dans 1 min');
    if (sock.authState.creds.registered) return res.json({ error: 'Déjà enregistré', number: num });

    const code = await sock.requestPairingCode(num);
    const formatted = code?.match(/.{1,4}/g)?.join('-') || code;
    res.json({ code: formatted, number: num });
  } catch (e) {
    console.error('Pair error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => console.log(`🚀 ${config.BOT_NAME} sur port ${PORT}`));

if (fs.existsSync(SESSIONS_DIR)) {
  fs.readdirSync(SESSIONS_DIR).forEach((n) => {
    if (/^\d+$/.test(n)) startSession(n).catch(() => {});
  });
}
