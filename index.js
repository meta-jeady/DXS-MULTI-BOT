require('dotenv').config();
const { 
    default: makeWASocket, 
    useMultiFileAuthState, 
    DisconnectReason, 
    downloadMediaMessage,
    fetchLatestBaileysVersion 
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

// ===== ADAPTÉ POUR RENDER =====
// Sur Render, mets la variable d'environnement SESSIONS_DIR 
// vers le chemin de ton Persistent Disk (ex: /opt/render/project/src/sessions)
const SESSIONS_DIR = process.env.SESSIONS_DIR || './sessions';

const PREFIX = '.';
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
    
    // Version WhatsApp à jour (important)
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        auth: state,
        // Browser canonique → obligatoire pour que le pairing code fonctionne
        browser: ['Ubuntu', 'Chrome', '22.04.4'],
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
    });

    sessions[number] = { 
        sock, 
        owner: number, 
        antilink: false 
    };

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (u) => {
        if (u.connection === 'open') {
            console.log(`✅ CONNECTÉ: ${number}`);
            sessions[number].botJid = sock.user.id;
        }

        if (u.connection === 'close') {
            const statusCode = u.lastDisconnect?.error?.output?.statusCode;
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

            const isOwner = msg.key.fromMe || senderNum === ownerNum || senderNum === botNum;

            const text = msg.message.conversation 
                || msg.message.extendedTextMessage?.text 
                || msg.message.imageMessage?.caption 
                || msg.message.videoMessage?.caption 
                || '';

            // ===== ANTI-LIEN =====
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
                        text: `⚠️ *AVERTISSEMENT \( {count}/3*\n\n@ \){senderNum} les liens sont interdits!\nReste ${3 - count} avant kick.`,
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
                        await sock.sendMessage(from, { text: '⚠️ Bot doit être admin pour expulser' });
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

            // ===== COMMANDES =====
            if (command === 'ping') {
                const start = Date.now();
                const sent = await sock.sendMessage(from, { text: '🏓 *Calcul de la latence...*' });
                const latency = Date.now() - start;
                await sock.sendMessage(from, {
                    text: `╭───「 *🏓 PING PRO* 」\n│\n│ ⚡ *Latence* : ${latency} ms\n│ 🤖 *Bot* : DXS V11 - ${number}\n│ 📡 *Statut* : Online\n│\n╰───────────────`,
                    edit: sent.key
                });
            }

            else if (command === 'menu') {
                const menu = `╭───「 *🤖 DXS BOT V11* 」\n│\n│ 👑 *Owner* : ${ownerNum}\n│ 📌 *Prefix* : ${PREFIX}\n│ 📅 *Version* : 11.0 MULTI\n│\n├───「 *GENERAL* 」\n│.ping\n│.menu\n│.info\n│.owner\n│.jid\n│.restart\n│.logo\n│\n├───「 *GROUPE* 」\n│.tagall\n│.hidetag\n│.open\n│.close\n│.kick @user\n│.promote @user\n│.demote @user\n│\n├───「 *OUTILS* 」\n│.vv\n│.antilink on/off\n│\n╰───「 *DXS MULTI* 」\n\n> BY kčø4p tech 🫡`;
                await sock.sendMessage(from, { text: menu });
            }

            else if (command === 'info') {
                await sock.sendMessage(from, {
                    text: `╭───「 *INFO BOT* 」\n│\n│ 🤖 *Nom* : DXS V11 MULTI\n│ 👑 *Owner* : ${ownerNum}\n│ 📌 *Prefix* : ${PREFIX}\n│ 🌐 *Total Bots* : ${Object.keys(sessions).length}\n│\n╰───────────────`
                });
            }

            else if (command === 'owner') {
                await sock.sendMessage(from, { text: `👑 *Owner* : wa.me/${ownerNum}` });
            }

            else if (command === 'jid') {
                await sock.sendMessage(from, { text: `*ID du chat :*\n${from}` });
            }

            else if (command === 'restart' && isOwner) {
                await sock.sendMessage(from, { text: '🔄 Redémarrage...' });
                delete sessions[number];
                process.exit(1);
            }

            else if ((command === 'logo' || command === 'setpp') && isOwner) {
                const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
                if (!quoted || !quoted.imageMessage) {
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
                    await sock.sendMessage(from, { text: '✅ Logo mis à jour!' });
                } catch {
                    await sock.sendMessage(from, { text: '❌ Impossible de changer le logo.' });
                }
            }

            else if ((command === 'antilink' || command === 'antilnk') && isOwner) {
                if (!args[0] || !['on', 'off'].includes(args[0].toLowerCase())) {
                    return sock.sendMessage(from, { text: '❌ Usage : .antilink on / off' });
                }
                sessions[number].antilink = args[0].toLowerCase() === 'on';
                await sock.sendMessage(from, {
                    text: `Anti-lien : ${sessions[number].antilink ? '✅ ACTIVÉ' : '❌ DÉSACTIVÉ'}`
                });
            }

            else if (command === 'tagall' && isGroup) {
                const { isAdmin, isBotAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins seulement' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot doit être admin' });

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
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins seulement' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot doit être admin' });

                await sock.sendMessage(from, {
                    text: args.join(' ') || '📢',
                    mentions: metadata.participants.map(p => p.id)
                });
            }

            else if (command === 'open' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins seulement' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot doit être admin' });

                await sock.groupSettingUpdate(from, 'not_announcement');
                await sock.sendMessage(from, { text: '🔓 Groupe OUVERT' });
            }

            else if (command === 'close' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins seulement' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot doit être admin' });

                await sock.groupSettingUpdate(from, 'announcement');
                await sock.sendMessage(from, { text: '🔒 Groupe FERMÉ' });
            }

            else if (command === 'kick' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from, { text: '❌ Admins seulement' });
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot doit être admin' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return sock.sendMessage(from, { text: '❌ Mentionne quelqu\'un' });

                await sock.groupParticipantsUpdate(from, [user], 'remove');
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} expulsé`,
                    mentions: [user]
                });
            }

            else if (command === 'promote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return;
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot doit être admin' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;

                await sock.groupParticipantsUpdate(from, [user], 'promote');
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} promu admin`,
                    mentions: [user]
                });
            }

            else if (command === 'demote' && isGroup) {
                const { isAdmin, isBotAdmin } = await getGroupAdmins();
                if (!isAdmin) return;
                if (!isBotAdmin && !isOwner) return sock.sendMessage(from, { text: '❌ Bot doit être admin' });

                const user = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!user) return;

                await sock.groupParticipantsUpdate(from, [user], 'demote');
                await sock.sendMessage(from, {
                    text: `✅ @${getNumber(user)} rétrogradé`,
                    mentions: [user]
                });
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
                    await sock.sendMessage(from, { text: '❌ Impossible de récupérer' });
                }
            }

        } catch (e) {
            console.error(e);
        }
    });

    return sock;
}

