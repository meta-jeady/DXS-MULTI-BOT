require('dotenv').config();
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    downloadMediaMessage,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const SESSIONS_DIR = process.env.SESSIONS_DIR || path.join(__dirname, 'sessions');
const PREFIX = '.';
const OWNER_NUMBER = '237687960259';
const ADMIN_KEY = process.env.ADMIN_KEY || 'DXS2026';
const PANEL_URL = 'https://mon-bot-13-2.onrender.com/';
const CHANNEL_URL = 'https://whatsapp.com/channel/0029VbE0WHTKWEKo9iyxl43e';
const LOGO_PATH = path.join(__dirname, 'logo.jpg');

const sessions = {};
const warnings = {};

if (!fs.existsSync(SESSIONS_DIR)) {
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

const getNumber = (jid) => {
    if (!jid) return '';
    return jid.split(':')[0].split('@')[0].replace(/\D/g, '');
};

async function startSession(number) {
    const sessionPath = path.join(SESSIONS_DIR, number);
    if (!fs.existsSync(sessionPath)) {
        fs.mkdirSync(sessionPath, { recursive: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: Browsers.macOS('Safari'),
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
        },
        markOnlineOnConnect: true,
        syncFullHistory: false,
        emitOwnEvents: true, // IMPORTANT : privé + tests
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 25000,
        generateHighQualityLinkPreview: true,
        getMessage: async () => undefined
    });

    sessions[number] = {
        sock,
        owner: number,
        antilink: false,
        welcome: true
    };

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'open') {
            console.log(`✅ CONNECTÉ: ${number}`);
            sessions[number].botJid = sock.user?.id;
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            console.log(`❌ Déconnecté ${number} | Code: ${statusCode}`);

            if (shouldReconnect) {
                setTimeout(() => startSession(number), 3000);
            } else {
                delete sessions[number];
                try {
                    fs.rmSync(sessionPath, { recursive: true, force: true });
                } catch {}
            }
        }
    });

    // WELCOME
    sock.ev.on('group-participants.update', async (update) => {
        try {
            const { id, participants, action } = update;
            if (action !== 'add') return;
            if (!sessions[number]?.welcome) return;

            const metadata = await sock.groupMetadata(id);
            for (const participant of participants) {
                const userNum = getNumber(participant);
                if (userNum === getNumber(sock.user?.id)) continue;

                await sock.sendMessage(id, {
                    text: `╭───「 *👋 BIENVENUE* 」
│
│ Salut @${userNum} !
│
│ Groupe : *${metadata.subject}*
│
│ *Vieuw channel 👇*
│ ${CHANNEL_URL}
│
╰───────────────
> DXS BOT`,
                    mentions: [participant]
                });
            }
        } catch (e) {
            console.error('welcome error:', e.message);
        }
    });

    // MESSAGES (groupe + privé)
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        try {
            if (type !== 'notify') return;
            const msg = messages[0];
            if (!msg?.message) return;

            const from = msg.key.remoteJid;
            if (!from || from === 'status@broadcast') return;

            const isGroup = from.endsWith('@g.us');
            const sender = msg.key.participant || from;
            const senderNum = getNumber(sender);
            const botNum = getNumber(sock.user?.id || number);
            const isOwner =
                msg.key.fromMe ||
                senderNum === number ||
                senderNum === botNum ||
                senderNum === OWNER_NUMBER;

            const text =
                msg.message.conversation ||
                msg.message.extendedTextMessage?.text ||
                msg.message.imageMessage?.caption ||
                msg.message.videoMessage?.caption ||
                msg.message.buttonsResponseMessage?.selectedDisplayText ||
                msg.message.listResponseMessage?.title ||
                '';

            // ===== ANTI-LIEN =====
            if (sessions[number]?.antilink && isGroup && text && /https?:\/\/|www\./i.test(text)) {
                try {
                    const metadata = await sock.groupMetadata(from);
                    const participant = metadata.participants.find(p => getNumber(p.id) === senderNum);
                    const isAdmin = participant?.admin === 'admin' || participant?.admin === 'superadmin';
                    if (isOwner || isAdmin) return;

                    const warnKey = `\( {from}_ \){senderNum}`;
                    warnings[warnKey] = (warnings[warnKey] || 0) + 1;
                    const count = warnings[warnKey];

                    try {
                        await sock.sendMessage(from, { delete: msg.key });
                    } catch {}

                    if (count < 3) {
                        await sock.sendMessage(from, {
                            text: `⚠️ *ANTI-LIEN*\n@\( {senderNum}\nAvertissement * \){count}/3*`,
                            mentions: [sender]
                        });
                    } else {
                        await sock.sendMessage(from, {
                            text: `❌ @${senderNum} expulsé (3 liens)`,
                            mentions: [sender]
                        });
                        try {
                            await sock.groupParticipantsUpdate(from, [sender], 'remove');
                        } catch {
                            await sock.sendMessage(from, { text: '⚠️ Bot doit être admin' });
                        }
                        delete warnings[warnKey];
                    }
                } catch (e) {
                    console.error('antilink:', e.message);
                }
                return;
            }

            if (!text || !text.startsWith(PREFIX)) return;

            const args = text.slice(PREFIX.length).trim().split(/ +/);
            const command = (args.shift() || '').toLowerCase();

            const getGroupAdmins = async () => {
                if (!isGroup) return { isAdmin: false, isBotAdmin: false, metadata: null };
                const metadata = await sock.groupMetadata(from);
                let isAdmin = false, isBotAdmin = false;
                for (const p of metadata.participants) {
                    const pNum = getNumber(p.id);
                    const isAdm = p.admin === 'admin' || p.admin === 'superadmin';
                    if (pNum === senderNum && isAdm) isAdmin = true;
                    if (pNum === botNum && isAdm) isBotAdmin = true;
                }
                if (isOwner) isAdmin = true;
                return { isAdmin, isBotAdmin, metadata };
            };

            // ===== COMMANDES (groupe + privé) =====
            if (command === 'menu') {
                const menuText = `╭━━━〔 *🤖 DXS BOT V13* 〕━━━╮
┃ 👑 Owner : ${OWNER_NUMBER}
┃ ⚙️ Prefix : ${PREFIX}
┃ 📡 Bots : ${Object.keys(sessions).length}
┃
┣━━ *GENERAL*
┃ ${PREFIX}ping
┃ ${PREFIX}menu
┃ ${PREFIX}info
┃ ${PREFIX}owner
┃ ${PREFIX}jid
┃ ${PREFIX}restart
┃ ${PREFIX}logo
┃
┣━━ *GROUPE*
┃ ${PREFIX}tagall
┃ ${PREFIX}hidetag
┃ ${PREFIX}open / close
┃ ${PREFIX}kick @user
┃ ${PREFIX}promote / demote
┃ ${PREFIX}welcome on/off
┃
┣━━ *OUTILS*
┃ ${PREFIX}antilink on/off
┃ ${PREFIX}vv
╰━━━━━━━━━━━━━━━━━━╯

📢 ${CHANNEL_URL}
🌐 ${PANEL_URL}
> kčø4p tech`;

                if (fs.existsSync(LOGO_PATH)) {
                    await sock.sendMessage(from, {
                        image: fs.readFileSync(LOGO_PATH),
                        caption: menuText
                    });
                } else {
                    await sock.sendMessage(from, { text: menuText });
                }
            }

            else if (command === 'ping') {
                const t = Date.now();
                const sent = await sock.sendMessage(from, { text: '🏓 ...' });
                await sock.sendMessage(from, {
                    text: `🏓 *Pong* : ${Date.now() - t} ms`,
                    edit: sent.key
                });
            }

            else if (command === 'info') {
                await sock.sendMessage(from, {
                    text: `🤖 *DXS V13*\n👑 ${OWNER_NUMBER}\n📡 Bots: ${Object.keys(sessions).length}\n🌐 ${PANEL_URL}`
                });
            }

            else if (command === 'owner') {
                await sock.sendMessage(from, {
                    text: `👑 *Owner*\nhttps://wa.me/${OWNER_NUMBER}\n\n📢 ${CHANNEL_URL}`
                });
            }

            else if (command === 'jid') {
                await sock.sendMessage(from, { text: `ID:\n${from}` });
            }

            else if (command === 'restart' && isOwner) {
                await sock.sendMessage(from, { text: '🔄 Restart...' });
                delete sessions[number];
                process.exit(1);
            }

            else if ((command === 'logo' || command === 'setpp') && isOwner) {
                const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!quoted?.imageMessage) {
                    return sock.sendMessage(from, { text: '❌ Réponds à une image avec .logo' });
                }
                try {
                    const buffer = await downloadMediaMessage(
                        { message: quoted },
                        'buffer',
                        {},
                        { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
                    );
                    await sock.updateProfilePicture(sock.user.id, buffer);
                    await sock.sendMessage(from, { text: '✅ Logo OK' });
                } catch {
                    await sock.sendMessage(from, { text: '❌ Erreur logo' });
                }
            }

            else if ((command === 'antilink' || command === 'antilnk') && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: 'Usage: .antilink on/off' });
                }
                sessions[number].antilink = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: sessions[number].antilink ? '✅ Anti-lien ON' : '❌ Anti-lien OFF'
                });
            }

            else if (command === 'welcome' && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: 'Usage: .welcome on/off' });
                }
                sessions[number].welcome = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: sessions[number].welcome ? '✅ Welcome ON' : '❌ Welcome OFF'
                });
            }

            else if (command === 'tagall' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins only' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot admin requis' });

                let txt = `*📢 TAG ALL*\n${metadata.subject}\n\n`;
                const mentions = metadata.participants.map(p => {
                    txt += `@${getNumber(p.id)}\n`;
                    return p.id;
                });
                await sock.sendMessage(from, { text: txt, mentions });
            }

            else if (command === 'hidetag' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins only' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot admin requis' });

                await sock.sendMessage(from, {
                    text: args.join(' ') || '📢',
                    mentions: metadata.participants.map(p => p.id)
                });
            }

            else if (command === 'open' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin || (!isBotAdmin && !isOwner)) return;
                await sock.groupSettingUpdate(from, 'not_announcement');
                await sock.sendMessage(from, { text: '🔓 Groupe ouvert' });
            }

            else if (command === 'close' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin || (!isBotAdmin && !isOwner)) return;
                await sock.groupSettingUpdate(from, 'announcement');
                await sock.sendMessage(from, { text: '🔒 Groupe fermé' });
            }

            else if (command === 'kick' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin || (!isBotAdmin && !isOwner)) return;
                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return sock.sendMessage(from, { text: '❌ .kick @user' });
                await sock.groupParticipantsUpdate(from, [user], 'remove');
                await sock.sendMessage(from, { text: `✅ @${getNumber(user)} kick`, mentions: [user] });
            }

            else if (command === 'promote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin || (!isBotAdmin && !isOwner)) return;
                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;
                await sock.groupParticipantsUpdate(from, [user], 'promote');
                await sock.sendMessage(from, { text: `✅ @${getNumber(user)} admin`, mentions: [user] });
            }

            else if (command === 'demote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin || (!isBotAdmin && !isOwner)) return;
                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;
                await sock.groupParticipantsUpdate(from, [user], 'demote');
                await sock.sendMessage(from, { text: `✅ @${getNumber(user)} demote`, mentions: [user] });
            }

            else if (command === 'vv') {
                const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!quoted) {
                    return sock.sendMessage(from, { text: '❌ Réponds à un view-once avec .vv' });
                }
                try {
                    let mediaType = Object.keys(quoted)[0];
                    let media = quoted[mediaType];

                    if (['viewOnceMessageV2', 'viewOnceMessage', 'viewOnceMessageV2Extension'].includes(mediaType)) {
                        const inner = media.message || media;
                        mediaType = Object.keys(inner)[0];
                        media = inner[mediaType];
                    }

                    const buffer = await downloadMediaMessage(
                        { message: { [mediaType]: media }, key: msg.key },
                        'buffer',
                        {},
                        { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
                    );

                    if (mediaType.includes('image')) {
                        await sock.sendMessage(from, { image: buffer, caption: media.caption || '✅ VV' });
                    } else if (mediaType.includes('video')) {
                        await sock.sendMessage(from, { video: buffer, caption: media.caption || '✅ VV' });
                    } else if (mediaType.includes('audio')) {
                        await sock.sendMessage(from, {
                            audio: buffer,
                            mimetype: media.mimetype || 'audio/ogg; codecs=opus',
                            ptt: true
                        });
                    } else {
                        await sock.sendMessage(from, { text: '❌ Type non supporté' });
                    }
                } catch (e) {
                    console.error('vv:', e.message);
                    await sock.sendMessage(from, { text: '❌ Impossible de récupérer le view-once' });
                }
            }

        } catch (e) {
            console.error('messages.upsert:', e);
        }
    });

    return sock;
}

