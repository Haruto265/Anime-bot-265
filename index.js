require('http').createServer((q, r) => r.end('Bot running')).listen(process.env.PORT || 3000);

const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers
} = require('@whiskeysockets/baileys');
const axios = require('axios');
const pino = require('pino');

const NUMBER = (process.env.BOT_NUMBER || '').replace(/\D/g, '');

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: Browsers.ubuntu('Chrome'),
    printQRInTerminal: false
  });
  sock.ev.on('creds.update', saveCreds);

  let asked = false;
  sock.ev.on('connection.update', async ({ connection, qr, lastDisconnect }) => {
    if (qr && !asked && !sock.authState.creds.registered) {
      asked = true;
      try {
        const code = await sock.requestPairingCode(NUMBER);
        console.log('NUMBER USED:', NUMBER);
        console.log('PAIRING CODE:', code);
      } catch (e) {
        console.log('Pairing error:', e.message);
      }
    }
    if (connection === 'open') console.log('CONNECTED');
    if (connection === 'close') {
      const status = lastDisconnect?.error?.output?.statusCode;
      console.log('Closed, status:', status);
      if (status !== DisconnectReason.loggedOut) setTimeout(start, 3000);
    }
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
