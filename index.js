const QRCode = require('qrcode');
let latestQR = null;

require('http').createServer(async (q, r) => {
  if (latestQR) {
    try {
      const img = await QRCode.toDataURL(latestQR, { width: 320, margin: 2 });
      r.setHeader('Content-Type', 'text/html');
      return r.end(
        '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<meta http-equiv="refresh" content="5">' +
        '<body style="font-family:sans-serif;text-align:center">' +
        '<h3>WhatsApp: Settings > Linked devices > Link a device, then scan</h3>' +
        `<img src="${img}" width="320"></body>`
      );
    } catch (e) {}
  }
  r.end('Bot running');
}).listen(process.env.PORT || 3000);

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
  initAuthCreds,
  BufferJSON,
  proto
} = require('@whiskeysockets/baileys');
let MongoClient = null;
try { ({ MongoClient } = require('mongodb')); } catch (e) { console.log('mongodb package missing'); }
let ffmpegPath = null;
try { ffmpegPath = require('ffmpeg-static'); } catch (e) { console.log('ffmpeg-static missing, MP4 disabled'); }
const axios = require('axios');
const pino = require('pino');

const NUMBER = (process.env.BOT_NUMBER || '').replace(/\D/g, '');
const USE_CODE = process.env.LINK_METHOD === 'code';
const APP = 'ANIMEBOT265';
const BOT_NAME = 'Dreamer';
const OWNER = process.env.OWNER_NAME || 'Benjamin';
const OWNER_NUMBER = (process.env.OWNER_NUMBER || '265885602176').replace(/\D/g, '');
const BLOCKED = /(\.com|\.net|\.org|\.co\b|\bwww\b|trendybeatz|naijaloaded|tooxclusive|mp3juice|justnaija|9jaflaver|notjustok|freshmusic)/i;
const LINK_RE = /(https?:\/\/\S+|www\.\S+|chat\.whatsapp\.com\/\S+)/i;
const PICK_WINDOW = 5 * 60 * 1000;

const isPaired = (c) => !!(c && (c.registered || c.account));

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
console.log('Admin number:', OWNER_NUMBER);

const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
const digits = (j) => (j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const clean = (s) => (s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
const sameUser = (p, d) => !!d && [p.id, p.phoneNumber, p.jid, p.lid].some((x) => x && digits(x) === d);
const uptime = () => {
  const s = Math.floor(process.uptime());
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

// ---------- WhatsApp version ----------
async function getWaVersion() {
  if (process.env.WA_VERSION) {
    const v = process.env.WA_VERSION.split(/[.,]/).map(Number).filter((n) => !Number.isNaN(n));
    if (v.length === 3) {
      console.log('WhatsApp version (from WA_VERSION):', v.join('.'));
      return v;
    }
  }
  try {
    const { data } = await axios.get('https://web.whatsapp.com/sw.js', {
      timeout: 15000,
      responseType: 'text',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
      }
    });
    const m = String(data).match(/\\?"client_revision\\?":\s*(\d+)/);
    if (m) {
      const v = [2, 3000, Number(m[1])];
      console.log('WhatsApp version (live):', v.join('.'));
      return v;
    }
  } catch (e) {
    console.log('Live version lookup failed:', e.message);
  }
  const { version } = await fetchLatestBaileysVersion();
  console.log('WhatsApp version (Baileys):', version.join('.'));
  return version;
}

// ---------- music ----------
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

async function downloadTrack(t) {
  const url = `https://api.audius.co/v1/tracks/${t.id}/stream?app_name=${APP}`;
  const res = await axios.get(url, { responseType: 'arraybuffer', maxRedirects: 5, timeout: 60000 });
  return Buffer.from(res.data);
}

async function getVideoImage(t) {
  const banner = findBanner();
  if (banner) return { file: banner, temp: false };
  const art = t.artwork && (t.artwork['480x480'] || t.artwork['150x150']);
  if (!art) throw new Error('no image available for the video');
  const res = await axios.get(art, { responseType: 'arraybuffer', timeout: 30000 });
  const file = path.join(os.tmpdir(), `art-${Date.now()}.jpg`);
  fs.writeFileSync(file, Buffer.from(res.data));
  return { file, temp: true };
}

// song audio over a still picture, as an MP4
function makeVideo(audioBuf, imageFile) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('ffmpeg is not available'));
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const a = path.join(os.tmpdir(), `${id}.mp3`);
    const o = path.join(os.tmpdir(), `${id}.mp4`);
    fs.writeFileSync(a, audioBuf);
    const args = [
      '-y', '-loglevel', 'error',
      '-loop', '1', '-framerate', '2', '-i', imageFile,
      '-i', a,
      '-c:v', 'libx264', '-tune', 'stillimage', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-vf', 'scale=640:-2',
      '-c:a', 'aac', '-b:a', '160k',
      '-shortest', '-movflags', '+faststart', o
    ];
    execFile(ffmpegPath, args, { timeout: 280000, maxBuffer: 10 * 1024 * 1024 }, (err) => {
      try {
        if (err) throw err;
        resolve(fs.readFileSync(o));
      } catch (e) {
        reject(e);
      } finally {
        try { fs.unlinkSync(a); } catch (e) {}
        try { fs.unlinkSync(o); } catch (e) {}
      }
    });
  });
}

