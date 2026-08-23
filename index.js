require('dotenv').config();
const { default: makeWASocket, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, Browsers, initAuthCreds, BufferJSON } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const path = require('path');
const { MongoClient } = require('mongodb');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const PREFIX = '.';
const OWNER_NUMBER = '237687960259';
const ADMIN_KEY = process.env.ADMIN_KEY || 'DXS2026';
const PANEL_URL = 'https://mon-bot-13-2.onrender.com/';
const CHANNEL_URL = 'https://whatsapp.com/channel/0029VbE0WHTKWEKo9iyxl43e';
const LOGO_PATH = path.join(__dirname, 'logo.jpg');
const MONGO_URL = process.env.MONGO_URL;

const sessions = {};
const warnings = {};

// --- MONGO AUTH ---
const mongoClient = new MongoClient(MONGO_URL);
let authCol;
async function getAuthCol(){
  if(!authCol){
    await mongoClient.connect();
    authCol = mongoClient.db('dxs_bot').collection('auth_final');
    console.log('✅ MongoDB connecté pour sessions');
  }
  return authCol;
}

async function useMongoDBAuthState(sessionId){
  const col = await getAuthCol();
  const doc = await col.findOne({_id: sessionId});
  let creds = doc? JSON.parse(doc.creds, BufferJSON.reviver) : initAuthCreds();
  let keys = {};
  if(doc?.keys){
    try{ keys = JSON.parse(doc.keys, BufferJSON.reviver); }catch{}
  }
  const saveCreds = async () => {
    await col.updateOne({_id: sessionId}, {$set:{
      creds: JSON.stringify(creds, BufferJSON.replacer),
      keys: JSON.stringify(keys, BufferJSON.replacer),
      updatedAt: new Date()
    }}, {upsert:true});
  };
  return {
    state: {
      creds,
      keys: {
        get: (type, ids) => {
          const data = keys[type] || {};
          if(type === 'app-state-sync-key') return data;
          const ret = {};
          for(let id of ids) if(data[id]) ret[id]=data[id];
          return ret;
        },
        set: (data) => {
          for(let t in data){
            keys[t] = keys[t] || {};
            Object.assign(keys[t], data[t]);
          }
          saveCreds();
        }
      }
    },
    saveCreds
  };
}
// --- FIN MONGO AUTH ---

const getNumber = (jid) => {
    if(!jid) return '';
    try {
        let id = jid.split(':')[0];
        id = id.split('@')[0];
        return id.replace(/\D/g, '');
    } catch { return ''; }
};

