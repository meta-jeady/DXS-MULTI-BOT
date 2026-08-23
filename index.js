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
const SESSIONS_DIR = process.env.SESSIONS_DIR || './sessions';
const PREFIX = '.';
const OWNER_NUMBER = '237687960259'; // Ton numéro
const PANEL_URL = 'https://mon-bot-13-2.onrender.com/';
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
            console.log(`✅ CONNECTÉ AVEC SUCCÈS: ${number}`);
            sessions[number].botJid = sock.user.id;
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

            console.log(`❌ Déconnecté ${number} | Code: ${statusCode}`);

            if (shouldReconnect) {
                console.log(`🔄 Reconnexion de ${number} dans 3s...`);
                setTimeout(() => startSession(number), 3000);
            } else {
                delete sessions[number];
                try {
                    fs.rmSync(sessionPath, { recursive: true, force: true });
                } catch {}
            }
        }
    });

    // ========== WELCOME AUTOMATIQUE ==========
    sock.ev.on('group-participants.update', async (update) => {
        try {
            const { id, participants, action } = update;
            if (action !== 'add') return;
            if (!sessions[number]?.welcome) return;

            const metadata = await sock.groupMetadata(id);
            const groupName = metadata.subject;

            for (const participant of participants) {
                const userNum = getNumber(participant);
                
                // Ignore si c'est le bot lui-même
                if (userNum === getNumber(sock.user?.id)) continue;

                const welcomeText = `╭───「 *👋 BIENVENUE* 」
│
│ Salut @${userNum} !
│
│ Tu viens de rejoindre :
│ *${groupName}*
│
│ Respecte les règles du groupe
│ et amuse-toi bien 🎉
│
╰───────────────
> DXS BOT V11`;

                await sock.sendMessage(id, {
                    text: welcomeText,
                    mentions: [participant]
                });
            }
        } catch (e) {
            console.error('Erreur welcome:', e);
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            const msg = messages[0];
            if (!msg.message) return;

            const from = msg.key.remoteJid;
            const isGroup = from.endsWith('@g.us');
            const sender = msg.key.participant || msg.key.remoteJid;
            const senderNum = getNumber(sender);
            const botNum = getNumber(sock.user?.id || number);
            const ownerNum = number;

            const isOwner = msg.key.fromMe || senderNum === ownerNum || senderNum === botNum || senderNum === OWNER_NUMBER;

            const text = msg.message.conversation 
                || msg.message.extendedTextMessage?.text 
                || msg.message.imageMessage?.caption 
                || msg.message.videoMessage?.caption 
                || '';

            // ========== ANTI-LIEN PRO ==========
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
│ Les liens sont *interdits* dans ce groupe.
│
│ Avertissement : *${count}/3*
│ Encore *${3 - count}* avant expulsion.
│
╰───────────────`,
                        mentions: [sender]
                    });
                } else {
                    await sock.sendMessage(from, {
                        text: `╭───「 *❌ EXPULSION* 」
│
│ @${senderNum} a été expulsé.
│
│ Raison : 3 liens envoyés
│
╰───────────────`,
                        mentions: [sender]
                    });
                    try {
                        await sock.groupParticipantsUpdate(from, [sender], 'remove');
                    } catch {
                        await sock.sendMessage(from, { 
                            text: '⚠️ Impossible d\'expulser. Le bot doit être *admin*.' 
                        });
                    }
                    delete warnings[warnKey];
                }
                return;
            }

            if (!text.startsWith(PREFIX)) return;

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

            // ========== MENU PRO AVEC LOGO ==========
            if (command === 'menu') {
                const menuText = `╭───「 *🤖 DXS BOT V11 PRO* 」
│
│ 👑 *Owner* : ${OWNER_NUMBER}
│ 📌 *Prefix* : ${PREFIX}
│ 📅 *Version* : 11.0 MULTI
│ 🌐 *Panel* : En ligne
│
├───「 *GENERAL* 」
│ • .ping
│ • .menu
│ • .info
│ • .owner
│ • .jid
│ • .restart
│ • .logo
│
├───「 *GROUPE* 」
│ • .tagall
│ • .hidetag
│ • .open
│ • .close
│ • .kick @user
│ • .promote @user
│ • .demote @user
│ • .welcome on/off
│
├───「 *OUTILS* 」
│ • .vv
│ • .antilink on/off
│
╰───「 *DXS MULTI* 」

🔗 *Panel* : ${PANEL_URL}

> BY kčø4p tech 🫡`;

                // Envoie le logo + menu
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
                const sent = await sock.sendMessage(from, { text: '🏓 *Calcul de la latence...*' });
                const latency = Date.now() - start;
                await sock.sendMessage(from, {
                    text: `╭───「 *🏓 PING PRO* 」
│
│ ⚡ *Latence* : ${latency} ms
│ 🤖 *Bot* : DXS V11
│ 📡 *Statut* : Online
│
╰───────────────`,
                    edit: sent.key
                });
            }

            else if (command === 'info') {
                await sock.sendMessage(from, {
                    text: `╭───「 *INFO BOT* 」
│
│ 🤖 *Nom* : DXS V11 MULTI PRO
│ 👑 *Owner* : ${OWNER_NUMBER}
│ 📌 *Prefix* : ${PREFIX}
│ 🌐 *Total Bots* : ${Object.keys(sessions).length}
│ 🔗 *Panel* : ${PANEL_URL}
│
╰───────────────`
                });
            }

            else if (command === 'owner') {
                await sock.sendMessage(from, {
                    text: `╭───「 *👑 OWNER* 」
│
│ 📱 *Numéro* : wa.me/${OWNER_NUMBER}
│ 👤 *Nom* : KČØ4P
│
│ Clique ici → https://wa.me/${OWNER_NUMBER}
│
╰───────────────`
                });
            }

            else if (command === 'jid') {
                await sock.sendMessage(from, { text: `*ID du chat :*\n\`${from}\`` });
            }

            else if (command === 'restart' && isOwner) {
                await sock.sendMessage(from, { text: '🔄 Redémarrage en cours...' });
                delete sessions[number];
                process.exit(1);
            }

            else if ((command === 'logo' || command === 'setpp') && isOwner) {
                const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!quoted || !quoted.imageMessage) {
                    return sock.sendMessage(from, { text: '❌ Réponds à une *image* avec `.logo`' });
                }
                try {
                    const buffer = await downloadMediaMessage(
                        { message: quoted },
                        'buffer',
                        {},
                        { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
                    );
                    await sock.updateProfilePicture(sock.user.id, buffer);
                    await sock.sendMessage(from, { text: '✅ *Logo du bot mis à jour !*' });
                } catch {
                    await sock.sendMessage(from, { text: '❌ Impossible de changer le logo.' });
                }
            }

            else if ((command === 'antilink' || command === 'antilnk') && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: '❌ Usage : `.antilink on` ou `.antilink off`' });
                }
                sessions[number].antilink = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: sessions[number].antilink 
                        ? '✅ *Anti-lien ACTIVÉ*\nLes liens seront désormais supprimés.' 
                        : '❌ *Anti-lien DÉSACTIVÉ*'
                });
            }

            else if (command === 'welcome' && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: '❌ Usage : `.welcome on` ou `.welcome off`' });
                }
                sessions[number].welcome = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: sessions[number].welcome 
                        ? '✅ *Welcome ACTIVÉ*\nLes nouveaux membres recevront un message.' 
                        : '❌ *Welcome DÉSACTIVÉ*'
                });
            }

            else if (command === 'tagall' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Le bot doit être *admin*' });

                let txt = `*📢 TAG ALL*\n*Groupe :* ${metadata.subject}\n\n`;
                let mentions = [];
                for (let mem of metadata.participants) {
                    txt += `@${getNumber(mem.id)}\n`;
                    mentions.push(mem.id);
                }
                await sock.sendMessage(from, { text: txt, mentions });
            }

            else if (command === 'hidetag' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Le bot doit être *admin*' });

                await sock.sendMessage(from, {
                    text: args.join(' ') || '📢',
                    mentions: metadata.participants.map(p => p.id)
                });
            }

            else if (command === 'open' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Le bot doit être *admin*' });

                await sock.groupSettingUpdate(from, 'not_announcement');
                await sock.sendMessage(from, { text: '🔓 *Groupe OUVERT*\nTout le monde peut écrire.' });
            }

            else if (command === 'close' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Le bot doit être *admin*' });

                await sock.groupSettingUpdate(from, 'announcement');
                await sock.sendMessage(from, { text: '🔒 *Groupe FERMÉ*\nSeuls les admins peuvent écrire.' });
            }

            else if (command === 'kick' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ *Admins seulement*' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Le bot doit être *admin*' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return sock.sendMessage(from, { text: '❌ Mentionne quelqu\'un\nExemple : `.kick @user`' });

                await sock.groupParticipantsUpdate(from, [user], 'remove');
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} a été *expulsé*`,
                    mentions: [user]
                });
            }

            else if (command === 'promote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return;
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Le bot doit être *admin*' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;

                await sock.groupParticipantsUpdate(from, [user], 'promote');
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} est maintenant *admin*`,
                    mentions: [user]
                });
            }

            else if (command === 'demote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return;
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Le bot doit être *admin*' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;

                await sock.groupParticipantsUpdate(from, [user], 'demote');
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} n'est plus *admin*`,
                    mentions: [user]
                });
            }

            else if (command === 'vv') {
                const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!quoted) {
                    return sock.sendMessage(from, { text: '❌ Réponds à un *view-once* avec `.vv`' });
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
                } catch {
                    await sock.sendMessage(from, { text: '❌ Impossible de récupérer le média.' });
                }
            }

        } catch (e) {
            console.error(e);
        }
    });

    return sock;
}

