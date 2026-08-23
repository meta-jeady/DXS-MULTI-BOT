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

// ===== RENDER : dossier persistant =====
// Sur Render → Environment :
// SESSIONS_DIR=/opt/render/project/src/sessions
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

const getNumber = (jid) => jid ? jid.split(':')[0].split('@')[0].replace(/\D/g, '') : '';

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
        markOnlineOnConnect: false,
        syncFullHistory: false,
        emitOwnEvents: true, // important pour les messages privés / tests
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 30000,
        generateHighQualityLinkPreview: true,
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
                console.log(`🔄 Reconnexion ${number} dans 3s...`);
                setTimeout(() => startSession(number), 3000);
            } else {
                delete sessions[number];
                try {
                    fs.rmSync(sessionPath, { recursive: true, force: true });
                } catch {}
            }
        }
    });

    // ===== WELCOME =====
    sock.ev.on('group-participants.update', async (update) => {
        try {
            const { id, participants, action } = update;
            if (action !== 'add') return;
            if (!sessions[number]?.welcome) return;

            const metadata = await sock.groupMetadata(id);
            const groupName = metadata.subject;

            for (const participant of participants) {
                const userNum = getNumber(participant);
                if (userNum === getNumber(sock.user?.id)) continue;

                const welcomeText = `╭───「 *👋 BIENVENUE* 」
│
│ Salut @${userNum} !
│
│ Tu viens de rejoindre :
│ *${groupName}*
│
│ Respecte les règles
│ et amuse-toi bien 🎉
│
│ *Vieuw channel 👇👇*
│ ${CHANNEL_URL}
│
╰───────────────
> DXS BOT V13 PRO`;

                await sock.sendMessage(id, {
                    text: welcomeText,
                    mentions: [participant]
                });
            }
        } catch (e) {
            console.error('Erreur welcome:', e);
        }
    });

    // ===== MESSAGES =====
    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            const msg = messages[0];
            if (!msg.message) return;

            const from = msg.key.remoteJid;
            if (!from || from === 'status@broadcast') return;

            const isGroup = from.endsWith('@g.us');
            const sender = msg.key.participant || msg.key.remoteJid;
            const senderNum = getNumber(sender);
            const botNum = getNumber(sock.user?.id || number);
            const ownerNum = number;

            const isOwner =
                msg.key.fromMe ||
                senderNum === ownerNum ||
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
                        text: `╭───「 *⚠️ ANTI-LIEN* 」
│
│ @${senderNum}
│
│ Les liens sont *interdits*.
│
│ Avertissement : *${count}/3*
│
╰───────────────`,
                        mentions: [sender]
                    });
                } else {
                    await sock.sendMessage(from, {
                        text: `╭───「 *❌ EXPULSION* 」
│
│ @${senderNum} expulsé.
│ Raison : 3 liens
╰───────────────`,
                        mentions: [sender]
                    });
                    try {
                        await sock.groupParticipantsUpdate(from, [sender], 'remove');
                    } catch {
                        await sock.sendMessage(from, { text: '⚠️ Bot doit être *admin*.' });
                    }
                    delete warnings[warnKey];
                }
                return;
            }

            if (!text || !text.startsWith(PREFIX)) return;

            const args = text.slice(PREFIX.length).trim().split(/ +/);
            const command = args.shift().toLowerCase();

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

            // ===== COMMANDES =====
            if (command === 'menu') {
                const menuText = `
╭━━━〔 *🤖 D×S BØT V13 PRO* 〕━━━╮
┃
┃ 👑 *OWNER* : ${OWNER_NUMBER}
┃ ⚙️ *PREFIX* : [ ${PREFIX} ]
┃ 🚀 *VERSION* : 13.0 PRO MAX
┃ 📡 *BOTS ACTIFS* : ${Object.keys(sessions).length}
┃
┣━━━〔 *⚡ GENERAL* 〕━━━
┃ ➤ *${PREFIX}ping*
┃ ➤ *${PREFIX}menu*
┃ ➤ *${PREFIX}info*
┃ ➤ *${PREFIX}owner*
┃ ➤ *${PREFIX}jid*
┃ ➤ *${PREFIX}restart*
┃ ➤ *${PREFIX}logo*
┃
┣━━━〔 *👥 GROUPE* 〕━━━
┃ ➤ *${PREFIX}tagall*
┃ ➤ *${PREFIX}hidetag*
┃ ➤ *${PREFIX}open*
┃ ➤ *${PREFIX}close*
┃ ➤ *${PREFIX}kick @user*
┃ ➤ *${PREFIX}promote @user*
┃ ➤ *${PREFIX}demote @user*
┃ ➤ *${PREFIX}welcome on/off*
┃
┣━━━〔 *🛡️ OUTILS* 〕━━━
┃ ➤ *${PREFIX}antilink on/off*
┃ ➤ *${PREFIX}vv*
┃
╰━━━━━━━━━━━━━━━━━━━━━━━╯

*📢 CHAINE :*
${CHANNEL_URL}

*🌐 PANEL :*
${PANEL_URL}

> *© PØWÈRED BY kčø4p tech 🫡*`;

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
                const start = Date.now();
                const sent = await sock.sendMessage(from, { text: '🏓 *Calcul en cours...*' });
                const latency = Date.now() - start;
                await sock.sendMessage(from, {
                    text: `╭───「 *🏓 PING* 」
│ ⚡ *Latence* : *${latency} ms*
│ 🤖 *Bot* : *DXS V13 PRO*
╰───────────────`,
                    edit: sent.key
                });
            }

            else if (command === 'info') {
                await sock.sendMessage(from, {
                    text: `╭───「 *INFO BOT* 」
│ 🤖 *DXS V13 PRO MAX*
│ 👑 *Owner:* ${OWNER_NUMBER}
│ 📌 *Prefix:* *${PREFIX}*
│ 🌐 *Total Bots:* *${Object.keys(sessions).length}*
│ 📢 *Chaîne:* ${CHANNEL_URL}
╰───────────────`
                });
            }

            else if (command === 'owner') {
                await sock.sendMessage(from, {
                    text: `👑 *Owner D×S* : wa.me/${OWNER_NUMBER}

📢 *Chaîne* : ${CHANNEL_URL}

https://wa.me/${OWNER_NUMBER}`
                });
            }

            else if (command === 'jid') {
                await sock.sendMessage(from, { text: `*ID:* \`${from}\`` });
            }

            else if (command === 'restart' && isOwner) {
                await sock.sendMessage(from, { text: '*🔄 Redémarrage...*' });
                delete sessions[number];
                process.exit(1);
            }

            else if ((command === 'logo' || command === 'setpp') && isOwner) {
                const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!quoted || !quoted.imageMessage) {
                    return sock.sendMessage(from, { text: '❌ *Réponds à une image avec .logo*' });
                }
                try {
                    const buffer = await downloadMediaMessage(
                        { message: quoted },
                        'buffer',
                        {},
                        { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
                    );
                    await sock.updateProfilePicture(sock.user.id, buffer);
                    await sock.sendMessage(from, { text: '✅ *Logo mis à jour!*' });
                } catch {
                    await sock.sendMessage(from, { text: '❌ *Erreur logo.*' });
                }
            }

            else if ((command === 'antilink' || command === 'antilnk') && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: '*Usage:* *.antilink on/off*' });
                }
                sessions[number].antilink = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: sessions[number].antilink ? '✅ *Anti-lien ACTIVÉ*' : '❌ *Anti-lien DÉSACTIVÉ*'
                });
            }

            else if (command === 'welcome' && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: '*Usage:* *.welcome on/off*' });
                }
                sessions[number].welcome = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: sessions[number].welcome ? '✅ *Welcome ON*' : '❌ *Welcome OFF*'
                });
            }

            else if (command === 'tagall' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ *Bot doit être admin*' });

                let txt = `*📢 TAG ALL - ${metadata.subject}*\n\n`;
                let mentions = [];
                for (let mem of metadata.participants) {
                    txt += `➤ @${getNumber(mem.id)}\n`;
                    mentions.push(mem.id);
                }
                txt += `\n*📢 Chaîne:* ${CHANNEL_URL}`;
                await sock.sendMessage(from, { text: txt, mentions });
            }

            else if (command === 'hidetag' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ *Bot doit être admin*' });

                await sock.sendMessage(from, {
                    text: args.join(' ') || '📢',
                    mentions: metadata.participants.map(p => p.id)
                });
            }

            else if (command === 'open' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ *Bot doit être admin*' });

                await sock.groupSettingUpdate(from, 'not_announcement');
                await sock.sendMessage(from, { text: '*🔓 Groupe OUVERT*' });
            }

            else if (command === 'close' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ *Bot doit être admin*' });

                await sock.groupSettingUpdate(from, 'announcement');
                await sock.sendMessage(from, { text: '*🔒 Groupe FERMÉ*' });
            }

            else if (command === 'kick' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ *Bot doit être admin*' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return sock.sendMessage(from, { text: '❌ *.kick @user*' });

                await sock.groupParticipantsUpdate(from, [user], 'remove');
                await sock.sendMessage(from, {
                    text: `✅ *@${getNumber(user)} expulsé*`,
                    mentions: [user]
                });
            }

            else if (command === 'promote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return;
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ *Bot doit être admin*' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;

                await sock.groupParticipantsUpdate(from, [user], 'promote');
                await sock.sendMessage(from, {
                    text: `✅ *@${getNumber(user)} admin*`,
                    mentions: [user]
                });
            }

            else if (command === 'demote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return;
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ *Bot doit être admin*' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;

                await sock.groupParticipantsUpdate(from, [user], 'demote');
                await sock.sendMessage(from, {
                    text: `✅ *@${getNumber(user)} plus admin*`,
                    mentions: [user]
                });
            }

            else if (command === 'vv') {
                const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!quoted) {
                    return sock.sendMessage(from, { text: '❌ *Réponds à un view-once avec .vv*' });
                }

                try {
                    let mediaType = Object.keys(quoted)[0];
                    let media = quoted[mediaType];

                    if (['viewOnceMessageV2', 'viewOnceMessage', 'viewOnceMessageV2Extension'].includes(mediaType)) {
                        mediaType = Object.keys(media.message)[0];
                        media = media.message[mediaType];
                    }

                    const buffer = await downloadMediaMessage(
                        { message: { [mediaType]: media } },
                        'buffer',
                        {},
                        { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
                    );

                    if (mediaType === 'imageMessage') {
                        await sock.sendMessage(from, { image: buffer, caption: media.caption || '' });
                    } else if (mediaType === 'videoMessage') {
                        await sock.sendMessage(from, { video: buffer, caption: media.caption || '' });
                    } else if (mediaType === 'audioMessage') {
                        await sock.sendMessage(from, {
                            audio: buffer,
                            mimetype: media.mimetype || 'audio/ogg; codecs=opus',
                            ptt: media.ptt || false
                        });
                    }

                    await sock.sendMessage(from, {
                        text: `✅ *VUE UNIQUE DÉBLOQUÉE!*\n\n📢 *Chaîne :*\n${CHANNEL_URL}`
                    });
                } catch {
                    await sock.sendMessage(from, { text: '❌ *Impossible de récupérer.*' });
                }
            }

        } catch (e) {
            console.error(e);
        }
    });

    return sock;
}