async function startSession(number) {
    const { state, saveCreds } = await useMongoDBAuthState(number);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: Browsers.ubuntu('Chrome'),
        auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
        markOnlineOnConnect: true,
        syncFullHistory: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 0,
        keepAliveIntervalMs: 10000,
        generateHighQualityLinkPreview: true,
    });

    sessions[number] = { sock, owner: number, antilink: false, welcome: true };
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'open') { console.log(`✅ CONNECTÉ: ${number}`); sessions[number].botJid = sock.user.id; }
        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode!== DisconnectReason.loggedOut;
            if (shouldReconnect) setTimeout(() => startSession(number), 3000);
            else {
              delete sessions[number];
              try{
                const col = await getAuthCol();
                await col.deleteOne({_id: number});
              }catch{}
            }
        }
    });

    sock.ev.on('group-participants.update', async (update) => {
        try {
            const { id, participants, action } = update;
            if (action!== 'add' ||!sessions[number]?.welcome) return;
            const metadata = await sock.groupMetadata(id);
            for (const p of participants) {
                if (getNumber(p) === getNumber(sock.user?.id)) continue;
                await sock.sendMessage(id, { text: `╭───「 *👋 BIENVENUE* 」\n│ Salut @${getNumber(p)}!\n│ Bienvenue dans *${metadata.subject}* 🎉\n╰───────────────\n> DXS V14`, mentions: [p] });
            }
        } catch {}
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            const msg = messages[0];
            if (!msg.message || msg.key.remoteJid === 'status@broadcast') return;

            const from = msg.key.remoteJid;
            const isGroup = from.endsWith('@g.us');
            const sender = msg.key.participant || from;
            const senderAlt = msg.key.participantAlt || msg.key.remoteJidAlt || '';
            const senderNum = getNumber(sender);
            const senderAltNum = getNumber(senderAlt);
            const botNum = getNumber(sock.user?.id || number);
            const realSenderNum = senderAltNum || senderNum;

            const isOwner = msg.key.fromMe || realSenderNum === number || senderNum === number || realSenderNum === botNum || senderNum === botNum || realSenderNum === OWNER_NUMBER || senderNum === OWNER_NUMBER;

            const text = msg.message.conversation || msg.message.extendedTextMessage?.text || msg.message.imageMessage?.caption || msg.message.videoMessage?.caption || msg.message.buttonsResponseMessage?.selectedButtonId || '';
            console.log(`[MSG ${isGroup?'GROUP':'PRIVÉ'}] ${from} (${realSenderNum}) => ${text} | Owner:${isOwner}`);

            if (sessions[number]?.antilink && isGroup && /https?:\/\/|www\.|chat\.whatsapp\.com/i.test(text)) {
                const metadata = await sock.groupMetadata(from);
                const adm = metadata.participants.find(x=>getNumber(x.id)===senderNum)?.admin;
                if (isOwner || adm) return;
                const k = `${from}_${senderNum}`; warnings[k]=(warnings[k]||0)+1;
                try{ await sock.sendMessage(from,{delete:msg.key}); }catch{}
                if(warnings[k]<3) await sock.sendMessage(from,{text:`⚠️ @${senderNum} Lien interdit ${warnings[k]}/3`,mentions:[sender]});
                else{ await sock.sendMessage(from,{text:`❌ @${senderNum} expulsé 3 liens`,mentions:[sender]}); try{ await sock.groupParticipantsUpdate(from,[sender],'remove'); }catch{} delete warnings[k]; }
                return;
            }

            if (!text.startsWith(PREFIX)) return;
            const args = text.slice(PREFIX.length).trim().split(/ +/);
            const command = args.shift().toLowerCase();

            const getGroupAdmins = async () => {
                if (!isGroup) return { isAdmin: true, isBotAdmin: true, metadata: null };
                const metadata = await sock.groupMetadata(from);
                let isAdmin=false,isBotAdmin=false;
                for(const p of metadata.participants){ if(getNumber(p.id)===realSenderNum && p.admin) isAdmin=true; if(getNumber(p.id)===botNum && p.admin) isBotAdmin=true; }
                if(isOwner) isAdmin=true;
                return { isAdmin, isBotAdmin, metadata };
            };

            if (command === 'menu') {
                const menuText = `╭━━━〔 *🤖 D×S BØT V14 PRO* 〕━━━╮
┃ 👑 *OWNER* : ${OWNER_NUMBER}
┃ ⚙️ *PREFIX* : [ ${PREFIX} ]
┃ 🚀 *VERSION* : 14.0 FINAL
┃ 📡 *MODE* : Normal + Business ✅
┃ 💬 *CHAT* : ${isGroup? 'Groupe' : 'Privé'} ✅
┣━━━〔 *⚡ GENERAL* 〕━━━
┃ ➤ *${PREFIX}ping*
┃ ➤ *${PREFIX}menu*
┃ ➤ *${PREFIX}info*
┃ ➤ *${PREFIX}owner*
┃ ➤ *${PREFIX}jid*
┣━━━〔 *👥 GROUPE* 〕━━━
┃ ➤ *${PREFIX}tagall*
┃ ➤ *${PREFIX}hidetag*
┃ ➤ *${PREFIX}open / close*
┃ ➤ *${PREFIX}kick / promote / demote*
┃ ➤ *${PREFIX}welcome on/off*
┣━━━〔 *🛡️ OUTILS* 〕━━━
┃ ➤ *${PREFIX}antilink on/off*
┃ ➤ *${PREFIX}vv*
╰━━━━━━━━━━━━━━━━━━━╯
*📢 CHAINE :* ${CHANNEL_URL}
*🌐 PANEL :* ${PANEL_URL}
> *© kčø4p tech 🫡*`;
                if (fs.existsSync(LOGO_PATH)) await sock.sendMessage(from, { image: fs.readFileSync(LOGO_PATH), caption: menuText });
                else await sock.sendMessage(from, { text: menuText });
            }
            else if (command === 'ping') {
                const s = Date.now(); const m = await sock.sendMessage(from,{text:'*Ping...*'});
                await sock.sendMessage(from,{text:`*🏓 Pong! ${Date.now()-s}ms*\n*DXS V14 répond en privé ✅*`,edit:m.key});
            }
            else if (command === 'info') await sock.sendMessage(from,{text:`*🤖 DXS V14*\n*Owner:* ${OWNER_NUMBER}\n*Chat:* ${isGroup? 'Groupe':'Privé'}\n*Chaîne:* ${CHANNEL_URL}`});
            else if (command === 'owner') await sock.sendMessage(from,{text:`👑 wa.me/${OWNER_NUMBER}\n📢 ${CHANNEL_URL}`});
            else if (command === 'jid') await sock.sendMessage(from,{text:`*JID:* ${from}\n*Ton Num:* ${realSenderNum}`});
            else if (['tagall','hidetag','open','close','kick','promote','demote'].includes(command)) {
                if (!isGroup) return sock.sendMessage(from,{text:'*❌ Groupe seulement*'});
                const { isAdmin, metadata } = await getGroupAdmins();
                if (!isAdmin) return sock.sendMessage(from,{text:'*❌ Admins seulement*'});
                if (command==='tagall'){ let t=`*📢 TAGALL ${metadata.subject}*\n\n`; let men=[]; for(const p of metadata.participants){ t+=`@${getNumber(p.id)}\n`; men.push(p.id);} await sock.sendMessage(from,{text:t,mentions:men}); }
                else if(command==='hidetag') await sock.sendMessage(from,{text:args.join(' ')||'📢',mentions:metadata.participants.map(p=>p.id)});
                else if(command==='open'){ await sock.groupSettingUpdate(from,'not_announcement'); await sock.sendMessage(from,{text:'*🔓 Ouvert*'}); }
                else if(command==='close'){ await sock.groupSettingUpdate(from,'announcement'); await sock.sendMessage(from,{text:'*🔒 Fermé*'}); }
                else { const user=msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0]; if(!user) return; const act=command==='kick'?'remove':command; await sock.groupParticipantsUpdate(from,[user],act); await sock.sendMessage(from,{text:`*✅ ${command} @${getNumber(user)}*`,mentions:[user]}); }
            }
            else if (command==='welcome' && isOwner){ sessions[number].welcome=args[0]==='on'; await sock.sendMessage(from,{text:sessions[number].welcome?'*✅ Welcome ON*':'*❌ OFF*'}); }
            else if (command==='antilink' && isOwner){ sessions[number].antilink=args[0]==='on'; await sock.sendMessage(from,{text:sessions[number].antilink?'*✅ Antilink ON*':'*❌ OFF*'}); }
            else if (command==='vv'){
                const q=msg.message?.extendedTextMessage?.contextInfo?.quotedMessage; if(!q) return sock.sendMessage(from,{text:'*❌ Réponds à une vue unique*'});
                try{ let mt=Object.keys(q)[0]; let md=q[mt]; if(['viewOnceMessageV2','viewOnceMessage','viewOnceMessageV2Extension'].includes(mt)){ mt=Object.keys(md.message)[0]; md=md.message[mt]; }
                const buf=await downloadMediaMessage({message:{[mt]:md}},'buffer',{}, {logger:pino({level:'silent'}),reuploadRequest:sock.updateMediaMessage});
                if(mt==='imageMessage') await sock.sendMessage(from,{image:buf,caption:md.caption||''}); else if(mt==='videoMessage') await sock.sendMessage(from,{video:buf,caption:md.caption||''}); else await sock.sendMessage(from,{audio:buf,mimetype:md.mimetype||'audio/ogg'});
                await sock.sendMessage(from,{text:`✅ *Débloqué!*\n📢 *Abonne-toi:*\n${CHANNEL_URL}`});
                }catch{ await sock.sendMessage(from,{text:'*❌ Erreur vv*'}); }
            }
        } catch(e){ console.error(e); }
    });
    return sock;
}

