require('http').createServer((q, r) => r.end('Bot running')).listen(process.env.PORT || 3000);

const { default: makeWASocket, useMultiFileAuthState } = require('@whiskeysockets/baileys');
const axios = require('axios');
const pino = require('pino');

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }) });
  sock.ev.on('creds.update', saveCreds);

  if (!sock.authState.creds.registered) {
    setTimeout(async () => {
      const code = await sock.requestPairingCode(process.env.BOT_NUMBER);
      console.log('PAIRING CODE:', code);
    }, 3000);
  }

  sock.ev.on('connection.update', ({ connection }) => {
    if (connection === 'close') start();
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const m = messages[0];
    if (!m.message || m.key.fromMe) return;
    const text = m.message.conversation || m.message.extendedTextMessage?.text || '';
    if (!text.startsWith('!anime ')) return;
    const { data } = await axios.get('https://api.jikan.moe/v4/anime', {
      params: { q: text.slice(7), limit: 1 }
    });
    const a = data.data[0];
    await sock.sendMessage(m.key.remoteJid, {
      text: a ? `*${a.title}*\nScore: ${a.score}\nEpisodes: ${a.episodes}\n\n${a.synopsis}` : 'Not found.'
    });
  });
}
start();
