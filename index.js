require('http').createServer((q, r) => r.end('Bot running')).listen(process.env.PORT || 3000);

const fs = require('fs');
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
const APP = 'ANIMEBOT265';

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
        console.log('PAIRING CODE:', code, '(use within 1 minute)');
      } catch (e) {
        console.log('Pairing error:', e.message);
      }
    }
    if (connection === 'open') console.log('CONNECTED');
    if (connection === 'close') {
      const status = lastDisconnect?.error?.output?.statusCode;
      console.log('Closed, status:', status);
      if (status === DisconnectReason.loggedOut) {
        fs.rmSync('auth', { recursive: true, force: true });
        console.log('Logged out. Saved login cleared, waiting for a new code.');
      }
      setTimeout(start, 5000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    const m = messages[0];
    if (!m || !m.message) return;
    const jid = m.key.remoteJid;
    const text = (m.message.conversation || m.message.extendedTextMessage?.text || '').trim();
    const reply = (t) => sock.sendMessage(jid, { text: t });

    try {
      if (text === '!help') {
        return reply('Commands:\n!anime <name>\n!music <song or artist>');
      }

      if (text.startsWith('!anime ')) {
        const { data } = await axios.get('https://api.jikan.moe/v4/anime', {
          params: { q: text.slice(7), limit: 1 }
        });
        const a = data.data[0];
        return reply(a
          ? `*${a.title}*\nScore: ${a.score}\nEpisodes: ${a.episodes}\n\n${a.synopsis}`
          : 'Not found.');
      }

      if (text.startsWith('!music ')) {
        const { data } = await axios.get('https://api.audius.co/v1/tracks/search', {
          params: { query: text.slice(7), app_name: APP, limit: 5 }
        });
        const tracks = data.data || [];
        if (!tracks.length) return reply('No songs found.');

        const list = tracks
          .map((t, i) => `${i + 1}. ${t.title} - ${t.user.name}\nhttps://audius.co${t.permalink}`)
          .join('\n\n');
        await reply(`Results:\n\n${list}`);

        try {
          const t0 = tracks[0];
          const url = `https://api.audius.co/v1/tracks/${t0.id}/stream?app_name=${APP}`;
          const name = `${t0.title} - ${t0.user.name}`.replace(/[\\/:*?"<>|]/g, '').trim();
          await sock.sendMessage(jid, {
            document: { url },
            mimetype: 'audio/mpeg',
            fileName: `${name}.mp3`
          });
        } catch (e) {
          console.log('Audio send failed:', e.message);
        }
      }
    } catch (e) {
      console.log('Command error:', e.message);
      reply('Something went wrong, try again.');
    }
  });
}
start();
