require('dotenv').config();
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const PREFIX = '.';
const sessions = {};
const SESSIONS_DIR = './sessions';
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function getNumber(jid){ return jid? jid.split(':')[0].split('@')[0].replace(/\D/g,'') : ''; }

async function startSession(number) {
    const sessionPath = `${SESSIONS_DIR}/${number}`;
    if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const sock = makeWASocket({ logger: pino({ level: 'silent' }), auth: state, browser: ['DXS MULTI', 'Chrome', '1.0'] });
    sessions[number] = { sock, owner: number };

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (u) => {
        if (u.connection === 'open') console.log(`✅ SESSION CONNECTÉE: ${number}`);
        if (u.connection === 'close') {
            const shouldReconnect = u.lastDisconnect?.error?.output?.statusCode!== DisconnectReason.loggedOut;
            if (shouldReconnect) setTimeout(()=> startSession(number), 3000);
            else { delete sessions[number]; try{ fs.rmSync(sessionPath, {recursive:true, force:true}); }catch{} }
        }
    });

    sock.ev.on('messages.upsert', async ({messages}) => {
        try{
            const msg = messages[0]; if(!msg.message) return;
            const from = msg.key.remoteJid;
            const sender = msg.key.participant || msg.key.remoteJid;
            const text = msg.message.conversation || msg.message.extendedTextMessage?.text || msg.message.imageMessage?.caption || msg.message.videoMessage?.caption || '';
            if(!text.startsWith(PREFIX)) return;
            const args = text.slice(PREFIX.length).trim().split(/ +/);
            const command = args.shift().toLowerCase();

            if(command==='ping'){ const s=Date.now(); const m=await sock.sendMessage(from,{text:'🏓...'}); await sock.sendMessage(from,{text:`🏓 PING ${Date.now()-s}ms\n🤖 Bot de ${number}`, edit:m.key}); }
            else if(command==='menu'){
                const up=()=>{ let sec=process.uptime(); return `${Math.floor(sec/3600)}h ${Math.floor((sec%3600)/60)}m`; };
                const txt=`╭━━━〔 *🤖 TON BOT* 〕━━━\n┃ 👑 Owner: ${number}\n┃ ⏱️ Uptime: ${up()}\n┃ 🔗 Multi-Bot Actif\n╰━━━━━━━━━━\n\n*15 COMMANDES*\n.ping.menu.info.owner.jid\n.runtime.tagall.hidetag.open\n.close.kick.promote.demote\n.vv.sticker\n\n> Ton bot perso by DXS`;
                await sock.sendMessage(from,{text:txt});
            }
            else if(command==='info'){ await sock.sendMessage(from,{text:`*TON BOT*\nNum: ${number}\nPrefix: ${PREFIX}`}); }
            else if(command==='owner'){ await sock.sendMessage(from,{text:`👑 Owner: wa.me/${number}`}); }
            else if(command==='jid'){ await sock.sendMessage(from,{text:`JID: ${from}`}); }
            else if(command==='runtime'){ let s=process.uptime(); await sock.sendMessage(from,{text:`⏱️ ${Math.floor(s/3600)}h ${Math.floor((s%3600)/60)}m`}); }
            else if(command==='tagall' && from.endsWith('@g.us')){ const meta=await sock.groupMetadata(from); let t=`📢 TAGALL\n\n`; let m=[]; for(let p of meta.participants){ t+=`@${getNumber(p.id)}\n`; m.push(p.id); } await sock.sendMessage(from,{text:t, mentions:m}); }
            else if(command==='hidetag' && from.endsWith('@g.us')){ const meta=await sock.groupMetadata(from); await sock.sendMessage(from,{text:args.join(' ')||'📢', mentions:meta.participants.map(p=>p.id)}); }
            else if(command==='open' && from.endsWith('@g.us')){ await sock.groupSettingUpdate(from,'not_announcement'); await sock.sendMessage(from,{text:'🔓 Groupe ouvert'}); }
            else if(command==='close' && from.endsWith('@g.us')){ await sock.groupSettingUpdate(from,'announcement'); await sock.sendMessage(from,{text:'🔒 Groupe fermé'}); }
            else if(command==='kick' && from.endsWith('@g.us')){ const u=msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0]; if(u) await sock.groupParticipantsUpdate(from,[u],'remove'); }
            else if(command==='promote' && from.endsWith('@g.us')){ const u=msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0]; if(u) await sock.groupParticipantsUpdate(from,[u],'promote'); }
            else if(command==='demote' && from.endsWith('@g.us')){ const u=msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0]; if(u) await sock.groupParticipantsUpdate(from,[u],'demote'); }
            else if(command==='vv'){ const q=msg.message?.extendedTextMessage?.contextInfo?.quotedMessage; if(!q) return; try{ let type=Object.keys(q)[0]; let med=q[type]; if(['viewOnceMessageV2','viewOnceMessage'].includes(type)){ type=Object.keys(med.message)[0]; med=med.message[type]; } const buf=await downloadMediaMessage({message:{[type]:med}},'buffer',{}, {logger:pino({level:'silent'}), reuploadRequest:sock.updateMediaMessage}); if(type==='imageMessage') await sock.sendMessage(from,{image:buf}); else if(type==='videoMessage') await sock.sendMessage(from,{video:buf}); }catch{} }
            else if(command==='sticker'){ const q=msg.message?.extendedTextMessage?.contextInfo?.quotedMessage; const m=q||msg.message; if(m.imageMessage||m.videoMessage){ const buf=await downloadMediaMessage({message:m},'buffer',{}, {logger:pino({level:'silent'}), reuploadRequest:sock.updateMediaMessage}); await sock.sendMessage(from,{sticker:buf}); } }

        }catch(e){ console.error(e); }
    });
    return sock;
}

fs.readdirSync(SESSIONS_DIR).forEach(num => {
    if(fs.statSync(`${SESSIONS_DIR}/${num}`).isDirectory()) startSession(num);
});

app.post('/api/pair', async (req,res)=>{
    let {number} = req.body; if(!number) return res.status(400).json({error:'Numéro requis'});
    number = number.replace(/\D/g,'');
    try{
        await startSession(number);
        await new Promise(r=>setTimeout(r,2000));
        if(!sessions[number]) return res.status(500).json({error:'Erreur session'});
        const code = await sessions[number].sock.requestPairingCode(number);
        res.json({code, message:`Bot de ${number} prêt`});
    }catch(e){ console.log(e); res.status(500).json({error:'Erreur: format 2376xxxxxxx sans +'}); }
});

app.get('/api/status',(req,res)=> res.json({ totalBots: Object.keys(sessions).length, bots: Object.keys(sessions) }));
app.get('/', (req,res)=> res.send('DXS MULTI BOT EN LIGNE ✅ - API: /api/pair'));

app.listen(PORT, ()=> console.log(`🌐 MULTI-BOT http://localhost:${PORT}`));