// ===== RECHARGE SESSIONS AU DÉMARRAGE (Render restart) =====
if (fs.existsSync(SESSIONS_DIR)) {
    const folders = fs.readdirSync(SESSIONS_DIR);
    console.log(`📂 Sessions trouvées: ${folders.length}`);
    folders.forEach(n => {
        try {
            if (fs.statSync(path.join(SESSIONS_DIR, n)).isDirectory()) {
                console.log(`🔄 Rechargement session: ${n}`);
                startSession(n);
            }
        } catch (e) {
            console.error(`Erreur reload ${n}:`, e.message);
        }
    });
}

// ===== API PAIRING =====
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

        console.log(`🔄 Création session ${number}...`);
        const sock = await startSession(number);

        await new Promise((resolve) => {
            const t = setTimeout(resolve, 4000);
            const check = () => {
                if (sock.authState?.creds) {
                    clearTimeout(t);
                    resolve();
                }
            };
            sock.ev.on('connection.update', check);
            setTimeout(check, 2000);
        });

        await new Promise(r => setTimeout(r, 1500));

        if (sock.authState.creds.registered) {
            return res.json({ message: 'Déjà connecté', registered: true });
        }

        console.log(`📲 Génération code ${number}...`);
        const code = await sock.requestPairingCode(number);
        const formattedCode = code?.match(/.{1,4}/g)?.join('-') || code;

        console.log(`✅ CODE: ${formattedCode} pour ${number}`);
        res.json({
            code: formattedCode,
            number,
            message: 'Entre ce code dans WhatsApp'
        });
    } catch (e) {
        console.error('Erreur pairing:', e);
        res.status(500).json({ error: e.message || 'Erreur code - Réessaie' });
    }
});