// ---------- anime ----------
async function anilist(search) {
  const query = `query ($search: String) { Media(search: $search, type: ANIME) { idMal title { romaji english } description(asHtml: false) averageScore episodes status genres coverImage { extraLarge large } nextAiringEpisode { episode airingAt } siteUrl } }`;
  try {
    const { data } = await axios.post('https://graphql.anilist.co', { query, variables: { search } }, { timeout: 20000 });
    return data.data.Media;
  } catch (e) {
    if (e.response && e.response.status === 404) return null;
    throw e;
  }
}

async function jikanSearch(q) {
  const { data } = await axios.get('https://api.jikan.moe/v4/anime', { params: { q, limit: 1 }, timeout: 20000 });
  const a = data.data[0];
  if (!a) return null;
  return {
    idMal: a.mal_id,
    title: { english: a.title_english, romaji: a.title },
    description: a.synopsis,
    averageScore: a.score ? a.score * 10 : null,
    episodes: a.episodes,
    status: a.status,
    genres: (a.genres || []).map((g) => g.name),
    coverImage: { extraLarge: a.images && a.images.jpg && a.images.jpg.large_image_url },
    nextAiringEpisode: null,
    siteUrl: a.url
  };
}

async function findAnime(q) {
  try {
    return await anilist(q);
  } catch (e) {
    console.log('AniList failed:', e.message);
  }
  return jikanSearch(q);
}

async function animeNewsFor(a) {
  if (!a || !a.idMal) return [];
  const { data } = await axios.get(`https://api.jikan.moe/v4/anime/${a.idMal}/news`, { timeout: 20000 });
  return (data.data || []).slice(0, 5).map((n) => ({ title: n.title, link: n.url }));
}

