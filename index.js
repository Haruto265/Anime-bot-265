require('http').createServer((q, r) => r.end('Bot running')).listen(process.env.PORT || 3000);

const fs = require('fs');
const path = require('path');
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
const BLOCKED = /(\.com|\.net|\.org|\.co\b|\bwww\b|trendybeatz|naijaloaded|tooxclusive|mp3juice|justnaija|9jaflaver|notjustok|freshmusic)/i;

if (process.env.RENDER_EXTERNAL_URL) {
  setInterval(() => axios.get(process.env.RENDER_EXTERNAL_URL).catch(() => {}), 10 * 60 * 1000);
}

function findBanner() {
  try {
    const f = fs.readdirSync(__dirname).find((n) =>
      /^banner\.(jpe?g|png)$/.test(n.toLowerCase().replace(/\s+/g, ''))
    );
    return f ? path.join(__dirname, f) : null;
  } catch (e) {
    return null;
  }
}
console.log('Banner file:', findBanner() || 'NOT FOUND');
console.log('Files in bot folder:', fs.readdirSync(__dirname).join(', '));

const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();

async function searchAudius(query) {
  const { data } = await axios.get('https://api.audius.co/v1/tracks/search', {
    params: { query, app_name: APP, limit: 10 }
  });
  return data.data || [];
}

async function findTracks(input) {
  const parts = input.split(/\s+by\s+/i);
  let titleQ = input;
  let artistQ = '';
  if (parts.length === 2) {
    titleQ = parts[0].trim();
    artistQ = parts[1].trim();
  }
  const queries = [...new Set([
    input.replace(/\s+by\s+/i, ' '),
    titleQ,
    `${titleQ} ${artistQ}`.trim()
  ])];
  const need = norm(`${titleQ} ${artistQ}`).split(' ').filter(Boolean);

  const seen = new Map();
  for (const q of queries) {
    for (const t of await searchAudius(q)) seen.set(t.id, t);
  }
  const good = [...seen.values()].filter((t) => {
    if (BLOCKED.test(t.title) || BLOCKED.test(t.user.name)) return false;
    const hay = norm(`${t.title} ${t.user.name}`);
    return need.every((w) => hay.includes(w));
  });
  const nt = norm(titleQ);
  good.sort((a, b) => (norm(b.title) === nt) - (norm(a.title) === nt));
  return good;
}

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
    const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: m });

    try {
      if (/^[!.]help$/i.test(text)) {
        return reply('💙 *DREAMER* 💙\n\nCommands:\n.song <song name by singer>\n.anime <name>\n\nExample: .song Last Last by Burna Boy');
      }

      const anime = text.match(/^[!.]anime\s+(.+)/i);
      if (anime) {
        const { data } = await axios.get('https://api.jikan.moe/v4/anime', {
          params: { q: anime[1], limit: 1 }
        });
        const a = data.data[0];
        return reply(a
          ? `*${a.title}*\nScore: ${a.score}\nEpisodes: ${a.episodes}\n\n${a.synopsis}`
          : 'Not found.');
      }

      const song = text.match(/^[!.](?:music|song|play)\s+(.+)/i);
      if (song) {
        const q = song[1].trim();
        await sock.sendPresenceUpdate('composing', jid);
        const tracks = await findTracks(q);
        if (!tracks.length) {
          const enc = encodeURIComponent(q);
          return reply(
            `💙 *DREAMER* 💙\n\nNo free download found for "${q}".\n\nListen here instead:\n` +
            `🎧 Spotify: https://open.spotify.com/search/${enc}\n` +
            `▶️ YouTube Music: https://music.youtube.com/search?q=${enc}`
          );
        }
        const t = tracks[0];
        const url = `https://api.audius.co/v1/tracks/${t.id}/stream?app_name=${APP}`;
        const res = await axios.get(url, { responseType: 'arraybuffer', maxRedirects: 5, timeout: 60000 });
        const buf = Buffer.from(res.data);
        const sizeMB = (buf.length / 1048576).toFixed(2);
        const caption =
          `💙 ━━━━━━━━━━━━ 💙\n` +
          `      *D R E A M E R*\n` +
          `💙 ━━━━━━━━━━━━ 💙\n\n` +
          `🎵 *Title:* ${t.title}\n` +
          `🎤 *Artist:* ${t.user.name}\n` +
          `⏱ *Duration:* ${fmt(t.duration)}\n` +
          `📦 *Size:* ${sizeMB} MB\n` +
          `🔷 *Source:* Audius\n\n` +
          `_Powered by Dreamer_`;
        const bannerPath = findBanner();
        if (bannerPath) {
          await sock.sendMessage(jid, { image: fs.readFileSync(bannerPath), caption }, { quoted: m });
        } else {
          await reply(caption);
        }
        const name = `${t.title} - ${t.user.name}`.replace(/[\\/:*?"<>|]/g, '').trim();
        await sock.sendMessage(jid, { document: buf, mimetype: 'audio/mpeg', fileName: `${name}.mp3` }, { quoted: m });
      }
    } catch (e) {
      console.log('Command error:', e.message);
      reply('Something went wrong, try again.');
    }
  });
}
start();