// Recharge les sessions existantes au démarrage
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

// ===== API PAIRING (corrigée) =====
app.post('/api/pair', async (req, res) => {
    let { number } = req.body;
    if (!number) return res.status(400).json({ error: 'Numéro requis' });

    number = number.replace(/\D/g, '');

    if (number.length < 10 || number.length > 15) {
        return res.status(400).json({ error: 'Numéro invalide (ajoute l\'indicatif pays)' });
    }

    const sessionPath = path.join(SESSIONS_DIR, number);

    try {
        // Nettoyage de l'ancienne session
        if (fs.existsSync(sessionPath)) {
            try {
                fs.rmSync(sessionPath, { recursive: true, force: true });
            } catch {}
            if (sessions[number]) {
                try {
                    sessions[number].sock?.end?.(true);
                } catch {}
                delete sessions[number];
            }
            await new Promise(r => setTimeout(r, 2000));
        }

        console.log(`🔄 Démarrage session pour ${number}...`);
        const sock = await startSession(number);

        // Attend que le socket soit prêt
        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('Timeout : le socket n\'est pas prêt'));
            }, 20000);

            const checkReady = () => {
                if (sock.authState?.creds && !sock.authState.creds.registered) {
                    clearTimeout(timeout);
                    resolve();
                }
            };

            sock.ev.on('connection.update', (u) => {
                if (u.qr || u.connection === 'connecting') {
                    checkReady();
                }
            });

            // Fallback
            setTimeout(checkReady, 4000);
        });

        if (sock.authState.creds.registered) {
            return res.json({ 
                message: 'Déjà connecté', 
                registered: true 
            });
        }

        console.log(`📲 Demande du pairing code pour ${number}...`);
        const code = await sock.requestPairingCode(number);

        console.log(`✅ Code généré pour ${number}: ${code}`);

        res.json({ 
            code,
            number,
            message: 'Entre ce code dans WhatsApp → Appareils liés → Lier avec un numéro de téléphone'
        });

    } catch (e) {
        console.error('Erreur pairing:', e);
        res.status(500).json({ 
            error: e.message || 'Erreur lors de la génération du code' 
        });
    }
});

app.get('/api/status', (req, res) => {
    res.json({
        totalBots: Object.keys(sessions).length,
        bots: Object.keys(sessions),
        uptime: process.uptime()
    });
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
    console.log(`🌐 DXS V11 MULTI LIVE sur le port ${PORT}`);
    console.log(`📁 Sessions stockées dans: ${SESSIONS_DIR}`);
});
