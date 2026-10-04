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
const OWNER_NUMBER = String(process.env.OWNER_NUMBER || '').replace(/\D/g, '');
const CHANNEL_URL = process.env.CHANNEL_URL || 'https://whatsapp.com/channel/0029VbE0WHTKWEKo9iyxl43e';
const PANEL_URL = process.env.PANEL_URL || 'https://mon-bot-13-2.onrender.com/';
const SESSIONS_DIR = process.env.SESSIONS_DIR || './sessions';
const LOGO_PATH = path.join(__dirname, 'logo.jpg');

const sessions = {};
const warnings = {};
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function getNumber(jid) {
    if (!jid) return '';
    return String(jid).split(':')[0].split('@')[0].replace(/\D/g, '');
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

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

function isGroupJid(jid) {
    return String(jid || '').endsWith('@g.us');
}

function createMenu(isGroup) {
    return `╭━━━〔 *🤖 D×S BØT V14* 〕━━━╮
┃ 👑 OWNER: ${OWNER_NUMBER}
┃ ⚙️ PREFIX: [ ${PREFIX} ]
┃ 📡 BOTS: ${Object.keys(sessions).length}
┃ 📱 CHAT: ${isGroup ? 'GROUPE' : 'PRIVÉ'}
┃ 🔒 ANTILINK: AUTO ✅
┃ 👋 WELCOME: AUTO ✅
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
┃ 14 ➤ ${PREFIX}vv (reply vue unique)
┃ 15 ➤ ${PREFIX}antivv on/off
┃ 16 ➤ ${PREFIX}s / sticker
┃ 17 ➤ ${PREFIX}toimg
┃ 18 ➤ ${PREFIX}invite
╰━━━━━━━━━━━━━━━━━━━━━━━╯
📢 ${CHANNEL_URL}
🌐 ${PANEL_URL}
> © D×S BOT V14`;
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
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
        },
        markOnlineOnConnect: false,
        syncFullHistory: false
    });

    sessions[number] = {
        sock,
        owner: number,
        antilink: true,
        welcome: true,
        antivv: true,
        connected: false
    };

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'open') {
            sessions[number].connected = true;
            console.log(`✅ ${number} CONNECTÉ`);
        }

        if (connection === 'close') {
            sessions[number].connected = false;
            const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

            delete sessions[number];

            if (shouldReconnect) {
                setTimeout(() => startSession(number).catch(() => {}), 5000);
            } else {
                try {
                    fs.rmSync(sessionPath, { recursive: true, force: true });
                } catch {}
            }
        }
    });

    // ========== WELCOME / BYE ==========
    sock.ev.on('group-participants.update', async (update) => {
        try {
            const { id, participants, action } = update;
            if (!sessions[number]?.welcome) return;

            const metadata = await sock.groupMetadata(id);
            const logo = fs.existsSync(LOGO_PATH) ? fs.readFileSync(LOGO_PATH) : null;
            const groupName = metadata.subject;
            const totalMembers = metadata.participants.length;
            const date = new Date().toLocaleDateString('fr-FR');

            for (const participant of participants) {
                const pNum = getNumber(participant);
                if (pNum === getNumber(sock.user?.id)) continue;

                if (action === 'add') {
                    const welcomeText = `╭━━━〔 *🎉 WELCOME* 〕━━━╮
┃ 👋 Salut @${pNum}!
┃ Bienvenue dans:
┃ 🏷️ *${groupName}*
┃ 👥 ${totalMembers}ème membre
┃ 📅 ${date}
╰━━━━━━━━━━━━━━━━━━━╯
📢 ${CHANNEL_URL}
> © D×S BOT V14`;

                    if (logo) {
                        await sock.sendMessage(id, {
                            image: logo,
                            caption: welcomeText,
                            mentions: [participant]
                        });
                    } else {
                        await sock.sendMessage(id, {
                            text: welcomeText,
                            mentions: [participant]
                        });
                    }
                }

                if (action === 'remove') {
                    const byeText = `╭━━━〔 *👋 BYE BYE* 〕━━━╮
┃ 😢 @${pNum} a quitté
┃ 📉 *${groupName}*
┃ 👥 Reste: ${totalMembers}
┃ 📅 ${date}
╰━━━━━━━━━━━━━━━━━━━╯
📢 ${CHANNEL_URL}
> © D×S BOT V14`;

                    if (logo) {
                        await sock.sendMessage(id, {
                            image: logo,
                            caption: byeText,
                            mentions: [participant]
                        });
                    } else {
                        await sock.sendMessage(id, {
                            text: byeText,
                            mentions: [participant]
                        });
                    }
                }
            }
        } catch (e) {
            console.log('Welcome Error:', e.message);
        }
    });

    // ========== MESSAGES ==========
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
                const botNum = getNumber(sock.user?.id || number);
                const ownerNum = getNumber(number);
                const globalOwner = getNumber(OWNER_NUMBER);

                const isOwner =
                    msg.key?.fromMe ||
                    senderNum === ownerNum ||
                    senderNum === botNum ||
                    senderNum === globalOwner;

                const text = getMessageText(msg.message).trim();
                const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

                // ========== ANTI-VV AUTOMATIQUE (corrigé) ==========
                const viewOnceRaw =
                    msg.message?.viewOnceMessage ||
                    msg.message?.viewOnceMessageV2 ||
                    msg.message?.viewOnceMessageV2Extension;

                if (viewOnceRaw && sessions[number]?.antivv) {
                    try {
                        const inner = viewOnceRaw.message;
                        if (inner) {
                            const mType = Object.keys(inner)[0];
                            const buffer = await downloadMediaMessage(
                                { message: inner },
                                'buffer',
                                {},
                                {
                                    logger: pino({ level: 'silent' }),
                                    reuploadRequest: sock.updateMediaMessage
                                }
                            );

                            if (buffer) {
                                if (mType.includes('image')) {
                                    await sock.sendMessage(from, {
                                        image: buffer,
                                        caption: `👁️ AntiVV de @${senderNum}`,
                                        mentions: [sender]
                                    });
                                } else if (mType.includes('video')) {
                                    await sock.sendMessage(from, {
                                        video: buffer,
                                        caption: `👁️ AntiVV de @${senderNum}`,
                                        mentions: [sender]
                                    });
                                } else if (mType.includes('audio')) {
                                    await sock.sendMessage(
                                        from,
                                        {
                                            audio: buffer,
                                            mimetype: 'audio/ogg; codecs=opus',
                                            ptt: true
                                        },
                                        { quoted: msg }
                                    );
                                }
                            }
                        }
                    } catch (e) {
                        console.log('AntiVV error:', e.message);
                    }
                }

                // ========== ANTILINK ==========
                if (isGroup && sessions[number]?.antilink) {
                    const linkRegex =
                        /(https?:\/\/|www\.|chat\.whatsapp\.com|wa\.me|t\.me|\.com|\.net|\.org|\.xyz)/i;

                    if (linkRegex.test(text)) {
                        const meta = await sock.groupMetadata(from);
                        const p = meta.participants.find((p) => getNumber(p.id) === senderNum);
                        const isAdmin = p?.admin;

                        if (!isOwner && !isAdmin) {
                            const key = `\( {from}_ \){senderNum}`;
                            warnings[key] = (warnings[key] || 0) + 1;

                            try {
                                await sock.sendMessage(from, { delete: msg.key });
                            } catch {}

                            if (warnings[key] < 3) {
                                await sock.sendMessage(from, {
                                    text: `╭━━━〔 *🚫 ANTILINK* 〕━━━╮
┃ @${senderNum} Lien interdit!
┃ ⚠️ Avertissement ${warnings[key]}/3
╰━━━━━━━━━━━━━━━━━━━╯`,
                                    mentions: [sender]
                                });
                            } else {
                                await sock.sendMessage(from, {
                                    text: `💥 @${senderNum} KICKÉ - 3 liens`,
                                    mentions: [sender]
                                });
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

                // ========== COMMANDES ==========
                if (command === 'menu') {
                    const menu = createMenu(isGroup);
                    if (fs.existsSync(LOGO_PATH)) {
                        await sock.sendMessage(
                            from,
                            { image: fs.readFileSync(LOGO_PATH), caption: menu },
                            { quoted: msg }
                        );
                    } else {
                        await sock.sendMessage(from, { text: menu }, { quoted: msg });
                    }
                }

                if (command === 'ping') {
                    await sock.sendMessage(
                        from,
                        { text: `🏓 Pong *${Date.now() % 1000}ms*` },
                        { quoted: msg }
                    );
                }

                if (command === 'info') {
                    const meta = isGroup ? await sock.groupMetadata(from) : null;
                    let txt = `*🤖 BOT INFO*
👑 Owner: ${OWNER_NUMBER}
📡 Bots: ${Object.keys(sessions).length}
💾 Uptime: ${Math.floor(process.uptime() / 60)}min
${isGroup ? `👥 Groupe: ${meta.subject}\n👤 Membres: ${meta.participants.length}` : '📱 Privé'}`;
                    await sock.sendMessage(from, { text: txt }, { quoted: msg });
                }

                if (command === 'owner') {
                    await sock.sendMessage(
                        from,
                        {
                            contacts: {
                                displayName: 'Owner D×S',
                                contacts: [
                                    {
                                        vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:Owner D×S\nTEL;type=CELL;type=VOICE;waid=\( {OWNER_NUMBER}:+ \){OWNER_NUMBER}\nEND:VCARD`
                                    }
                                ]
                            }
                        },
                        { quoted: msg }
                    );
                }

                if (command === 'tagall') {
                    if (!isGroup) {
                        return await sock.sendMessage(
                            from,
                            { text: '❌ Groupe seulement' },
                            { quoted: msg }
                        );
                    }
                    const meta = await sock.groupMetadata(from);
                    let txt = `╭━━━〔 *📢 TAGALL* 〕━━━╮
┃ 🏷️ Groupe: *${meta.subject}*
┃ 👥 Total: *${meta.participants.length}*
`;
                    if (args) txt += `┃ 💬 Message: ${args}\n`;
                    txt += `┣━━━━━━━━━━━━\n`;

                    let mentions = [];
                    let i = 1;
                    for (const p of meta.participants) {
                        txt += `┃ \( {i++}. @ \){getNumber(p.id)}\n`;
                        mentions.push(p.id);
                    }
                    txt += `╰━━━━━━━━━━━━╯`;

                    await sock.sendMessage(from, { text: txt, mentions });
                }

                if (command === 'hidetag') {
                    if (!isGroup || !isOwner) return;
                    const meta = await sock.groupMetadata(from);
                    await sock.sendMessage(from, {
                        text: args || '👋',
                        mentions: meta.participants.map((p) => p.id)
                    });
                }

                if (command === 'kick') {
                    if (!isGroup || !isOwner) return;
                    let target = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    if (!target) return;
                    await sock.groupParticipantsUpdate(from, [target], 'remove');
                }

                if (command === 'promote' || command === 'demote') {
                    if (!isGroup || !isOwner) return;
                    let target = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    if (!target) return;
                    await sock.groupParticipantsUpdate(from, [target], command);
                }

                if (command === 'open') {
                    if (!isGroup || !isOwner) return;
                    await sock.groupSettingUpdate(from, 'not_announcement');
                }

                if (command === 'close') {
                    if (!isGroup || !isOwner) return;
                    await sock.groupSettingUpdate(from, 'announcement');
                }

                if (command === 'antilink') {
                    if (!isGroup || !isOwner) return;
                    sessions[number].antilink = args === 'on';
                    await sock.sendMessage(from, {
                        text: `Antilink ${sessions[number].antilink ? 'ON' : 'OFF'}`
                    });
                }

                if (command === 'welcome') {
                    if (!isGroup || !isOwner) return;
                    sessions[number].welcome = args === 'on';
                    await sock.sendMessage(from, {
                        text: `Welcome ${sessions[number].welcome ? 'ON' : 'OFF'}`
                    });
                }

                if (command === 'antivv') {
                    if (!isOwner) return;
                    sessions[number].antivv = args === 'on';
                    await sock.sendMessage(from, {
                        text: `AntiVV ${sessions[number].antivv ? 'ON' : 'OFF'}`
                    });
                }

                // ========== COMMANDE .vv CORRIGÉE ==========
                if (command === 'vv') {
                    if (!quoted) {
                        return await sock.sendMessage(
                            from,
                            { text: '❌ Réponds à un message *vue unique* avec .vv' },
                            { quoted: msg }
                        );
                    }

                    try {
                        // Récupération du contenu interne
                        let qInner =
                            quoted.viewOnceMessage?.message ||
                            quoted.viewOnceMessageV2?.message ||
                            quoted.viewOnceMessageV2Extension?.message ||
                            quoted;

                        // Cas où le viewOnce est déjà aplati
                        if (qInner.imageMessage?.viewOnce) {
                            qInner = { imageMessage: qInner.imageMessage };
                        }
                        if (qInner.videoMessage?.viewOnce) {
                            qInner = { videoMessage: qInner.videoMessage };
                        }
                        if (qInner.audioMessage?.viewOnce) {
                            qInner = { audioMessage: qInner.audioMessage };
                        }

                        const buffer = await downloadMediaMessage(
                            { message: qInner },
                            'buffer',
                            {},
                            {
                                logger: pino({ level: 'silent' }),
                                reuploadRequest: sock.updateMediaMessage
                            }
                        );

                        if (!buffer) {
                            return await sock.sendMessage(
                                from,
                                { text: '❌ Impossible de récupérer le média' },
                                { quoted: msg }
                            );
                        }

                        const mType = Object.keys(qInner)[0];

                        if (mType === 'imageMessage' || mType.includes('image')) {
                            await sock.sendMessage(
                                from,
                                { image: buffer, caption: '✅ Vue unique récupérée' },
                                { quoted: msg }
                            );
                        } else if (mType === 'videoMessage' || mType.includes('video')) {
                            await sock.sendMessage(
                                from,
                                { video: buffer, caption: '✅ Vue unique récupérée' },
                                { quoted: msg }
                            );
                        } else if (mType === 'audioMessage' || mType.includes('audio')) {
                            await sock.sendMessage(
                                from,
                                {
                                    audio: buffer,
                                    mimetype: 'audio/ogg; codecs=opus',
                                    ptt: true
                                },
                                { quoted: msg }
                            );
                        } else {
                            await sock.sendMessage(from, { image: buffer }, { quoted: msg });
                        }
                    } catch (e) {
                        console.error('Erreur .vv:', e);
                        await sock.sendMessage(
                            from,
                            { text: `❌ Erreur .vv : ${e.message}` },
                            { quoted: msg }
                        );
                    }
                }

                // ========== STICKER ==========
                if (command === 's' || command === 'sticker') {
                    const q = quoted ? quoted : msg.message;
                    const mtype = Object.keys(q)[0];

                    if (mtype === 'imageMessage' || mtype === 'videoMessage') {
                        const buffer = await downloadMediaMessage(
                            { message: q },
                            'buffer',
                            {},
                            {
                                logger: pino({ level: 'silent' }),
                                reuploadRequest: sock.updateMediaMessage
                            }
                        );
                        await sock.sendMessage(from, { sticker: buffer }, { quoted: msg });
                    }
                }

                // ========== TOIMG ==========
                if (command === 'toimg') {
                    const q = quoted;
                    if (q?.stickerMessage) {
                        const buffer = await downloadMediaMessage(
                            { message: q },
                            'buffer',
                            {},
                            {
                                logger: pino({ level: 'silent' }),
                                reuploadRequest: sock.updateMediaMessage
                            }
                        );
                        await sock.sendMessage(from, { image: buffer }, { quoted: msg });
                    }
                }

                // ========== INVITE ==========
                if (command === 'invite') {
                    if (!isGroup) {
                        return await sock.sendMessage(
                            from,
                            { text: '❌ Groupe seulement' },
                            { quoted: msg }
                        );
                    }
                    if (!isOwner) {
                        return await sock.sendMessage(
                            from,
                            { text: '❌ Owner seulement' },
                            { quoted: msg }
                        );
                    }

                    try {
                        const code = await sock.groupInviteCode(from);
                        const inviteLink = `https://chat.whatsapp.com/${code}`;
                        const meta = await sock.groupMetadata(from);

                        const inviteText = `╭━━━〔 *🔗 INVITATION* 〕━━━╮
┃ 🏷️ ${meta.subject}
┃ 🔗 ${inviteLink}
╰━━━━━━━━━━━━━━━━━━━╯`;

                        await sock.sendMessage(from, { text: inviteText }, { quoted: msg });
                    } catch (e) {
                        await sock.sendMessage(
                            from,
                            { text: '❌ Je dois être admin.' },
                            { quoted: msg }
                        );
                    }
                }
            } catch (e) {
                console.error(e.message);
            }
        }
    });

    return sock;
}

// ========== API ==========
app.get('/api/status', (req, res) => {
    res.json({
        total: Object.keys(sessions).length,
        bots: Object.keys(sessions),
        uptime: process.uptime()
    });
});

app.post('/api/pair', async (req, res) => {
    try {
        const num = getNumber(req.body.number);
        if (!num) return res.status(400).json({ error: 'Numéro invalide' });

        let sock = sessions[num]?.sock;
        if (!sock) sock = await startSession(num);

        await sleep(2000);
        const code = await sock.requestPairingCode(num);
        res.json({ code, number: num });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.listen(PORT, () => console.log(`🚀 Port ${PORT}`));

// Reconnexion automatique des sessions existantes
if (fs.existsSync(SESSIONS_DIR)) {
    fs.readdirSync(SESSIONS_DIR).forEach((n) => {
        if (/^\d+$/.test(n)) {
            startSession(n).catch(() => {});
        }
    });
            }