async function annHeadlines(n = 6) {
  const { data } = await axios.get('https://www.animenewsnetwork.com/all/rss.xml', {
    timeout: 20000,
    responseType: 'text',
    headers: { 'User-Agent': 'Mozilla/5.0' }
  });
  const tag = (s, t) => {
    const m = s.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`));
    return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
  };
  return [...data.matchAll(/<item>([\s\S]*?)<\/item>/g)]
    .slice(0, n)
    .map((m) => ({ title: tag(m[1], 'title'), link: tag(m[1], 'link') }))
    .filter((x) => x.title && x.link);
}

// ---------- menus ----------
const HEAD = `💙 *${BOT_NAME.toUpperCase()}* 💙`;
const FOOT = `_Powered by ${BOT_NAME}_`;

function menuText() {
  return (
    `╭━━━〔 ${HEAD} 〕━━━╮\n` +
    `┃ 🤖 *Bot:* ${BOT_NAME}\n` +
    `┃ 👤 *Creator:* ${OWNER}\n` +
    `┃ 🎯 *Purpose:* Anime info and news, music, group tools\n` +
    `╰━━━━━━━━━━━━━━━━━━━━╯\n\n` +
    `Type a category command to open it:\n\n` +
    `ℹ️ *BOT INFO* → .botinfo\n` +
    `   ┗ .menu  .ping  .owner\n\n` +
    `🎌 *ANIME* → .animemenu\n` +
    `   ┗ .anime <name>  .animenews [name]\n\n` +
    `🎵 *MUSIC* → .musicmenu\n` +
    `   ┗ .song <name by singer>\n` +
    `   ┗ then reply .1 (MP3) or .2 (MP4)\n\n` +
    `👮 *ADMIN TOOLS* → .groupmenu\n` +
    `   ┗ .kick  .add  .promote  .demote\n` +
    `   ┗ .mute  .unmute  .antilink  .tagall\n` +
    `   ┗ .link  .groupinfo  .delete\n` +
    `   ┗ only ${OWNER} (the bot admin) can use these\n\n` +
    FOOT
  );
}

function botInfoText() {
  return (
    `╭━━━〔 ℹ️ *BOT INFO* 〕━━━╮\n` +
    `┃ 🤖 *Name:* ${BOT_NAME}\n` +
    `┃ 👤 *Creator:* ${OWNER}\n` +
    `┃ 🛡 *Admin:* ${OWNER}\n` +
    `┃ 🎯 *Purpose:* Anime info and news, music downloads from free sources, and group management\n` +
    `┃ 🌐 *Mode:* Public (admin tools are admin only)\n` +
    `┃ 🔣 *Prefix:* .\n` +
    `┃ 🖥 *Platform:* Linux\n` +
    `┃ ⏱ *Uptime:* ${uptime()}\n` +
    `┃ 📚 *Sources:* AniList, Anime News Network, Audius\n` +
    `╰━━━━━━━━━━━━━━━━━━━━╯\n\n` +
    `Type *.menu* to see every command.\n\n${FOOT}`
  );
}

function animeMenuText() {
  return (
    `╭━━━〔 🎌 *ANIME* 〕━━━╮\n\n` +
    `🔎 *.anime <name>*\n   Details, score, episodes, next episode and cover.\n   Example: .anime Weathering With You\n\n` +
    `📰 *.animenews [name]*\n   Latest anime news, or news about one anime.\n   Example: .animenews Jujutsu Kaisen\n\n` +
    `╰━━━━━━━━━━━━━━━━━━━━╯\n\n${FOOT}`
  );
}

function musicMenuText() {
  return (
    `╭━━━〔 🎵 *MUSIC* 〕━━━╮\n\n` +
    `🎶 *.song <name by singer>*\n   Example: .song Last Last by Burna Boy\n\n` +
    `After the song details appear, reply:\n` +
    `1️⃣ *.1* for the MP3 file\n` +
    `2️⃣ *.2* for an MP4 video (song over the ${BOT_NAME} banner)\n\n` +
    `Songs come from Audius, so mostly independent artists. If a song isn't there, you get Spotify and YouTube Music links.\n\n` +
    `╰━━━━━━━━━━━━━━━━━━━━╯\n\n${FOOT}`
  );
}

function groupMenuText() {
  return (
    `╭━━━〔 👮 *ADMIN TOOLS* 〕━━━╮\n` +
    `Only ${OWNER} (the bot admin) can use these, in groups where he is an admin.\n\n` +
    `🚪 *.kick @user* (or reply to them)\n` +
    `➕ *.add <number>*\n` +
    `⬆️ *.promote @user*\n` +
    `⬇️ *.demote @user*\n` +
    `🔇 *.mute* / 🔊 *.unmute*\n` +
    `🚫 *.antilink on* / *off* (deletes links from non-admins)\n` +
    `📢 *.tagall <message>*\n` +
    `🔗 *.link* (group invite link)\n` +
    `👥 *.groupinfo*\n` +
    `🗑 *.delete* (reply to a message)\n\n` +
    `╰━━━━━━━━━━━━━━━━━━━━╯\n\n${FOOT}`
  );
}