// Recharge les sessions
if (fs.existsSync(SESSIONS_DIR)) {
    fs.readdirSync(SESSIONS_DIR).forEach(n => {
        try {
            if (fs.statSync(path.join(SESSIONS_DIR, n)).isDirectory()) {
                console.log(`🔄 Rechargement session: ${n}`);
                startSession(n);
            }
        } catch {}
    });
}

// ===== API PAIRING =====
app.post('/api/pair', async (req, res) => {
    let { number } = req.body;
    if (!number) return res.status(400).json({ error: 'Numéro requis' });

    number = number.replace(/\D/g, '');

    if (number.length < 10 || number.length > 15) {
        return res.status(400).json({ error: 'Numéro invalide (ex: 2376XXXXXXXX)' });
    }

    const sessionPath = path.join(SESSIONS_DIR, number);

    try {
        if (fs.existsSync(sessionPath)) {
            try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch {}
            if (sessions[number]) {
                try { sessions[number].sock?.end?.(true); } catch {}
                delete sessions[number];
            }
            await new Promise(r => setTimeout(r, 2000));
        }

        console.log(`🔄 Création de la session pour ${number}...`);
        const sock = await startSession(number);

        await new Promise((resolve) => {
            const check = () => {
                if (sock.authState?.creds) resolve();
            };
            sock.ev.on('connection.update', check);
            setTimeout(check, 2500);
        });

        await new Promise(r => setTimeout(r, 1500));

        if (sock.authState.creds.registered) {
            return res.json({ message: 'Déjà connecté', registered: true });
        }

        console.log(`📲 Génération du pairing code pour ${number}...`);
        const code = await sock.requestPairingCode(number);
        const formattedCode = code.match(/.{1,4}/g)?.join('-') || code;

        console.log(`✅ Code généré: ${formattedCode}`);

        res.json({
            code: formattedCode,
            number,
            message: 'Entre ce code rapidement dans WhatsApp → Appareils liés → Lier avec un numéro'
        });

    } catch (e) {
        console.error('Erreur pairing:', e);
        res.status(500).json({ error: e.message || 'Erreur lors de la génération du code' });
    }
});

app.get('/api/status', (req, res) => {
    res.json({
        totalBots: Object.keys(sessions).length,
        bots: Object.keys(sessions),
        uptime: Math.floor(process.uptime())
    });
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
    console.log(`🌐 DXS V11 MULTI PRO LIVE sur le port ${PORT}`);
    console.log(`📁 Sessions: ${SESSIONS_DIR}`);
    console.log(`🖼️ Logo: ${fs.existsSync(LOGO_PATH) ? 'Trouvé ✅' : 'Manquant ❌'}`);
});