// Démarrage auto depuis Mongo
(async () => {
  try{
    const col = await getAuthCol();
    const all = await col.find().toArray();
    for(let s of all){
      console.log(`Démarrage auto ${s._id}`);
      startSession(s._id);
    }
  }catch(e){ console.log('Auto start error', e.message); }
})();

app.post('/api/pair', async (req,res)=>{
    let {number}=req.body; if(!number) return res.status(400).json({error:'Numéro requis'}); number=number.replace(/\D/g,'');
    try{
        const col = await getAuthCol();
        const existing = await col.findOne({_id: number});
        if(existing){
          await col.deleteOne({_id: number});
          if(sessions[number]){ try{sessions[number].sock?.end?.(true);}catch{} delete sessions[number]; }
          await new Promise(r=>setTimeout(r,1500));
        }
        const sock=await startSession(number); await new Promise(r=>setTimeout(r,3000));
        if(sock.authState.creds.registered) return res.json({message:'Déjà connecté'});
        const code=await sock.requestPairingCode(number); const f=code?.match(/.{1,4}/g)?.join('-')||code;
        res.json({code:f,number});
    }catch(e){ res.status(500).json({error:e.message}); }
});

app.get('/api/status',(req,res)=>{
    const isAdmin=req.query.admin===ADMIN_KEY; const bots=Object.keys(sessions);
    if(!isAdmin) return res.json({total:bots.length,bots:bots.map(n=>`${n.slice(0,4)}****${n.slice(-4)}`),protected:true});
    res.json({total:bots.length,bots,uptime:Math.floor(process.uptime())});
});

app.post('/api/delete', async (req,res)=>{
    const {number,admin}=req.body; if(admin!==ADMIN_KEY) return res.status(403).json({error:'Non autorisé'});
    const c=number.replace(/\D/g,'');
    if(sessions[c]){ try{sessions[c].sock?.end?.();}catch{} delete sessions[c]; }
    try{
      const col = await getAuthCol();
      await col.deleteOne({_id: c});
    }catch{}
    res.json({success:true});
});

app.get('/',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`🌐 DXS V14 LIVE ${PORT} | Owner ${OWNER_NUMBER} | MONGO FIX | Normal+Business OK`));