// ---------- login storage ----------
async function useMongoAuthState(col) {
  const write = (data, id) =>
    col.replaceOne(
      { _id: id },
      JSON.parse(JSON.stringify(data, BufferJSON.replacer)),
      { upsert: true }
    );
  const read = async (id) => {
    const doc = await col.findOne({ _id: id });
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return JSON.parse(JSON.stringify(rest), BufferJSON.reviver);
  };

  const creds = (await read('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await read(`${type}-${id}`);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[id] = value;
            })
          );
          return data;
        },
        set: async (data) => {
          const tasks = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const key = `${category}-${id}`;
              tasks.push(value ? write(value, key) : col.deleteOne({ _id: key }));
            }
          }
          await Promise.all(tasks);
        }
      }
    },
    saveCreds: () => write(creds, 'creds')
  };
}

// keeps recent sent messages so WhatsApp can ask for a resend
const sent = new Map();
async function send(sock, jid, content, opts) {
  const r = await sock.sendMessage(jid, content, opts);
  if (r && r.key && r.key.id && r.message) {
    sent.set(r.key.id, r.message);
    if (sent.size > 300) sent.delete(sent.keys().next().value);
  }
  return r;
}

// banner image and text together in one message
async function sendCard(sock, jid, caption, m) {
  const bannerPath = findBanner();
  if (bannerPath) {
    try {
      return await send(sock, jid, { image: fs.readFileSync(bannerPath), caption }, { quoted: m });
    } catch (e) {
      console.log('Banner send failed:', e.message);
    }
  }
  return send(sock, jid, { text: caption }, { quoted: m });
}

// who asked for which song, waiting for .1 or .2
const pending = new Map();

