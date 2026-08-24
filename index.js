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
    return String(jid).split(':')[0].split('@')[0].replace(/\D/g, '');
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
        emitOwnEvents: true,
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
            console.log(`❌ Déconnecté ${number} | ${statusCode}`);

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

    // Welcome
    sock.ev.on('group-participants.update', async (update) => {
        try {
            const { id, participants, action } = update;
            if (action !== 'add' || !sessions[number]?.welcome) return;

            const metadata = await sock.groupMetadata(id);
            for (const participant of participants) {
                const userNum = getNumber(participant);
                if (userNum === getNumber(sock.user?.id)) continue;

                await sock.sendMessage(id, {
                    text: `╭───「 *👋 BIENVENUE* 」
│
│ Salut @${userNum} !
│ Groupe : *${metadata.subject}*
│
│ 📢 Channel :
│ ${CHANNEL_URL}
│
╰───────────────
> DXS BOT`,
                    mentions: [participant]
                });
            }
        } catch (e) {
            console.error('welcome:', e.message);
        }
    });

    // Messages (groupe + privé + TES chats)
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        try {
            if (type !== 'notify' && type !== 'append') return;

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
                '';

            // Anti-lien
            if (sessions[number]?.antilink && isGroup && text && /https?:\/\/|www\./i.test(text)) {
                try {
                    const metadata = await sock.groupMetadata(from);
                    const p = metadata.participants.find(x => getNumber(x.id) === senderNum);
                    const isAdmin = p?.admin === 'admin' || p?.admin === 'superadmin';
                    if (isOwner || isAdmin) return;

                    const warnKey = `\( {from}_ \){senderNum}`;
                    warnings[warnKey] = (warnings[warnKey] || 0) + 1;
                    const count = warnings[warnKey];

                    try { await sock.sendMessage(from, { delete: msg.key }); } catch {}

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
                    const adm = p.admin === 'admin' || p.admin === 'superadmin';
                    if (pNum === senderNum && adm) isAdmin = true;
                    if (pNum === botNum && adm) isBotAdmin = true;
                }
                if (isOwner) isAdmin = true;
                return { isAdmin, isBotAdmin, metadata };
            };

            // ========== .menu (PRO) ==========
            if (command === 'menu') {
                const menuText = `
╭━━━〔 *🤖 D×S BØT V13 PRO* 〕━━━╮
┃
┃ 👑 *OWNER* : ${OWNER_NUMBER}
┃ ⚙️ *PREFIX* : [ ${PREFIX} ]
┃ 🚀 *VERSION* : 13.0 PRO MAX
┃ 📡 *BOTS ACTIFS* : ${Object.keys(sessions).length}
┃ 💾 *MODE* : Normal + Business
┃
┣━━━〔 *⚡ COMMANDES GENERAL* 〕━━━
┃ ➤ *${PREFIX}ping* - Vitesse du bot
┃ ➤ *${PREFIX}menu* - Ce menu pro
┃ ➤ *${PREFIX}info* - Infos du bot
┃ ➤ *${PREFIX}owner* - Contact owner
┃ ➤ *${PREFIX}jid* - ID du chat
┃ ➤ *${PREFIX}restart* - Redémarre (owner)
┃ ➤ *${PREFIX}logo* - Change PP bot
┃
┣━━━〔 *👥 GESTION GROUPE* 〕━━━
┃ ➤ *${PREFIX}tagall* - Tag tous
┃ ➤ *${PREFIX}hidetag* - Tag caché
┃ ➤ *${PREFIX}open* - Ouvre le groupe
┃ ➤ *${PREFIX}close* - Ferme le groupe
┃ ➤ *${PREFIX}kick* - Expulse @user
┃ ➤ *${PREFIX}promote* - Passe admin
┃ ➤ *${PREFIX}demote* - Retire admin
┃ ➤ *${PREFIX}welcome on/off* - Bienvenue
┃
┣━━━〔 *🛡️ SECURITE & OUTILS* 〕━━━
┃ ➤ *${PREFIX}antilink on/off* - Anti-lien
┃ ➤ *${PREFIX}vv* - Débloque vue unique
┃
╰━━━━━━━━━━━━━━━━━━━━━━━╯

*📢 CHAINE OFFICIELLE D×S :*
${CHANNEL_URL}

*🌐 PANEL WEB :*
${PANEL_URL}

> *© PØWÈRED BY kčø4p tech 🫡 | D×S TEAM*`;

                if (fs.existsSync(LOGO_PATH)) {
                    await sock.sendMessage(from, {
                        image: fs.readFileSync(LOGO_PATH),
                        caption: menuText
                    });
                } else {
                    await sock.sendMessage(from, { text: menuText });
                }
            }

            // ========== .ping ==========
            else if (command === 'ping') {
                const t0 = Date.now();
                const sent = await sock.sendMessage(from, { text: '🏓 *Calcul...*' });
                const ms = Date.now() - t0;
                await sock.sendMessage(from, {
                    text: `╭───「 *🏓 PING PRO* 」
│
│ ⚡ *Latence* : *${ms} ms*
│ 🤖 *Bot* : DXS V13 PRO
│ 📡 *Statut* : Online
│
╰───────────────`,
                    edit: sent.key
                });
            }

            // ========== .vv ==========
            else if (command === 'vv') {
                const ctx = msg.message?.extendedTextMessage?.contextInfo;
                const quoted = ctx?.quotedMessage;
                if (!quoted) {
                    return sock.sendMessage(from, {
                        text: '❌ *Réponds à une vue unique* avec `.vv`'
                    });
                }

                try {
                    let mediaType = Object.keys(quoted)[0];
                    let media = quoted[mediaType];

                    if (['viewOnceMessageV2', 'viewOnceMessage', 'viewOnceMessageV2Extension'].includes(mediaType)) {
                        const inner = media.message || media;
                        mediaType = Object.keys(inner)[0];
                        media = inner[mediaType];
                    }

                    // reconstruit un message téléchargeable
                    const downloadMsg = {
                        key: {
                            remoteJid: from,
                            id: ctx.stanzaId || msg.key.id,
                            fromMe: false,
                            participant: ctx.participant || sender
                        },
                        message: { [mediaType]: media }
                    };

                    const buffer = await downloadMediaMessage(
                        downloadMsg,
                        'buffer',
                        {},
                        {
                            logger: pino({ level: 'silent' }),
                            reuploadRequest: sock.updateMediaMessage
                        }
                    );

                    if (mediaType.includes('image')) {
                        await sock.sendMessage(from, {
                            image: buffer,
                            caption: media.caption || '✅ *Vue unique débloquée*'
                        });
                    } else if (mediaType.includes('video')) {
                        await sock.sendMessage(from, {
                            video: buffer,
                            caption: media.caption || '✅ *Vue unique débloquée*'
                        });
                    } else if (mediaType.includes('audio')) {
                        await sock.sendMessage(from, {
                            audio: buffer,
                            mimetype: media.mimetype || 'audio/ogg; codecs=opus',
                            ptt: true
                        });
                    } else {
                        await sock.sendMessage(from, { text: '❌ Type de média non supporté' });
                    }
                } catch (e) {
                    console.error('vv error:', e.message);
                    await sock.sendMessage(from, {
                        text: '❌ Impossible de récupérer la vue unique.\nRéessaie en répondant bien au message.'
                    });
                }
            }

            else if (command === 'info') {
                await sock.sendMessage(from, {
                    text: `╭───「 *INFO BOT* 」
│ 🤖 *DXS V13 PRO MAX*
│ 👑 *Owner* : ${OWNER_NUMBER}
│ 📌 *Prefix* : ${PREFIX}
│ 🌐 *Bots* : ${Object.keys(sessions).length}
│ 💼 Normal + Business
│ 📢 ${CHANNEL_URL}
╰───────────────`
                });
            }

            else if (command === 'owner') {
                await sock.sendMessage(from, {
                    text: `👑 *Owner D×S*
https://wa.me/${OWNER_NUMBER}

📢 *Chaîne*
${CHANNEL_URL}`
                });
            }

            else if (command === 'jid') {
                await sock.sendMessage(from, { text: `*ID:*\n\`${from}\`` });
            }

            else if (command === 'restart' && isOwner) {
                await sock.sendMessage(from, { text: '🔄 Redémarrage...' });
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
                    await sock.sendMessage(from, { text: '✅ Logo mis à jour' });
                } catch {
                    await sock.sendMessage(from, { text: '❌ Erreur logo' });
                }
            }

            else if ((command === 'antilink' || command === 'antilnk') && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: 'Usage : .antilink on/off' });
                }
                sessions[number].antilink = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: sessions[number].antilink ? '✅ Anti-lien ON' : '❌ Anti-lien OFF'
                });
            }

            else if (command === 'welcome' && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: 'Usage : .welcome on/off' });
                }
                sessions[number].welcome = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: sessions[number].welcome ? '✅ Welcome ON' : '❌ Welcome OFF'
                });
            }

            else if (command === 'tagall' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins seulement' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot admin requis' });

                let txt = `*📢 TAG ALL*\n*${metadata.subject}*\n\n`;
                const mentions = metadata.participants.map(p => {
                    txt += `@${getNumber(p.id)}\n`;
                    return p.id;
                });
                await sock.sendMessage(from, { text: txt, mentions });
            }

            else if (command === 'hidetag' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins seulement' });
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
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} expulsé`,
                    mentions: [user]
                });
            }

            else if (command === 'promote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin || (!isBotAdmin && !isOwner)) return;
                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;
                await sock.groupParticipantsUpdate(from, [user], 'promote');
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} admin`,
                    mentions: [user]
                });
            }

            else if (command === 'demote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin || (!isBotAdmin && !isOwner)) return;
                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;
                await sock.groupParticipantsUpdate(from, [user], 'demote');
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} plus admin`,
                    mentions: [user]
                });
            }

        } catch (e) {
            console.error('upsert:', e);
        }
    });

    return sock;
}

// Reload sessions
if (fs.existsSync(SESSIONS_DIR)) {number = number.replace(/\D/g, '');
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
        console.error('pairing:', e);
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
    console.log(`🌐 DXS V13 PRO LIVE :${PORT}`);
    console.log(`📁 Sessions: ${SESSIONS_DIR}`);
    console.log(`🖼️ Logo: ${fs.existsSync(LOGO_PATH) ? 'OK' : 'NON'}`);
});
    for (const n of fs.readdirSync(SESSIONS_DIR)) {
        try {
            if (fs.statSync(path.join(SESSIONS_DIR, n)).isDirectory()) {
                console.log(`🔄 Reload: ${n}`);
                startSession(n);
            }
        } catch {}
    }
}

// Pairing API
app.post('/api/pair', async (req, res) => {
    let { number } = req.body;
    if (!number) return res.status(400).json({ error: 'Numéro requis' });
    