app.get('/api/status', (req, res) => {
    const isAdmin = req.query.admin === ADMIN_KEY;
    const allBots = Object.keys(sessions);

    if (!isAdmin) {
        const blurred = allBots.map(n => `\( {n.slice(0, 4)}**** \){n.slice(-4)}`);
        return res.json({ total: allBots.length, bots: blurred, protected: true });
    }

    res.json({
        total: allBots.length,
        bots: allBots,
        totalBots: allBots.length,
        uptime: Math.floor(process.uptime())
    });
});

app.post('/api/delete', (req, res) => {
    const { number, admin } = req.body;
    if (admin !== ADMIN_KEY) return res.status(403).json({ error: 'Non autorisé' });

    const clean = String(number || '').replace(/\D/g, '');
    if (sessions[clean]) {
        try { sessions[clean].sock?.end?.(); } catch {}
        delete sessions[clean];
    }

    const dir = path.join(SESSIONS_DIR, clean);
    if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    console.log(`🗑️ Supprimé ${clean}`);
    res.json({ success: true, bots: Object.keys(sessions) });
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
    console.log(`🌐 DXS V13 PRO LIVE port ${PORT}`);
    console.log(`📁 Sessions: ${SESSIONS_DIR}`);
    console.log(`🖼️ Logo: ${fs.existsSync(LOGO_PATH) ? 'OK' : 'Manquant'}`);
    console.log(`🤖 Bots en mémoire: ${Object.keys(sessions).length}`);
});