async function main() {
  let col = null;
  let settingsCol = null;
  let retries = 0;
  const antilink = new Set();

  if (process.env.MONGODB_URI && MongoClient) {
    try {
      const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
      await client.connect();
      col = client.db('whatsapp').collection('auth');
      settingsCol = client.db('whatsapp').collection('settings');
      console.log('DATABASE CONNECTED');
      const doc = await settingsCol.findOne({ _id: 'settings' });
      ((doc && doc.antilink) || []).forEach((g) => antilink.add(g));
    } catch (e) {
      console.log('Database error, using local files instead:', e.message);
    }
  } else {
    console.log('No database set up, using local files');
  }

  const saveSettings = () => {
    if (!settingsCol) return;
    settingsCol
      .replaceOne({ _id: 'settings' }, { antilink: [...antilink] }, { upsert: true })
      .catch((e) => console.log('Settings save failed:', e.message));
  };

  async function clearSession() {
    if (col) await col.deleteMany({});
    else fs.rmSync('auth', { recursive: true, force: true });
  }

  // start clean if an earlier linking attempt never finished
  try {
    if (col) {
      const saved = await col.findOne({ _id: 'creds' });
      if (saved && !isPaired(saved)) {
        await col.deleteMany({});
        console.log('Cleared an unfinished pairing attempt');
      }
    } else if (fs.existsSync('auth/creds.json')) {
      const saved = JSON.parse(fs.readFileSync('auth/creds.json', 'utf8'));
      if (!isPaired(saved)) {
        fs.rmSync('auth', { recursive: true, force: true });
        console.log('Cleared an unfinished pairing attempt');
      }
    }
  } catch (e) {
    console.log('Session check error:', e.message);
  }

  async function start() {
    const { state, saveCreds } = col
      ? await useMongoAuthState(col)
      : await useMultiFileAuthState('auth');
    const version = await getWaVersion();
    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false,
      getMessage: async (key) => sent.get(key.id)
    });
    sock.ev.on('creds.update', saveCreds);

    let asked = false;
    sock.ev.on('connection.update', async ({ connection, qr, lastDisconnect }) => {
      if (qr && !isPaired(sock.authState.creds)) {
        latestQR = qr;
        if (!asked) {
          asked = true;
          if (USE_CODE) {
            try {
              const code = await sock.requestPairingCode(NUMBER);
              console.log('NUMBER USED:', NUMBER);
              console.log('PAIRING CODE:', code, '(use within 1 minute)');
            } catch (e) {
              console.log('Pairing error:', e.message);
            }
          } else {
            console.log('QR READY: open your bot web address on another screen and scan it');
          }
        }
      }
      if (connection === 'open') {
        latestQR = null;
        retries = 0;
        console.log('CONNECTED');
      }
      if (connection === 'close') {
        const status = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
          ? lastDisconnect.error.output.statusCode
          : undefined;
        console.log('Closed, status:', status);
        if (status === 405) {
          console.log('WhatsApp refused the connection (405). Waiting 60 seconds before trying again.');
        }
        if (status === DisconnectReason.loggedOut) {
          await clearSession();
          console.log('Logged out. Saved login cleared, waiting for a new link.');
        } else if (
          !isPaired(sock.authState.creds) &&
          status !== DisconnectReason.restartRequired &&
          status !== 405
        ) {
          await clearSession();
          console.log('Linking not finished. Starting fresh.');
        }
        try { sock.end(undefined); } catch (e) {}
        const wait = status === DisconnectReason.restartRequired
          ? 2000
          : status === 405
            ? 60000
            : Math.min(5000 * 2 ** retries, 120000);
        retries += 1;
        setTimeout(start, wait);
      }
    });

    const botNums = () => [digits(sock.user && sock.user.id), digits(sock.user && sock.user.lid)].filter(Boolean);

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      const m = messages[0];
      if (!m || !m.message) return;
      const jid = m.key.remoteJid;
      if (!jid || jid === 'status@broadcast') return;
      const isGroup = jid.endsWith('@g.us');
      const msg = m.message;
      const text = (
        msg.conversation ||
        (msg.extendedTextMessage && msg.extendedTextMessage.text) ||
        (msg.imageMessage && msg.imageMessage.caption) ||
        (msg.videoMessage && msg.videoMessage.caption) ||
        ''
      ).trim();
      const senderJid = m.key.fromMe ? sock.user.id : (m.key.participant || jid);
      const senderNum = digits(senderJid);
      const isOwner = senderNum === OWNER_NUMBER || (m.key.fromMe && botNums().includes(OWNER_NUMBER));
      const reply = (t) => send(sock, jid, { text: t }, { quoted: m });

      // antilink: delete links from non-admins
      if (isGroup && antilink.has(jid) && !m.key.fromMe && !isOwner && LINK_RE.test(text)) {
        try {
          const meta = await sock.groupMetadata(jid);
          const senderAdmin = meta.participants.some((p) => sameUser(p, senderNum) && p.admin);
          const botAdmin = meta.participants.some((p) => botNums().some((b) => sameUser(p, b)) && p.admin);
          if (!senderAdmin && botAdmin) {
            await sock.sendMessage(jid, { delete: m.key });
            await sock.sendMessage(jid, {
              text: `🚫 @${senderNum}, links are not allowed in this group.`,
              mentions: [senderJid]
            });
          }
        } catch (e) {
          console.log('Antilink error:', e.message);
        }
      }

      const cm = text.match(/^[!.](\w+)\s*([\s\S]*)$/);
      if (!cm) return;
      const cmd = cm[1].toLowerCase();
      const args = cm[2].trim();
      const pickKey = `${jid}:${senderNum}`;

      // only the bot admin may use group tools
      const guard = async (needBotAdmin = true) => {
        if (!isGroup) {
          await reply('This command only works in groups.');
          return null;
        }
        if (!isOwner) {
          await reply(`🚫 Only the bot admin (${OWNER}) can use this command.`);
          return null;
        }
        const meta = await sock.groupMetadata(jid);
        if (needBotAdmin) {
          const botAdmin = meta.participants.some((p) => botNums().some((b) => sameUser(p, b)) && p.admin);
          if (!botAdmin) {
            await reply('I need to be a group admin first. Make this account an admin, then try again.');
            return null;
          }
        }
        return meta;
      };

      const targets = () => {
        const ctx = (msg.extendedTextMessage && msg.extendedTextMessage.contextInfo) || {};
        const list = [...(ctx.mentionedJid || [])];
        if (!list.length && ctx.participant) list.push(ctx.participant);
        const d = args.replace(/\D/g, '');
        if (!list.length && d.length >= 8) list.push(`${d}@s.whatsapp.net`);
        return list;
      };

      try {
        switch (cmd) {
          case 'menu':
          case 'help':
            return await sendCard(sock, jid, menuText(), m);

          case 'botinfo':
          case 'info':
            return await sendCard(sock, jid, botInfoText(), m);

          case 'animemenu':
            return await sendCard(sock, jid, animeMenuText(), m);

          case 'musicmenu':
            return await sendCard(sock, jid, musicMenuText(), m);

          case 'groupmenu':
          case 'adminmenu':
            return await sendCard(sock, jid, groupMenuText(), m);

          case 'ping':
            return await reply('🏓 Pong! Dreamer is online.');

          case 'owner':
            return await reply(`👤 *Creator and admin:* ${OWNER}\n🤖 *Bot:* ${BOT_NAME}`);

          case 'anime': {
            if (!args) return await reply('Usage: .anime <name>\nExample: .anime Weathering With You');
            const a = await findAnime(args);
            if (!a) return await reply(`I couldn't find "${args}".`);
            const title = a.title.english || a.title.romaji;
            const syn = clean(a.description);
            const short = syn.length > 550 ? `${syn.slice(0, 550)}…` : syn;
            let next = '';
            if (a.nextAiringEpisode) {
              const when = new Date(a.nextAiringEpisode.airingAt * 1000).toUTCString().slice(0, 22);
              next = `\n📅 *Next episode:* ${a.nextAiringEpisode.episode} • ${when} UTC`;
            }
            const caption =
              `🎌 *${title}*\n\n` +
              `⭐ *Score:* ${a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A'}/10\n` +
              `📺 *Episodes:* ${a.episodes || '?'}\n` +
              `📌 *Status:* ${a.status}\n` +
              `🎭 *Genres:* ${(a.genres || []).join(', ') || 'N/A'}${next}\n\n` +
              `${short}\n\n🔗 ${a.siteUrl}\n\n${FOOT}`;
            const cover = a.coverImage && (a.coverImage.extraLarge || a.coverImage.large);
            if (cover) {
              try {
                return await send(sock, jid, { image: { url: cover }, caption }, { quoted: m });
              } catch (e) {
                console.log('Cover failed:', e.message);
              }
            }
            return await reply(caption);
          }

          case 'animenews': {
            let items = [];
            let heading = '📰 *Latest anime news*';
            if (args) {
              try {
                const a = await findAnime(args);
                if (a) {
                  const news = await animeNewsFor(a);
                  if (news.length) {
                    heading = `📰 *News about ${a.title.english || a.title.romaji}*`;
                    items = news;
                  }
                }
              } catch (e) {
                console.log('News lookup failed:', e.message);
              }
            }
            if (!items.length) {
              try {
                items = await annHeadlines();
                if (args) heading = `📰 No specific news for "${args}" right now.\n*Latest anime news:*`;
              } catch (e) {
                console.log('Headlines failed:', e.message);
              }
            }
            if (!items.length) return await reply('I could not load anime news right now. Try again later.');
            return await reply(
              `${heading}\n\n${items.map((n) => `• ${n.title}\n${n.link}`).join('\n\n')}\n\n${FOOT}`
            );
          }

          case 'song':
          case 'music':
          case 'play': {
            if (!args) return await reply('Usage: .song <song name by singer>\nExample: .song Last Last by Burna Boy');
            await sock.sendPresenceUpdate('composing', jid);
            const tracks = await findTracks(args);
            if (!tracks.length) {
              const enc = encodeURIComponent(args);
              return await reply(
                `${HEAD}\n\nNo free download found for "${args}".\n\nListen here instead:\n` +
                `🎧 Spotify: https://open.spotify.com/search/${enc}\n` +
                `▶️ YouTube Music: https://music.youtube.com/search?q=${enc}`
              );
            }
            const t = tracks[0];
            pending.set(pickKey, { track: t, at: Date.now() });
            const caption =
              `💙 ━━━━━━━━━━━━ 💙\n` +
              `      *D R E A M E R*\n` +
              `💙 ━━━━━━━━━━━━ 💙\n\n` +
              `🎵 *Title:* ${t.title}\n` +
              `🎤 *Artist:* ${t.user.name}\n` +
              `⏱ *Duration:* ${fmt(t.duration)}\n` +
              `🔷 *Source:* Audius\n\n` +
              `*Choose a format:*\n` +
              `1️⃣ Reply *.1* for MP3 (audio file)\n` +
              `2️⃣ Reply *.2* for MP4 (video)\n\n` +
              FOOT;
            return await sendCard(sock, jid, caption, m);
          }

          case '1':
          case '2': {
            const p = pending.get(pickKey);
            if (!p || Date.now() - p.at > PICK_WINDOW) return;
            pending.delete(pickKey);
            const t = p.track;
            const name = `${t.title} - ${t.user.name}`.replace(/[\\/:*?"<>|]/g, '').trim();
            await reply(cmd === '1'
              ? '⏳ Getting your MP3...'
              : '⏳ Preparing your MP4. This can take a minute or two...');
            const buf = await downloadTrack(t);
            if (cmd === '1') {
              return await send(sock, jid, { document: buf, mimetype: 'audio/mpeg', fileName: `${name}.mp3` }, { quoted: m });
            }
            let img = null;
            try {
              img = await getVideoImage(t);
              const video = await makeVideo(buf, img.file);
              return await send(sock, jid, {
                video,
                mimetype: 'video/mp4',
                fileName: `${name}.mp4`,
                caption: `🎬 *${name}*\n\n${FOOT}`
              }, { quoted: m });
            } catch (e) {
              console.log('MP4 failed:', e.message);
              await reply('I could not make the video this time, so here is the MP3 instead.');
              return await send(sock, jid, { document: buf, mimetype: 'audio/mpeg', fileName: `${name}.mp3` }, { quoted: m });
            } finally {
              if (img && img.temp) { try { fs.unlinkSync(img.file); } catch (e) {} }
            }
          }

          case 'kick':
          case 'remove': {
            const meta = await guard();
            if (!meta) return;
            const list = targets().filter((t) => !botNums().includes(digits(t)) && digits(t) !== OWNER_NUMBER);
            if (!list.length) return await reply('Tag the person or reply to their message.\nExample: .kick @user');
            await sock.groupParticipantsUpdate(jid, list, 'remove');
            return await reply(`✅ Removed ${list.length} member(s).`);
          }

          case 'add': {
            const meta = await guard();
            if (!meta) return;
            const d = args.replace(/\D/g, '');
            if (d.length < 8) return await reply('Example: .add 265991234567');
            const res = await sock.groupParticipantsUpdate(jid, [`${d}@s.whatsapp.net`], 'add');
            const status = res && res[0] && String(res[0].status);
            if (status === '200') return await reply('✅ Added.');
            if (status === '403') return await reply('That person only lets contacts add them, so I could not add them.');
            return await reply(`Finished with status ${status || 'unknown'}.`);
          }

          case 'promote':
          case 'demote': {
            const meta = await guard();
            if (!meta) return;
            const list = targets();
            if (!list.length) return await reply(`Tag the person or reply to their message.\nExample: .${cmd} @user`);
            await sock.groupParticipantsUpdate(jid, list, cmd);
            return await reply(cmd === 'promote' ? '✅ Promoted to admin.' : '✅ Admin rights removed.');
          }

          case 'mute':
          case 'unmute': {
            const meta = await guard();
            if (!meta) return;
            await sock.groupSettingUpdate(jid, cmd === 'mute' ? 'announcement' : 'not_announcement');
            return await reply(cmd === 'mute'
              ? '🔇 Group muted. Only admins can send messages.'
              : '🔊 Group unmuted. Everyone can send messages.');
          }

          case 'antilink': {
            const meta = await guard();
            if (!meta) return;
            const v = args.toLowerCase();
            if (v !== 'on' && v !== 'off') {
              return await reply(`Antilink is ${antilink.has(jid) ? 'ON' : 'OFF'} in this group.\nUse .antilink on or .antilink off`);
            }
            if (v === 'on') antilink.add(jid);
            else antilink.delete(jid);
            saveSettings();
            return await reply(v === 'on'
              ? '🚫 Antilink is ON. Links from non-admins will be deleted.'
              : '✅ Antilink is OFF.');
          }

          case 'tagall': {
            const meta = await guard(false);
            if (!meta) return;
            const ids = meta.participants.map((p) => p.id);
            const lines = ids.map((id) => `@${digits(id)}`).join(' ');
            return await send(sock, jid, { text: `📢 ${args || 'Attention everyone!'}\n\n${lines}`, mentions: ids }, { quoted: m });
          }

          case 'link': {
            const meta = await guard();
            if (!meta) return;
            const code = await sock.groupInviteCode(jid);
            return await reply(`🔗 https://chat.whatsapp.com/${code}`);
          }

          case 'groupinfo': {
            const meta = await guard(false);
            if (!meta) return;
            const admins = meta.participants.filter((p) => p.admin).length;
            return await reply(
              `👥 *${meta.subject}*\nMembers: ${meta.participants.length}\nAdmins: ${admins}\n` +
              `Antilink: ${antilink.has(jid) ? 'ON' : 'OFF'}\n\n${meta.desc || ''}`
            );
          }

          case 'delete':
          case 'del': {
            const meta = await guard();
            if (!meta) return;
            const ctx = msg.extendedTextMessage && msg.extendedTextMessage.contextInfo;
            if (!ctx || !ctx.stanzaId) return await reply('Reply to the message you want to delete with .delete');
            await sock.sendMessage(jid, {
              delete: { remoteJid: jid, fromMe: false, id: ctx.stanzaId, participant: ctx.participant }
            });
            return;
          }

          default:
            return;
        }
      } catch (e) {
        console.log(`Command error (${cmd}):`, e.message);
        reply('Something went wrong, try again.');
      }
    });
  }

  start();
}

main().catch((e) => console.log('Startup error:', e.message));
// newer version of this function: it replaces the one defined higher up in the file
async function getWaVersion() {
  if (process.env.WA_VERSION) {
    const v = process.env.WA_VERSION.split(/[.,]/).map(Number).filter((n) => !Number.isNaN(n));
    if (v.length === 3) {
      console.log('WhatsApp version (from WA_VERSION):', v.join('.'));
      return v;
    }
  }
  try {
    const res = await fetch('https://web.whatsapp.com/sw.js', {
      headers: {
        'sec-fetch-site': 'none',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.text();
    const m = data.match(/\\?"client_revision\\?":\s*(\d+)/);
    if (!m) throw new Error('revision not found');
    const v = [2, 3000, Number(m[1])];
    console.log('WhatsApp version (live):', v.join('.'));
    return v;
  } catch (e) {
    console.log('Live version lookup failed:', e.message);
  }
  const fallback = [2, 3000, 1056665813];
  console.log('WhatsApp version (fallback):', fallback.join('.'));
  return fallback;
}