// Reload sessions (Render restart)
if (fs.existsSync(SESSIONS_DIR)) {
    for (const n of fs.readdirSync(SESSIONS_DIR)) {
        try {
            if (fs.statSync(path.join(SESSIONS_DIR, n)).isDirectory()) {
                console.log(`🔄 Reload: ${n}`);
                startSession(n);
            }
        } catch {}
    }
}

// API PAIR
app.post('/api/pair', async (req, res) => {
    let { number } = req.body;
    if (!number) return res.status(400).json({ error: 'Numéro requis' });
    number = number.replace(/\D/g, '');
    if (number.length < 10 || number.length > 15) {
        return res.status(400).json({ error: 'Numéro invalide' });
    }

    const sessionPath = path.join(SESSIONS_DIR, number);
    try {
        if (fs.existsSync(sessionPath)) {
            try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch {}
            if (sessions[number]) {
                try { sessions[number].sock?.end?.(true); } catch {}
                delete sessions[number];
            }
            await new Promise(r => setTimeout(r, 1500));
        }

        const sock = await startSession(number);
        await new Promise(r => setTimeout(r, 3500));

        if (sock.authState?.creds?.registered) {
            return res.json({ message: 'Déjà connecté', registered: true });
        }

        const code = await sock.requestPairingCode(number);
        const formattedCode = code?.match(/.{1,4}/g)?.join('-') || code;
        console.log(`✅ CODE ${number}: ${formattedCode}`);
        res.json({ code: formattedCode, number });
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: e.message || 'Erreur pairing' });
    }
});

app.get('/api/status', (req, res) => {
    const bots = Object.keys(sessions);
    if (req.query.admin !== ADMIN_KEY) {
        return res.json({
            total: bots.length,
            bots: bots.map(n => `\( {n.slice(0, 4)}**** \){n.slice(-4)}`)
        });
    }
    res.json({ total: bots.length, bots, uptime: Math.floor(process.uptime()) });
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
    console.log(`🌐 DXS V13 LIVE :${PORT}`);
    console.log(`📁 Sessions: ${SESSIONS_DIR}`);
});
