const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { Client } = require("discord.js-selfbot-v13");

let HttpsProxyAgent = null;
let SocksProxyAgent = null;
try { HttpsProxyAgent = require("https-proxy-agent").HttpsProxyAgent || require("https-proxy-agent"); } catch {}
try { SocksProxyAgent = require("socks-proxy-agent").SocksProxyAgent || require("socks-proxy-agent"); } catch {}

const PORT = parseInt(process.env.PORT || "3000", 10);
const ADMIN_PASS = process.env.ADMIN_PASS || "chung1679";

const DATA_DIR = __dirname;
const USERS_FILE = path.join(DATA_DIR, "users.json");
const TOKENS_FILE = path.join(DATA_DIR, "tokens.json");
const PROXIES_FILE = path.join(DATA_DIR, "proxies.txt");
const MESSAGES_FILE = path.join(DATA_DIR, "messages.txt");

// === LOG BUFFER ===
const LOG_BUFFER = [];
const MAX_LOG_LINES = 150;
const _origLog = console.log.bind(console);
console.log = (...args) => {
  const ts = new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  const msg = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  LOG_BUFFER.push(`[${ts}] ${msg}`);
  if (LOG_BUFFER.length > MAX_LOG_LINES) LOG_BUFFER.shift();
  _origLog(...args);
};

// === HELPERS & STORAGE ===
function getVnDateKey(dateObj = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(dateObj);
  const y = parts.find((p) => p.type === "year")?.value || "1970";
  const m = parts.find((p) => p.type === "month")?.value || "01";
  const d = parts.find((p) => p.type === "day")?.value || "01";
  return `${y}-${m}-${d}`;
}

function ensureFiles() {
  if (!fs.existsSync(USERS_FILE)) {
    fs.writeFileSync(
      USERS_FILE,
      JSON.stringify(
        {
          "100000000000000001": {
            userId: "100000000000000001",
            name: "Khách Demo 5 Slot",
            pin: "123456",
            maxSlots: 5,
            allowedMode: "both",
            planName: "Gói Combo 5 Slot",
            expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
            tokens: [],
            customMessages: ["Hello mọi người!", "Chúc cả nhà vui vẻ nhé!"]
          }
        },
        null,
        2
      ),
      "utf8"
    );
  }
  if (!fs.existsSync(TOKENS_FILE)) {
    fs.writeFileSync(TOKENS_FILE, "[]", "utf8");
  }
  if (!fs.existsSync(PROXIES_FILE)) {
    fs.writeFileSync(PROXIES_FILE, "", "utf8");
  }
  if (!fs.existsSync(MESSAGES_FILE)) {
    fs.writeFileSync(MESSAGES_FILE, "Hello mọi người!\nChúc cả nhà vui vẻ nhé!\nĐang treo room đây ạ!", "utf8");
  }
}

function loadUsers() {
  try {
    if (!fs.existsSync(USERS_FILE)) return {};
    return JSON.parse(fs.readFileSync(USERS_FILE, "utf8") || "{}");
  } catch {
    return {};
  }
}

let _usersWriteChain = Promise.resolve();
let _usersWritePending = 0;

function writeJsonAtomic(filePath, payload) {
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmpFile, filePath);
}

function saveUsers(users) {
  writeJsonAtomic(USERS_FILE, users);
}

function enqueueSaveUsers(users) {
  _usersWritePending++;
  const snapshot = JSON.parse(JSON.stringify(users));
  _usersWriteChain = _usersWriteChain
    .catch(() => {})
    .then(
      () =>
        new Promise((resolve) => {
          setImmediate(() => {
            try {
              writeJsonAtomic(USERS_FILE, snapshot);
            } catch (err) {
              console.log(`⚠️ Lỗi ghi users.json: ${err.message}`);
            } finally {
              _usersWritePending = Math.max(0, _usersWritePending - 1);
              resolve();
            }
          });
        })
    );
  return _usersWriteChain;
}

function loadSavedSlots() {
  try {
    if (!fs.existsSync(TOKENS_FILE)) return [];
    const arr = JSON.parse(fs.readFileSync(TOKENS_FILE, "utf8") || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveSlotsToDisk() {
  const list = [];
  const todayKey = getVnDateKey();
  for (const [token, info] of activeClients.entries()) {
    const dailyCount = info.dailyDateKey === todayKey ? (info.dailySentCount || 0) : 0;
    list.push({
      token,
      mode: info.mode || "both",
      serverId: info.customServerId || "",
      voiceId: info.customVoiceId || "",
      chatId: info.customChatId || "",
      owner: info.owner || "admin",
      proxy: info.proxy || "",
      chatDelaySec: info.chatDelaySec || 30,
      maxDailyMessages: info.maxDailyMessages || 0,
      dailySentCount: dailyCount,
      dailyDateKey: todayKey,
      slotMessages: Array.isArray(info.slotMessages) ? info.slotMessages : [],
      sentCount: info.sentCount || 0,
      autoRejoin: info.autoRejoin !== false,
      autoFollow: Boolean(info.autoFollow),
      leaderId: info.leaderId || ""
    });
  }
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(list, null, 2), "utf8");
}

function loadProxies() {
  try {
    if (!fs.existsSync(PROXIES_FILE)) return [];
    return fs
      .readFileSync(PROXIES_FILE, "utf8")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("#"));
  } catch {
    return [];
  }
}

function loadGlobalMessages() {
  try {
    if (!fs.existsSync(MESSAGES_FILE)) return ["Hello!"];
    const lines = fs
      .readFileSync(MESSAGES_FILE, "utf8")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return lines.length ? lines : ["Hello!"];
  } catch {
    return ["Hello!"];
  }
}

function normalizeAllowedMode(raw) {
  const v = String(raw || "both").trim().toLowerCase();
  if (v === "voice" || v === "chat" || v === "both" || v === "none") return v;
  return "both";
}

function getUserAllowedMode(userObj) {
  return normalizeAllowedMode(userObj?.allowedMode || "both");
}

function enforceModeAgainstPermission(requestedMode, allowedMode) {
  const req = normalizeAllowedMode(requestedMode);
  const perm = normalizeAllowedMode(allowedMode);
  if (req === "none") return "none";
  if (perm === "both") return req;
  if (req === perm) return req;
  return perm;
}

function formatAllowedModeLabel(perm) {
  const p = normalizeAllowedMode(perm);
  if (p === "voice") return "Chỉ treo Voice";
  if (p === "chat") return "Chỉ Chat";
  if (p === "none") return "Tắt cả 2";
  return "Cả 2 (Voice + Chat)";
}

function parseLines(rawText) {
  return String(rawText || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveMessagesForSlot(slotMessages, owner) {
  if (Array.isArray(slotMessages) && slotMessages.length > 0) {
    return slotMessages;
  }
  if (owner && owner.startsWith("user:")) {
    const uid = owner.slice(5);
    const users = loadUsers();
    const u = users[uid];
    if (u && Array.isArray(u.customMessages) && u.customMessages.length > 0) {
      return u.customMessages;
    }
  }
  return loadGlobalMessages();
}

function pickNextNonRepeatingMessage(msgs, lastMsg) {
  if (!Array.isArray(msgs) || msgs.length === 0) return "Hello!";
  if (msgs.length === 1) return msgs[0];
  const candidates = lastMsg ? msgs.filter((m) => m !== lastMsg) : msgs;
  const pool = candidates.length > 0 ? candidates : msgs;
  return pool[Math.floor(Math.random() * pool.length)];
}

function buildProxyAgent(proxyStr) {
  if (!proxyStr) return null;
  let formatted = proxyStr.trim();
  if (!formatted.includes("://")) {
    const parts = formatted.split(":");
    if (parts.length === 4) {
      formatted = `http://${parts[2]}:${parts[3]}@${parts[0]}:${parts[1]}`;
    } else if (parts.length === 2) {
      formatted = `http://${parts[0]}:${parts[1]}`;
    }
  }
  try {
    if (formatted.startsWith("socks") && SocksProxyAgent) {
      return new SocksProxyAgent(formatted);
    }
    if (HttpsProxyAgent) {
      return new HttpsProxyAgent(formatted);
    }
  } catch (e) {
    console.log(`⚠️ Lỗi parse proxy (${proxyStr}): ${e.message}`);
  }
  return null;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isHiddenOrNoiseChannelName(name) {
  const clean = String(name || "").trim();
  if (!clean) return true;
  if (/^_{2,}\s*hidden\s*_{2,}$/i.test(clean)) return true;
  if (clean.toLowerCase().includes("__hidden__")) return true;
  return false;
}

// === GUILD & CHANNEL SCANNER ===
function extractGuildsAndChannels(client) {
  const guilds = [];
  if (!client || !client.guilds || !client.guilds.cache) return guilds;

  client.guilds.cache.forEach((guild) => {
    const voiceChannels = [];
    const textChannels = [];

    if (guild.channels && guild.channels.cache) {
      guild.channels.cache.forEach((ch) => {
        if (!ch || !ch.id) return;
        const chName = String(ch.name || "").trim();
        if (isHiddenOrNoiseChannelName(chName)) return;
        const t = String(ch.type || "").toUpperCase();
        if (t.includes("VOICE") || t === "GUILD_VOICE" || t === "GUILD_STAGE_VOICE" || ch.type === 2 || ch.type === 13) {
          voiceChannels.push({
            id: ch.id,
            name: chName,
            type: t
          });
        } else if (t.includes("TEXT") || t === "GUILD_TEXT" || ch.type === 0) {
          textChannels.push({
            id: ch.id,
            name: chName,
            type: t
          });
        }
      });
    }

    voiceChannels.sort((a, b) => a.name.localeCompare(b.name, "vi"));
    textChannels.sort((a, b) => a.name.localeCompare(b.name, "vi"));

    guilds.push({
      id: guild.id,
      name: guild.name || guild.id,
      voiceChannels,
      textChannels
    });
  });

  guilds.sort((a, b) => a.name.localeCompare(b.name, "vi"));
  return guilds;
}

function getAllGuildsCatalog() {
  const merged = new Map();
  for (const [, info] of activeClients.entries()) {
    const list = info.guildsData || [];
    for (const g of list) {
      if (!merged.has(g.id)) {
        merged.set(g.id, {
          id: g.id,
          name: g.name,
          voiceChannels: [...(g.voiceChannels || [])],
          textChannels: [...(g.textChannels || [])]
        });
      } else {
        const existing = merged.get(g.id);
        const vMap = new Map(existing.voiceChannels.map((c) => [c.id, c]));
        for (const vc of g.voiceChannels || []) vMap.set(vc.id, vc);
        existing.voiceChannels = Array.from(vMap.values());

        const tMap = new Map(existing.textChannels.map((c) => [c.id, c]));
        for (const tc of g.textChannels || []) tMap.set(tc.id, tc);
        existing.textChannels = Array.from(tMap.values());
      }
    }
  }
  return Array.from(merged.values());
}

// === SESSION & AUTH ===
const SESSIONS = new Map();

function parseCookies(req) {
  const list = {};
  const rc = req.headers.cookie;
  if (!rc) return list;
  rc.split(";").forEach((cookie) => {
    const parts = cookie.split("=");
    const key = parts.shift().trim();
    if (key) list[key] = decodeURIComponent(parts.join("="));
  });
  return list;
}

function getSession(req) {
  const cookies = parseCookies(req);
  const sid = cookies.vcp_sid;
  if (!sid || !SESSIONS.has(sid)) return null;
  const sess = SESSIONS.get(sid);
  if (sess.expires < Date.now()) {
    SESSIONS.delete(sid);
    return null;
  }
  return sess;
}

function createSession(res, payload) {
  const sid = crypto.randomBytes(24).toString("hex");
  SESSIONS.set(sid, { ...payload, expires: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  res.setHeader("Set-Cookie", `vcp_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`);
}

function clearSession(req, res) {
  const cookies = parseCookies(req);
  if (cookies.vcp_sid) SESSIONS.delete(cookies.vcp_sid);
  res.setHeader("Set-Cookie", "vcp_sid=; Path=/; HttpOnly; Max-Age=0");
}

function getUserOwnedTokens(userId) {
  const users = loadUsers();
  const u = users[userId];
  return u && Array.isArray(u.tokens) ? u.tokens : [];
}

function bindTokenToUser(userId, token) {
  const users = loadUsers();
  if (!users[userId]) return false;
  if (!Array.isArray(users[userId].tokens)) users[userId].tokens = [];
  if (!users[userId].tokens.includes(token)) {
    users[userId].tokens.push(token);
    saveUsers(users);
  }
  return true;
}

function unbindTokenFromAllUsers(token) {
  const users = loadUsers();
  let changed = false;
  for (const uid of Object.keys(users)) {
    if (Array.isArray(users[uid].tokens) && users[uid].tokens.includes(token)) {
      users[uid].tokens = users[uid].tokens.filter((t) => t !== token);
      changed = true;
    }
  }
  if (changed) saveUsers(users);
}

// === BOT RUNNER & QUEUE ===
const activeClients = new Map();
const loginQueue = [];
let isProcessingQueue = false;

function scheduleLogin(fn) {
  loginQueue.push(fn);
  processQueue();
}

async function processQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;
  while (loginQueue.length > 0) {
    const task = loginQueue.shift();
    try {
      await task();
    } catch (e) {
      console.log(`⚠️ Lỗi hàng đợi đăng nhập: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  isProcessingQueue = false;
}

function modeHasVoice(m) {
  return m === "both" || m === "voice";
}

function modeHasChat(m) {
  return m === "both" || m === "chat";
}

function combineModeFlags(voiceEnabled, chatEnabled) {
  if (voiceEnabled && chatEnabled) return "both";
  if (voiceEnabled) return "voice";
  if (chatEnabled) return "chat";
  return "none";
}

async function startBot(
  token,
  mode = "both",
  serverId = "",
  voiceId = "",
  chatId = "",
  owner = "admin",
  proxy = "",
  idx = 0,
  chatDelaySec = 30,
  slotMessages = [],
  voiceOpts = {},
  initialSentCount = 0,
  dailyCfg = {}
) {
  if (activeClients.has(token)) return;

  const clientOptions = {
    checkUpdate: false,
    patchVoice: true
  };
  const agent = buildProxyAgent(proxy);
  if (agent) {
    clientOptions.ws = { agent };
    clientOptions.http = { agent };
  }

  const client = new Client(clientOptions);
  let isRunning = true;
  let isInVoice = false;
  let voicePaused = false;
  let manualVoiceYield = false;
  let expectedVoiceJoinAt = 0;
  let currentMode = mode || "both";
  let currentSlotMessages = Array.isArray(slotMessages) ? slotMessages : [];
  let lastSentMessage = "";
  let sentCount = Math.max(0, parseInt(initialSentCount || 0, 10));
  let maxDailyMessages = Math.max(0, parseInt(dailyCfg.maxDailyMessages ?? 0, 10));
  let dailyDateKey = String(dailyCfg.dailyDateKey || getVnDateKey());
  let dailySentCount = dailyDateKey === getVnDateKey() ? Math.max(0, parseInt(dailyCfg.dailySentCount || 0, 10)) : 0;
  dailyDateKey = getVnDateKey();
  let autoRejoin = voiceOpts.autoRejoin !== false;
  let autoFollow = Boolean(voiceOpts.autoFollow);
  let leaderId = String(voiceOpts.leaderId || (owner && owner.startsWith("user:") ? owner.slice(5) : "")).trim();
  const baseVoiceId = (voiceId || "").trim();
  const rooms = {
    serverId: (serverId || "").trim(),
    voiceId: baseVoiceId,
    chatId: (chatId || "").trim()
  };

  let chatTimer = null;
  let voiceKeepAlive = null;
  let currentConnection = null;

  const syncDailyBucket = () => {
    const today = getVnDateKey();
    if (dailyDateKey !== today) {
      dailyDateKey = today;
      dailySentCount = 0;
      const inf = activeClients.get(token);
      if (inf) {
        inf.dailyDateKey = today;
        inf.dailySentCount = 0;
      }
      saveSlotsToDisk();
    }
  };

  const refreshGuildCache = () => {
    const inf = activeClients.get(token);
    if (!inf) return;
    const scanned = extractGuildsAndChannels(client);
    inf.guildsData = scanned;
  };

  const leaveVoice = () => {
    try {
      if (currentConnection && typeof currentConnection.disconnect === "function") {
        currentConnection.disconnect();
      }
      if (client.voice && client.voice.connections) {
        client.voice.connections.forEach((conn) => {
          try { conn.disconnect(); } catch {}
        });
      }
    } catch {}
    currentConnection = null;
    isInVoice = false;
  };

  const joinVoice = async (shouldLog = false) => {
    if (!isRunning || voicePaused || manualVoiceYield || !client.ws || !modeHasVoice(currentMode) || !rooms.voiceId) return;
    try {
      expectedVoiceJoinAt = Date.now() + 5000;
      const channel = await client.channels.fetch(rooms.voiceId).catch(() => null);
      if (!channel) {
        const inf = activeClients.get(token);
        if (inf) inf.status = `❌ Không thấy Voice ID (${rooms.voiceId})`;
        return;
      }
      if (!rooms.serverId && channel.guild) {
        rooms.serverId = channel.guild.id;
      }
      if (client.voice && typeof client.voice.joinChannel === "function") {
        currentConnection = await client.voice.joinChannel(channel, {
          selfMute: true,
          selfDeaf: true,
          selfVideo: false
        });
      } else if (typeof channel.join === "function") {
        currentConnection = await channel.join();
      }
      isInVoice = true;
      const inf = activeClients.get(token);
      if (inf) {
        inf.status = `🔊 Đang treo Voice (${channel.name || rooms.voiceId})`;
        inf.detectedServerId = rooms.serverId;
      }
      if (shouldLog) {
        console.log(`🔊 [Acc ${idx + 1}] Treo Voice (${channel.name || rooms.voiceId})`);
      }
    } catch (err) {
      isInVoice = false;
      const inf = activeClients.get(token);
      if (inf) inf.status = `⚠️ Lỗi vào Voice: ${err.message}`;
      console.log(`⚠️ [Acc ${idx + 1}] Lỗi vào Voice: ${err.message}`);
    }
  };

  const setVoicePaused = (paused) => {
    voicePaused = Boolean(paused);
    const info = activeClients.get(token);
    if (voicePaused) {
      leaveVoice();
      if (info) {
        info.voicePaused = true;
        info.status = "⏸️ Đã tắt Voice";
      }
      console.log(`⏸️ [Acc ${idx + 1}] Đã tắt treo Voice.`);
    } else {
      manualVoiceYield = false;
      if (info) {
        info.voicePaused = false;
        info.status = "⏳ Đang bật lại Voice...";
      }
      if (modeHasVoice(currentMode) && rooms.voiceId) {
        setTimeout(() => joinVoice(true), 1000);
      }
      console.log(`▶️ [Acc ${idx + 1}] Đã bật lại treo Voice.`);
    }
  };

  const forceRejoinVoice = () => {
    voicePaused = false;
    manualVoiceYield = false;
    isInVoice = false;
    const info = activeClients.get(token);
    if (info) {
      info.voicePaused = false;
      info.status = "🔊 Đang ép vào lại Voice...";
    }
    if (modeHasVoice(currentMode) && rooms.voiceId) {
      joinVoice(true);
    }
  };

  const startChatLoop = () => {
    if (chatTimer) clearInterval(chatTimer);
    if (!modeHasChat(currentMode) || !rooms.chatId) return;
    const delayMs = Math.max(5, parseInt(chatDelaySec || 30, 10)) * 1000;
    chatTimer = setInterval(async () => {
      if (!isRunning || !modeHasChat(currentMode) || !rooms.chatId) return;
      syncDailyBucket();
      if (maxDailyMessages > 0 && dailySentCount >= maxDailyMessages) {
        const inf = activeClients.get(token);
        if (inf) inf.status = `🛑 Đã đạt giới hạn ${maxDailyMessages} tin/ngày`;
        return;
      }
      try {
        const ch = await client.channels.fetch(rooms.chatId).catch(() => null);
        if (!ch || typeof ch.send !== "function") return;
        if (typeof ch.sendTyping === "function") {
          await ch.sendTyping().catch(() => {});
          const maxTypingWait = Math.min(2800, Math.floor(delayMs / 3));
          const typingWaitMs = Math.max(800, Math.floor(1200 + Math.random() * maxTypingWait));
          await new Promise((r) => setTimeout(r, typingWaitMs));
        }
        if (!isRunning || !modeHasChat(currentMode) || !rooms.chatId) return;
        syncDailyBucket();
        if (maxDailyMessages > 0 && dailySentCount >= maxDailyMessages) return;
        const msgs = resolveMessagesForSlot(currentSlotMessages, owner);
        const content = pickNextNonRepeatingMessage(msgs, lastSentMessage);
        await ch.send(content);
        lastSentMessage = content;
        sentCount++;
        dailySentCount++;
        const inf = activeClients.get(token);
        if (inf) {
          inf.sentCount = sentCount;
          inf.dailySentCount = dailySentCount;
          inf.dailyDateKey = dailyDateKey;
          if (currentMode === "chat") {
            inf.status = `💬 Đang gửi tin (${ch.name || rooms.chatId})`;
          }
        }
        saveSlotsToDisk();
      } catch (e) {
        console.log(`⚠️ [Acc ${idx + 1}] Lỗi gửi tin: ${e.message}`);
      }
    }, delayMs);
  };

  const applyLiveMode = (nextMode) => {
    currentMode = normalizeAllowedMode(nextMode);
    const inf = activeClients.get(token);
    if (inf) inf.mode = currentMode;

    if (modeHasChat(currentMode)) {
      startChatLoop();
    } else if (chatTimer) {
      clearInterval(chatTimer);
      chatTimer = null;
    }

    if (!modeHasVoice(currentMode)) {
      leaveVoice();
      if (inf) inf.status = currentMode === "none" ? "⏹️ Đã tắt Voice & Chat" : "💬 Chỉ chạy Chat (Đã tắt Voice)";
    } else if (!voicePaused && rooms.voiceId) {
      voicePaused = false;
      manualVoiceYield = false;
      if (inf) inf.voicePaused = false;
      joinVoice(true);
    }
    saveSlotsToDisk();
  };

  const stop = (removeFromMap = true) => {
    isRunning = false;
    if (chatTimer) clearInterval(chatTimer);
    if (voiceKeepAlive) clearInterval(voiceKeepAlive);
    leaveVoice();
    try { client.destroy(); } catch {}
    if (removeFromMap) {
      activeClients.delete(token);
      saveSlotsToDisk();
    }
  };

  activeClients.set(token, {
    token,
    tag: "Đang đăng nhập...",
    status: "⏳ Đang kết nối...",
    mode: currentMode,
    customServerId: rooms.serverId,
    customVoiceId: rooms.voiceId,
    customChatId: rooms.chatId,
    detectedServerId: rooms.serverId,
    guildsData: [],
    owner,
    proxy,
    index: idx,
    chatDelaySec,
    maxDailyMessages,
    dailySentCount,
    dailyDateKey,
    slotMessages: currentSlotMessages,
    sentCount,
    autoRejoin,
    autoFollow,
    leaderId,
    voicePaused: false,
    setVoiceOptions: (opts = {}) => {
      if (typeof opts.autoRejoin === "boolean") autoRejoin = opts.autoRejoin;
      if (typeof opts.autoFollow === "boolean") autoFollow = opts.autoFollow;
      if (typeof opts.leaderId === "string") leaderId = opts.leaderId.trim();
      const inf = activeClients.get(token);
      if (inf) {
        inf.autoRejoin = autoRejoin;
        inf.autoFollow = autoFollow;
        inf.leaderId = leaderId;
      }
      saveSlotsToDisk();
    },
    setVoicePaused,
    forceRejoinVoice,
    applyLiveMode,
    refreshGuildCache,
    stop
  });
  saveSlotsToDisk();

  client.on("ready", () => {
    const inf = activeClients.get(token);
    const scanned = extractGuildsAndChannels(client);
    if (inf) {
      inf.tag = client.user.tag || client.user.username;
      inf.status = "✅ Online - Sẵn sàng";
      inf.guildsData = scanned;
    }
    const totalVoice = scanned.reduce((acc, g) => acc + g.voiceChannels.length, 0);
    const totalText = scanned.reduce((acc, g) => acc + g.textChannels.length, 0);
    console.log(`✅ [Acc ${idx + 1}] Online: ${client.user.tag} | Quét được ${scanned.length} SV (${totalVoice} Voice, ${totalText} Chat)`);

    const syncInitialLeaderVoice = () => {
      if (!autoFollow || !leaderId || !client.guilds || !client.guilds.cache) return;
      client.guilds.cache.forEach((g) => {
        const vs = g.voiceStates?.cache?.get(leaderId);
        if (vs && vs.channelId) {
          rooms.serverId = g.id;
          rooms.voiceId = vs.channelId;
        }
      });
    };

    if (modeHasVoice(currentMode) && (rooms.voiceId || (autoFollow && leaderId))) {
      setTimeout(() => {
        syncInitialLeaderVoice();
        if (rooms.voiceId) joinVoice(true);
      }, 1500);
      voiceKeepAlive = setInterval(() => {
        if (isRunning && !voicePaused && !manualVoiceYield && autoRejoin && modeHasVoice(currentMode) && rooms.voiceId && !isInVoice) {
          joinVoice(false);
        }
      }, 20000);
    }
    startChatLoop();
  });

  client.on("voiceStateUpdate", (oldState, newState) => {
    if (!isRunning || voicePaused || !modeHasVoice(currentMode)) return;
    const uid = newState.id || newState.member?.id || oldState.id || oldState.member?.id;

    // 1. Auto-Follow Leader (chuyển phòng theo Leader sau 6s)
    if (autoFollow && leaderId && uid === leaderId) {
      if (oldState.channelId === newState.channelId) return;
      const info = activeClients.get(token);
      if (manualVoiceYield) {
        if (info) info.status = `✋ Đang tự dùng Voice thủ công -> Không kéo`;
        return;
      }
      if (newState.channelId) {
        const targetChId = newState.channelId;
        const targetGuildId = newState.guild?.id || rooms.serverId;
        if (info) info.status = `🧲 Leader đổi phòng -> Kéo theo sau 6s...`;
        console.log(`🧲 [Acc ${idx + 1}] Leader (${leaderId}) vào room ${targetChId} -> Tự kéo theo sau 6s.`);
        setTimeout(() => {
          if (!isRunning || voicePaused || manualVoiceYield || !autoFollow || !modeHasVoice(currentMode)) return;
          rooms.serverId = targetGuildId;
          rooms.voiceId = targetChId;
          if (info) {
            info.customServerId = targetGuildId;
            info.customVoiceId = targetChId;
          }
          saveSlotsToDisk();
          isInVoice = false;
          joinVoice(true);
        }, 6000);
      } else if (newState.channelId === null) {
        if (info) info.status = "🧲 Leader đã rời Voice (giữ nguyên phòng hiện tại)";
      }
      return;
    }

    // 2. Xử lý trạng thái của chính tài khoản treo
    if (uid !== client.user?.id || !rooms.voiceId) return;

    if (newState.channelId && newState.channelId !== rooms.voiceId) {
      isInVoice = false;
      const isBotTriggered = Date.now() < expectedVoiceJoinAt;
      const info = activeClients.get(token);
      if (!isBotTriggered) {
        manualVoiceYield = true;
        if (info) info.status = `✋ Vào room thủ công (${newState.channelId}) -> Không kéo`;
        console.log(`✋ [Acc ${idx + 1}] Phát hiện vào room thủ công (${newState.channelId}) -> Tạm dừng kéo/tự vào lại.`);
      } else {
        if (info) info.status = `⏸️ Đang ở room khác (${newState.channelId})`;
        console.log(`⏸️ [Acc ${idx + 1}] Đang ở room khác (${newState.channelId}) -> Tạm nhường phòng.`);
      }
      return;
    }

    if (newState.channelId === newState.guild?.id ? false : newState.channelId === rooms.voiceId) {
      if (manualVoiceYield) {
        manualVoiceYield = false;
        isInVoice = true;
        const info = activeClients.get(token);
        if (info) info.status = `🔊 Đã quay lại room cấu hình (${rooms.voiceId})`;
        console.log(`▶️ [Acc ${idx + 1}] Đã vào lại room cấu hình (${rooms.voiceId}) -> Bật lại tự kéo/tự vào.`);
      }
      return;
    }

    if (newState.channelId === null) {
      isInVoice = false;
      const info = activeClients.get(token);
      if (manualVoiceYield) {
        manualVoiceYield = false;
        if (info) info.status = `↩️ Thoát room thủ công -> Kéo lại sau 6s...`;
        console.log(`↩️ [Acc ${idx + 1}] Thoát room thủ công (${oldState.channelId || "unknown"}) -> Tự kéo/vào lại sau 6s.`);
        if (autoRejoin) {
          setTimeout(() => {
            if (isRunning && !voicePaused && !manualVoiceYield && autoRejoin && modeHasVoice(currentMode) && rooms.voiceId) {
              isInVoice = false;
              joinVoice(true);
            }
          }, 6000);
        }
        return;
      }
      if (!autoRejoin) {
        if (info) info.status = "⏹️ Đã rời Voice (Tắt tự động kết nối)";
        console.log(`⏹️ [Acc ${idx + 1}] Rời room và đang tắt Auto-Rejoin.`);
        return;
      }
      if (info) info.status = "⏳ Thoát room -> Tự kết nối lại sau 6s...";
      console.log(`↩️ [Acc ${idx + 1}] Thoát khỏi room (${oldState.channelId || "unknown"}) -> Tự kết nối lại sau 6s.`);
      setTimeout(() => {
        if (isRunning && !voicePaused && !manualVoiceYield && autoRejoin && modeHasVoice(currentMode) && rooms.voiceId) {
          isInVoice = false;
          joinVoice(true);
        }
      }, 6000);
    }
  });

  client.login(token).catch((err) => {
    const inf = activeClients.get(token);
    if (inf) {
      inf.tag = "Token Lỗi";
      inf.status = `❌ Lỗi đăng nhập: ${err.message}`;
    }
    console.log(`❌ [Acc ${idx + 1}] Lỗi đăng nhập token: ${err.message}`);
  });
}

// === UI TEMPLATES ===
function renderLoginGate(notice = "", isErr = false) {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Voice Controller Pro — Đăng Nhập Hệ Thống</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', system-ui, sans-serif; }
  body { min-height: 100vh; background: radial-gradient(circle at top right, #16213e 0%, #0b0e14 55%, #07090d 100%); color: #e2e8f0; display: flex; flex-direction: column; }
  .topbar { display: flex; justify-content: space-between; align-items: center; padding: 14px 28px; border-bottom: 1px solid rgba(255,255,255,0.06); background: rgba(13,17,26,0.85); }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand-icon { width: 34px; height: 34px; border-radius: 9px; background: linear-gradient(135deg, #5865f2, #3b82f6); display: grid; place-items: center; font-weight: 700; color: #fff; }
  .brand-title { font-size: 15px; font-weight: 700; color: #fff; }
  .brand-sub { font-size: 11px; color: #94a3b8; }
  .status-pill { font-size: 12px; padding: 5px 12px; border-radius: 999px; background: rgba(16,185,129,0.12); color: #34d399; border: 1px solid rgba(16,185,129,0.3); }
  .center-wrap { flex: 1; display: grid; place-items: center; padding: 24px; }
  .login-card { width: 100%; max-width: 420px; background: #131722; border: 1px solid rgba(255,255,255,0.08); border-radius: 16px; padding: 30px 26px; box-shadow: 0 24px 60px rgba(0,0,0,0.55); text-align: center; }
  .card-logo { width: 46px; height: 46px; margin: 0 auto 14px; border-radius: 12px; background: rgba(239,68,68,0.15); border: 1px solid rgba(239,68,68,0.35); color: #f87171; display: grid; place-items: center; font-size: 20px; }
  h1 { font-size: 20px; font-weight: 700; color: #fff; margin-bottom: 8px; }
  .desc { font-size: 12.5px; color: #94a3b8; line-height: 1.5; margin-bottom: 18px; }
  .info-box { background: rgba(88,101,242,0.1); border: 1px solid rgba(88,101,242,0.28); border-radius: 10px; padding: 11px 13px; font-size: 12px; color: #cbd5e1; text-align: left; line-height: 1.45; margin-bottom: 18px; }
  .field { text-align: left; margin-bottom: 12px; }
  .field label { display: block; font-size: 12px; color: #94a3b8; margin-bottom: 5px; }
  .field input { width: 100%; padding: 11px 13px; border-radius: 9px; border: 1px solid #283044; background: #0d111a; color: #fff; font-size: 13.5px; outline: none; }
  .field input:focus { border-color: #5865f2; }
  .btn-primary { width: 100%; padding: 11px; border: none; border-radius: 9px; background: #5865f2; color: #fff; font-weight: 600; font-size: 14px; cursor: pointer; margin-top: 4px; transition: 0.15s; }
  .btn-primary:hover { background: #4752c4; }
  .divider { margin: 18px 0 12px; font-size: 11.5px; color: #64748b; display: flex; align-items: center; gap: 10px; }
  .divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: rgba(255,255,255,0.07); }
  .admin-toggle { background: none; border: none; color: #94a3b8; font-size: 12px; cursor: pointer; text-decoration: underline; }
  .notice { margin-bottom: 14px; padding: 9px 12px; border-radius: 8px; font-size: 12.5px; background: ${isErr ? "rgba(239,68,68,0.15)" : "rgba(16,185,129,0.15)"}; color: ${isErr ? "#fca5a5" : "#6ee7b7"}; border: 1px solid ${isErr ? "rgba(239,68,68,0.35)" : "rgba(16,185,129,0.35)"}; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand">
      <div class="brand-icon">V</div>
      <div>
        <div class="brand-title">Voice Controller Pro</div>
        <div class="brand-sub">Hệ thống treo phòng thoại & tin nhắn Discord</div>
      </div>
    </div>
    <div class="status-pill">● Đã kết nối</div>
  </div>
  <div class="center-wrap">
    <div class="login-card">
      <div class="card-logo">🎙️</div>
      <h1>Đăng Nhập Hệ Thống</h1>
      <p class="desc">Đăng nhập bằng <b>ID Người Dùng</b> và <b>Mã PIN</b> được cấp (mặc định <b>5 slot</b> treo Voice & Spam), hoặc mở trực tiếp qua Link gói của bạn.</p>
      ${notice ? `<div class="notice">${escapeHtml(notice)}</div>` : ""}
      <div class="info-box">
        • Mỗi gói mở khóa <b>5 slot</b> treo Voice + tự soạn nội dung tin nhắn gửi riêng.<br>
        • Tự quét tên & ID phòng Voice/Chat theo từng Server và tự vào lại sau 5s khi rời room.
      </div>
      <form method="POST" action="/vcp-login">
        <div class="field">
          <label>ID Người Dùng (Discord ID / User ID)</label>
          <input type="text" name="userId" placeholder="Ví dụ: 1135801953934336026" required>
        </div>
        <div class="field">
          <label>Mã PIN Truy Cập</label>
          <input type="password" name="pin" placeholder="Nhập mã PIN được cấp..." required>
        </div>
        <button type="submit" class="btn-primary">Đăng Nhập Dashboard</button>
      </form>
      <div class="divider">Khu vực quản trị</div>
      <button type="button" class="admin-toggle" onclick="document.getElementById('adminBox').style.display='block'">Quản Trị Viên (Cấp Gói 5 Slot)</button>
      <form id="adminBox" method="POST" action="/vcp-admin-login" style="display:none;margin-top:12px;">
        <div class="field">
          <input type="password" name="adminPass" placeholder="Nhập mật khẩu Admin..." required>
        </div>
        <button type="submit" class="btn-primary" style="background:#334155;">Vào Trang Quản Trị</button>
      </form>
    </div>
  </div>
</body>
</html>`;
}

function buildModeSelectHtml(selectName, currentVal, allowedPerm, extraStyle = "") {
  const perm = normalizeAllowedMode(allowedPerm);
  const cur = enforceModeAgainstPermission(currentVal || perm, perm);
  const choices = [
    { val: "both", label: "Cả 2 (Voice + Chat)" },
    { val: "voice", label: "Chỉ treo Voice" },
    { val: "chat", label: "Chỉ Chat" },
    { val: "none", label: "Tắt cả 2" }
  ].filter((c) => c.val === "none" || perm === "both" || c.val === perm);
  const opts = choices
    .map((c) => `<option value="${c.val}" ${cur === c.val ? "selected" : ""}>${c.label}</option>`)
    .join("");
  return `<select name="${escapeHtml(selectName)}" style="${escapeHtml(extraStyle)}">${opts}</select>`;
}

function buildDailyLimitButtonsHtml(targetInputId) {
  const presets = [
    { val: 0, label: "∞" },
    { val: 50, label: "50" },
    { val: 100, label: "100" },
    { val: 200, label: "200" },
    { val: 500, label: "500" }
  ];
  return presets
    .map(
      (p) =>
        `<button type="button" class="preset-btn" onclick="setDailyMax('${escapeHtml(targetInputId)}', ${p.val})" title="Đặt max ${p.val === 0 ? "không giới hạn" : p.val + " tin/ngày"}">${p.label}</button>`
    )
    .join("");
}

function inferGuildIdFromChannelId(guilds, channelId) {
  if (!channelId) return "";
  for (const g of guilds || []) {
    if ((g.voiceChannels || []).some((c) => c.id === channelId) || (g.textChannels || []).some((c) => c.id === channelId)) {
      return g.id;
    }
  }
  return "";
}

function buildChannelSelectOptions(guilds, channelType, selectedId, filterGuildId = "") {
  const targetGuildId = String(filterGuildId || "").trim();
  let html = `<option value="">-- Chọn ${channelType === "voice" ? "phòng Voice" : "kênh Chat"} theo tên --</option>`;
  for (const g of guilds || []) {
    if (targetGuildId && g.id !== targetGuildId) continue;
    const rawList = channelType === "voice" ? g.voiceChannels : g.textChannels;
    const list = (rawList || []).filter((ch) => !isHiddenOrNoiseChannelName(ch?.name));
    if (!list.length) continue;
    html += `<optgroup label="${escapeHtml(g.name)} (${escapeHtml(g.id)})">`;
    for (const ch of list) {
      const sel = ch.id === selectedId ? "selected" : "";
      html += `<option value="${escapeHtml(ch.id)}" data-guild="${escapeHtml(g.id)}" ${sel}>${escapeHtml(ch.name)} [${escapeHtml(ch.id)}]</option>`;
    }
    html += `</optgroup>`;
  }
  return html;
}

function buildGuildSelectOptions(guilds, selectedGuildId) {
  let html = `<option value="">-- Chọn Server (lọc phòng) --</option>`;
  for (const g of guilds || []) {
    const sel = g.id === selectedGuildId ? "selected" : "";
    html += `<option value="${escapeHtml(g.id)}" ${sel}>${escapeHtml(g.name)} (${escapeHtml(g.id)})</option>`;
  }
  return html;
}

function renderVcpDashboard(session, flash = "", isErr = false) {
  const users = loadUsers();
  const isAdmin = session.role === "admin";
  const currentUser = !isAdmin ? users[session.userId] : null;
  const maxSlots = isAdmin ? 999 : (currentUser?.maxSlots || 5);
  const userAllowedMode = isAdmin ? "both" : getUserAllowedMode(currentUser);
  const userPermLabel = isAdmin ? "Toàn quyền (Admin)" : formatAllowedModeLabel(userAllowedMode);
  const ownedTokens = isAdmin ? Array.from(activeClients.keys()) : (currentUser?.tokens || []);
  const activeOwned = ownedTokens
    .map((t) => ({ token: t, info: activeClients.get(t) }))
    .filter((x) => x.info);

  const todayKey = getVnDateKey();
  const usedSlots = activeOwned.length;
  const totalSentMessages = activeOwned.reduce((sum, x) => sum + (x.info.sentCount || 0), 0);
  const totalTodaySent = activeOwned.reduce(
    (sum, x) => sum + (x.info.dailyDateKey === todayKey ? (x.info.dailySentCount || 0) : 0),
    0
  );
  const expiryText = isAdmin
    ? "Không giới hạn (Admin)"
    : currentUser?.expiresAt
    ? new Date(currentUser.expiresAt).toLocaleDateString("vi-VN")
    : "Vĩnh viễn";

  const userDefaultMessagesRaw = !isAdmin
    ? (Array.isArray(currentUser?.customMessages) && currentUser.customMessages.length
        ? currentUser.customMessages
        : loadGlobalMessages()
      ).join("\n")
    : "";

  const allCatalogGuilds = getAllGuildsCatalog();

  const rowsHtml = activeOwned
    .map(({ token, info }, i) => {
      const shortTok = token.slice(0, 10) + "..." + token.slice(-5);
      const guildPool = info.guildsData && info.guildsData.length ? info.guildsData : allCatalogGuilds;
      const activeServerId =
        info.customServerId ||
        info.detectedServerId ||
        inferGuildIdFromChannelId(guildPool, info.customVoiceId) ||
        inferGuildIdFromChannelId(guildPool, info.customChatId) ||
        "";
      const guildOpts = buildGuildSelectOptions(guildPool, activeServerId);
      const voiceOpts = buildChannelSelectOptions(guildPool, "voice", info.customVoiceId || "", activeServerId);
      const chatOpts = buildChannelSelectOptions(guildPool, "chat", info.customChatId || "", activeServerId);
      const slotMsgText = (Array.isArray(info.slotMessages) ? info.slotMessages : []).join("\n");
      const voiceActive = modeHasVoice(info.mode) && !info.voicePaused;
      const chatActive = modeHasChat(info.mode);
      const slotSent = info.sentCount || 0;
      const slotMaxDaily = Math.max(0, parseInt(info.maxDailyMessages || 0, 10));
      const slotTodaySent = info.dailyDateKey === todayKey ? (info.dailySentCount || 0) : 0;
      const dailyInputId = `slotDailyMax_${i}`;

      return `<tr class="slot-row" data-slot-idx="${i}">
        <td><b>#${i + 1}</b><br><span style="font-size:11px;color:#94a3b8;">${escapeHtml(shortTok)}</span><br><span style="font-size:11px;color:#818cf8;">${(info.guildsData || []).length} SV quét được</span><br><span style="font-size:11px;color:#34d399;font-weight:600;">Đã gửi: ${slotSent} tin</span><br><span style="font-size:11px;color:#fbbf24;">Hôm nay: ${slotTodaySent}/${slotMaxDaily > 0 ? slotMaxDaily : "∞"}</span></td>
        <td><b>${escapeHtml(info.tag || "Đang tải...")}</b><br><span style="font-size:11.5px;color:#38bdf8;">${escapeHtml(info.status || "Sẵn sàng")}</span></td>
        <td>
          <form method="POST" action="/vcp-update-slot" style="display:flex;flex-direction:column;gap:6px;">
            <input type="hidden" name="token" value="${escapeHtml(token)}">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              ${buildModeSelectHtml("mode", info.mode, userAllowedMode, "padding:6px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;")}
              <select name="serverId" class="slot-guild-select" style="max-width:210px;padding:6px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;">${guildOpts}</select>
              <input type="text" name="serverIdManual" class="slot-guild-input" value="${escapeHtml(activeServerId)}" placeholder="Server ID" style="width:135px;padding:6px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;">
              <input type="number" name="chatDelaySec" value="${escapeHtml(info.chatDelaySec || 30)}" min="5" max="3600" title="Giãn cách chat (giây)" style="width:76px;padding:6px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;">
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select name="voicePick" class="slot-voice-select" style="max-width:210px;padding:6px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;">${voiceOpts}</select>
              <input type="text" name="voiceId" class="slot-voice-input" value="${escapeHtml(info.customVoiceId || "")}" placeholder="Voice ID" style="width:135px;padding:6px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;">
              <select name="chatPick" class="slot-chat-select" style="max-width:210px;padding:6px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;">${chatOpts}</select>
              <input type="text" name="chatId" class="slot-chat-input" value="${escapeHtml(info.customChatId || "")}" placeholder="Chat ID" style="width:135px;padding:6px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;">
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;background:#0d111a;padding:5px 8px;border-radius:6px;border:1px solid #222b3e;font-size:12px;">
              <label style="display:flex;align-items:center;gap:5px;cursor:pointer;color:#cbd5e1;">
                <input type="checkbox" name="autoRejoin" value="1" ${info.autoRejoin !== false ? "checked" : ""}> 🔄 Tự động kết nối (6s)
              </label>
              <label style="display:flex;align-items:center;gap:5px;cursor:pointer;color:#cbd5e1;">
                <input type="checkbox" name="autoFollow" value="1" ${info.autoFollow ? "checked" : ""}> 🧲 Tự động kéo (6s)
              </label>
              <input type="text" name="leaderId" value="${escapeHtml(info.leaderId || "")}" placeholder="Leader Discord ID..." style="width:155px;padding:4px 7px;border-radius:5px;background:#131926;color:#fff;border:1px solid #2b354b;font-size:11.5px;">
              <span style="display:inline-flex;align-items:center;gap:4px;color:#fbbf24;font-weight:600;">
                Max/ngày:
                <input id="${dailyInputId}" type="number" name="maxDailyMessages" value="${slotMaxDaily}" min="0" max="100000" title="0 = không giới hạn/ngày" style="width:68px;padding:3px 6px;border-radius:5px;background:#131926;color:#fff;border:1px solid #334155;font-size:11.5px;">
                ${buildDailyLimitButtonsHtml(dailyInputId)}
              </span>
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
              <textarea name="slotMessages" rows="2" placeholder="Tin nhắn riêng cho slot này (mỗi dòng 1 câu, để trống sẽ dùng nội dung chung của ID/Admin)..." style="flex:1;padding:6px 8px;border-radius:6px;background:#0d111a;color:#fff;border:1px solid #2b354b;font-size:12px;">${escapeHtml(slotMsgText)}</textarea>
              <button type="submit" class="btn btn-blue">Lưu Slot</button>
            </div>
          </form>
        </td>
        <td>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <form method="POST" action="/vcp-slot-action" style="margin:0;">
              <input type="hidden" name="token" value="${escapeHtml(token)}">
              <input type="hidden" name="act" value="${voiceActive ? "toggle_voice_off" : "toggle_voice_on"}">
              <button type="submit" class="btn ${voiceActive ? "btn-amber" : "btn-green"}">${voiceActive ? "Tắt Voice" : "Bật Voice"}</button>
            </form>
            <form method="POST" action="/vcp-slot-action" style="margin:0;">
              <input type="hidden" name="token" value="${escapeHtml(token)}">
              <input type="hidden" name="act" value="${chatActive ? "toggle_chat_off" : "toggle_chat_on"}">
              <button type="submit" class="btn ${chatActive ? "btn-amber" : "btn-green"}">${chatActive ? "Tắt Chat" : "Bật Chat"}</button>
            </form>
            <form method="POST" action="/vcp-slot-action" style="margin:0;">
              <input type="hidden" name="token" value="${escapeHtml(token)}">
              <input type="hidden" name="act" value="scan_rooms">
              <button type="submit" class="btn btn-slate" title="Quét lại danh sách phòng trong các Server">Quét SV</button>
            </form>
            <form method="POST" action="/vcp-slot-action" style="margin:0;">
              <input type="hidden" name="token" value="${escapeHtml(token)}">
              <input type="hidden" name="act" value="rejoin_v">
              <button type="submit" class="btn btn-cyan">Vào lại V</button>
            </form>
            <form method="POST" action="/vcp-slot-action" style="margin:0;">
              <input type="hidden" name="token" value="${escapeHtml(token)}">
              <input type="hidden" name="act" value="restart">
              <button type="submit" class="btn btn-slate">Restart</button>
            </form>
            <form method="POST" action="/vcp-slot-action" style="margin:0;" onsubmit="return confirm('Xóa slot này?')">
              <input type="hidden" name="token" value="${escapeHtml(token)}">
              <input type="hidden" name="act" value="delete">
              <button type="submit" class="btn btn-red">Xóa</button>
            </form>
          </div>
        </td>
      </tr>`;
    })
    .join("");

  const adminUsersHtml = isAdmin
    ? Object.values(users)
        .map((u) => {
          const count = (u.tokens || []).filter((t) => activeClients.has(t)).length;
          const exp = u.expiresAt ? new Date(u.expiresAt).toLocaleDateString("vi-VN") : "Vĩnh viễn";
          const magicLink = `/?uid=${encodeURIComponent(u.userId)}&pin=${encodeURIComponent(u.pin)}`;
          return `<tr>
            <td><b>${escapeHtml(u.name || "Khách")}</b><br><span style="font-size:11px;color:#94a3b8;">ID: ${escapeHtml(u.userId)}</span></td>
            <td>PIN: <code>${escapeHtml(u.pin)}</code><br><a href="${magicLink}" target="_blank" style="font-size:11px;color:#38bdf8;">Mở Link Đăng Nhập Nhanh</a></td>
            <td><b>${count} / ${u.maxSlots}</b> slot • <span style="color:#a5b4fc;font-weight:600;">${escapeHtml(formatAllowedModeLabel(getUserAllowedMode(u)))}</span><br><span style="font-size:11px;color:#94a3b8;">HSD: ${exp}</span></td>
            <td>
              <form method="POST" action="/vcp-admin-user-del" style="margin:0;" onsubmit="return confirm('Xóa gói người dùng này?')">
                <input type="hidden" name="userId" value="${escapeHtml(u.userId)}">
                <button type="submit" class="btn btn-red">Xóa gói</button>
              </form>
            </td>
          </tr>`;
        })
        .join("")
    : "";

  const proxiesRaw = isAdmin ? loadProxies().join("\n") : "";
  const messagesRaw = isAdmin ? loadGlobalMessages().join("\n") : "";
  const logsText = escapeHtml(LOG_BUFFER.slice(-50).join("\n") || "Hệ thống đang hoạt động...");

  const addGuildOpts = buildGuildSelectOptions(allCatalogGuilds, "");
  const addVoiceOpts = buildChannelSelectOptions(allCatalogGuilds, "voice", "");
  const addChatOpts = buildChannelSelectOptions(allCatalogGuilds, "chat", "");

  const slotGuildMapPayload = {};
  activeOwned.forEach(({ info }, i) => {
    const pool = info.guildsData && info.guildsData.length ? info.guildsData : allCatalogGuilds;
    slotGuildMapPayload[i] = pool;
  });

  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Voice Controller Pro — Dashboard</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', system-ui, sans-serif; }
  body { background: #0b0e14; color: #e2e8f0; display: flex; min-height: 100vh; }
  .sidebar { width: 235px; background: #10141f; border-right: 1px solid rgba(255,255,255,0.06); padding: 20px 14px; display: flex; flex-direction: column; justify-content: space-between; }
  .logo { display: flex; align-items: center; gap: 10px; padding: 0 8px 18px; border-bottom: 1px solid rgba(255,255,255,0.06); }
  .logo-badge { width: 32px; height: 32px; border-radius: 8px; background: #5865f2; display: grid; place-items: center; font-weight: 700; color: #fff; }
  .nav { margin-top: 16px; display: flex; flex-direction: column; gap: 6px; }
  .nav a { text-decoration: none; color: #94a3b8; padding: 10px 12px; border-radius: 8px; font-size: 13.5px; display: block; }
  .nav a.active, .nav a:hover { background: rgba(88,101,242,0.16); color: #fff; }
  .user-box { background: #151b29; border: 1px solid rgba(255,255,255,0.07); border-radius: 12px; padding: 12px; font-size: 12px; }
  .main { flex: 1; padding: 22px 26px; max-width: 100%; overflow-x: auto; }
  .hero { background: linear-gradient(135deg, #161d2f 0%, #111624 100%); border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 20px; margin-bottom: 18px; }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px; margin-top: 14px; }
  .stat-card { background: #0d111a; border: 1px solid rgba(255,255,255,0.07); border-radius: 10px; padding: 13px 15px; }
  .stat-label { font-size: 11.5px; color: #94a3b8; }
  .stat-val { font-size: 18px; font-weight: 700; color: #fff; margin-top: 4px; }
  .panel { background: #121723; border: 1px solid rgba(255,255,255,0.07); border-radius: 14px; padding: 18px; margin-bottom: 18px; }
  .panel h3 { font-size: 15px; margin-bottom: 12px; color: #fff; }
  .form-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .form-row input, .form-row select, textarea { padding: 9px 11px; border-radius: 8px; border: 1px solid #2b354b; background: #0d111a; color: #fff; font-size: 13px; }
  .btn { padding: 7px 12px; border: none; border-radius: 7px; font-size: 12px; font-weight: 600; cursor: pointer; color: #fff; }
  .preset-btn { padding: 3px 7px; border: 1px solid #334155; border-radius: 5px; background: #1e293b; color: #e2e8f0; font-size: 11px; font-weight: 600; cursor: pointer; }
  .preset-btn:hover { background: #334155; color: #fff; }
  .btn-blue { background: #5865f2; }
  .btn-green { background: #10b981; }
  .btn-amber { background: #d97706; }
  .btn-cyan { background: #0284c7; }
  .btn-slate { background: #334155; }
  .btn-red { background: #dc2626; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
  th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid rgba(255,255,255,0.06); vertical-align: middle; }
  th { color: #94a3b8; font-size: 12px; }
  .flash { padding: 10px 14px; border-radius: 9px; margin-bottom: 14px; font-size: 13px; background: ${isErr ? "rgba(239,68,68,0.16)" : "rgba(16,185,129,0.16)"}; border: 1px solid ${isErr ? "rgba(239,68,68,0.4)" : "rgba(16,185,129,0.4)"}; color: ${isErr ? "#fca5a5" : "#6ee7b7"}; }
  @media (max-width: 820px) { body { flex-direction: column; } .sidebar { width: 100%; } }
</style>
</head>
<body>
  <aside class="sidebar">
    <div>
      <div class="logo">
        <div class="logo-badge">V</div>
        <div>
          <div style="font-weight:700;font-size:14px;">Voice Pro</div>
          <div style="font-size:11px;color:#94a3b8;">V3.0 Multi-Slot</div>
        </div>
      </div>
      <div class="nav">
        <a href="#slots" class="active">🎙️ Treo Voice & Tin Nhắn</a>
        <a href="#add-slot">➕ Thêm Slot Mới</a>
        ${!isAdmin ? '<a href="#user-messages">✍️ Soạn Tin Nhắn Của Tôi</a>' : ""}
        ${isAdmin ? '<a href="#admin-users">👑 Cấp Gói 5 Slot (Admin)</a>' : ""}
        ${isAdmin ? '<a href="#admin-config">⚙️ Kho Proxy & Nội Dung Chat</a>' : ""}
        <a href="#logs">📜 Log Trực Tiếp</a>
      </div>
    </div>
    <div class="user-box">
      <div style="font-weight:700;color:#fff;">${isAdmin ? "Quản Trị Viên" : escapeHtml(currentUser?.name || "Người Dùng")}</div>
      <div style="color:#94a3b8;margin:4px 0 10px;">ID: ${isAdmin ? "ADMIN" : escapeHtml(session.userId)}</div>
      <div style="color:#34d399;margin-bottom:4px;">● Đang dùng: ${usedSlots} / ${maxSlots} slot</div>
      <div style="color:#a5b4fc;margin-bottom:10px;">Quyền gói: <b>${escapeHtml(userPermLabel)}</b></div>
      <form method="POST" action="/vcp-logout">
        <button type="submit" class="btn btn-red" style="width:100%;">Đăng xuất</button>
      </form>
    </div>
  </aside>
  <main class="main">
    ${flash ? `<div class="flash">${escapeHtml(flash)}</div>` : ""}
    <div class="hero">
      <div style="font-size:11px;color:#818cf8;font-weight:700;letter-spacing:0.6px;">VOICE CONTROLLER PRO V3.0</div>
      <h2 style="margin:4px 0 6px;font-size:20px;">Quản lý treo phòng thoại & tin nhắn Discord</h2>
      <p style="font-size:13px;color:#94a3b8;">Người dùng có thể tự soạn nội dung tin nhắn gửi riêng cho từng slot hoặc cho toàn bộ gói của mình, tự quét phòng theo Server và tự vào lại sau 5s khi rời room.</p>
      <div class="stats">
        <div class="stat-card">
          <div class="stat-label">Hạn mức gói hiện tại</div>
          <div class="stat-val">${usedSlots} / ${maxSlots} Slot</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Tổng tin đã spam</div>
          <div class="stat-val" style="color:#34d399;">${totalSentMessages} tin</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Đã gửi hôm nay</div>
          <div class="stat-val" style="color:#fbbf24;">${totalTodaySent} tin</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Server đã quét được</div>
          <div class="stat-val">${allCatalogGuilds.length} Server</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Thời hạn sử dụng</div>
          <div class="stat-val">${expiryText}</div>
        </div>
      </div>
    </div>

    <div class="panel" id="add-slot">
      <h3>➕ Thêm Tài Khoản Vào Slot (${usedSlots}/${maxSlots})</h3>
      <form method="POST" action="/vcp-add-slot" style="display:flex;flex-direction:column;gap:8px;">
        <div class="form-row">
          <input type="text" name="token" placeholder="Dán Token Discord..." required style="flex:2;min-width:210px;">
          ${buildModeSelectHtml("mode", userAllowedMode, userAllowedMode, "")}
          <select id="addGuildSelect" name="serverId" style="max-width:205px;">${addGuildOpts}</select>
          <select id="addVoiceSelect" style="max-width:205px;">${addVoiceOpts}</select>
          <input type="text" id="newVoiceId" name="voiceId" placeholder="Voice ID (hoặc chọn tên)">
          <select id="addChatSelect" style="max-width:205px;">${addChatOpts}</select>
          <input type="text" id="newChatId" name="chatId" placeholder="Chat ID (hoặc chọn tên)">
          <input type="text" name="proxy" placeholder="Proxy riêng (tùy chọn)">
          <input type="number" name="chatDelaySec" value="30" min="5" max="3600" style="width:90px;" title="Giãn cách chat (giây)">
        </div>
        <div class="form-row" style="background:#0d111a;padding:8px 11px;border-radius:8px;border:1px solid #232c40;">
          <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:#cbd5e1;cursor:pointer;">
            <input type="checkbox" name="autoRejoin" value="1" checked> 🔄 <b>Tự động kết nối</b> (tự vào lại sau 6s khi rời Voice)
          </label>
          <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:#cbd5e1;cursor:pointer;margin-left:12px;">
            <input type="checkbox" name="autoFollow" value="1"> 🧲 <b>Tự động kéo</b> (đổi phòng theo Leader sau 6s)
          </label>
          <input type="text" name="leaderId" value="${!isAdmin ? escapeHtml(session.userId) : ""}" placeholder="Discord ID Leader cần kéo theo..." style="width:190px;padding:6px 9px;font-size:12px;">
          <span style="display:inline-flex;align-items:center;gap:4px;font-size:12px;color:#fbbf24;font-weight:600;margin-left:auto;">
            Max tin/ngày:
            <input id="addDailyMax" type="number" name="maxDailyMessages" value="0" min="0" max="100000" title="0 = không giới hạn/ngày" style="width:74px;padding:5px 7px;font-size:12px;">
            ${buildDailyLimitButtonsHtml("addDailyMax")}
          </span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <textarea name="slotMessages" rows="2" placeholder="Tùy chọn: Soạn sẵn tin nhắn riêng cho slot này (mỗi dòng 1 câu, nếu để trống sẽ dùng nội dung tin nhắn của ID bạn)..." style="flex:1;padding:8px 10px;border-radius:8px;border:1px solid #2b354b;background:#0d111a;color:#fff;font-size:12.5px;"></textarea>
          <button type="submit" class="btn btn-blue" style="padding:10px 16px;">Kích Hoạt Slot</button>
        </div>
      </form>
    </div>

    ${
      !isAdmin
        ? `
    <div class="panel" id="user-messages">
      <h3>✍️ Tự Soạn Nội Dung Tin Nhắn Gửi Của Tôi (Mỗi Dòng 1 Câu)</h3>
      <form method="POST" action="/vcp-user-messages" style="display:flex;flex-direction:column;gap:10px;">
        <textarea name="customMessages" rows="4" placeholder="Nhập nội dung tin nhắn bạn muốn gửi ngẫu nhiên, mỗi dòng 1 câu..." style="width:100%;padding:10px;border-radius:8px;border:1px solid #2b354b;background:#0d111a;color:#fff;font-size:13px;">${escapeHtml(userDefaultMessagesRaw)}</textarea>
        <div>
          <button type="submit" class="btn btn-green">Lưu Nội Dung Tin Nhắn Của Tôi</button>
        </div>
      </form>
    </div>`
        : ""
    }

    <div class="panel" id="voice-control">
      <h3>🎛️ Điều Khiển Nhanh Toàn Bộ Slot Voice</h3>
      <form method="POST" action="/vcp-bulk-voice" style="display:flex;flex-direction:column;gap:10px;">
        <div class="form-row">
          <select id="bulkGuildSelect" style="max-width:220px;">${addGuildOpts}</select>
          <select id="bulkVoiceSelect" style="max-width:240px;">${addVoiceOpts}</select>
          <input type="text" id="bulkVoiceId" name="voiceId" placeholder="Hoặc dán ID phòng Voice chung...">
          <input type="text" name="leaderId" value="${!isAdmin ? escapeHtml(session.userId) : ""}" placeholder="Discord ID Leader (cho Tự động kéo)..." style="width:220px;">
          <label style="display:flex;align-items:center;gap:5px;font-size:12.5px;color:#cbd5e1;cursor:pointer;">
            <input type="checkbox" name="autoRejoin" value="1" checked> 🔄 Tự động kết nối (6s)
          </label>
          <label style="display:flex;align-items:center;gap:5px;font-size:12.5px;color:#cbd5e1;cursor:pointer;">
            <input type="checkbox" name="autoFollow" value="1"> 🧲 Tự động kéo (6s)
          </label>
        </div>
        <div class="form-row">
          <button type="submit" name="bulkAct" value="join_all" class="btn btn-blue">▶ Vào Phòng Voice Tất Cả</button>
          <button type="submit" name="bulkAct" value="disconnect_all" class="btn btn-red">⏻ Ngắt Kết Nối Tất Cả</button>
          <button type="submit" name="bulkAct" value="apply_toggles" class="btn btn-slate">💾 Áp Dụng Tùy Chọn Cho Tất Cả Slot</button>
        </div>
      </form>
    </div>

    <div class="panel" id="slots">
      <h3>🎙️ Danh Sách Slot Đang Chạy (Tự Chọn Tên Phòng & Sửa Tin Nhắn Từng Slot)</h3>
      <table>
        <thead>
          <tr>
            <th>Slot</th>
            <th>Tài Khoản & Trạng Thái</th>
            <th>Chọn Server, Tên Phòng & Nội Dung Gửi</th>
            <th>Điều Khiển Nhanh</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || '<tr><td colspan="4" style="color:#94a3b8;text-align:center;padding:18px;">Chưa có slot nào đang chạy. Hãy thêm token ở khung phía trên.</td></tr>'}
        </tbody>
      </table>
    </div>

    ${
      isAdmin
        ? `
    <div class="panel" id="admin-users">
      <h3>👑 Cấp & Quản Lý Gói Người Dùng (Mặc định 5 Slot)</h3>
      <form method="POST" action="/vcp-admin-user-save" class="form-row" style="margin-bottom:14px;">
        <input type="text" name="userId" placeholder="User ID khách hàng..." required>
        <input type="text" name="name" placeholder="Tên hiển thị (VD: chunglebao)" required>
        <input type="text" name="pin" placeholder="Mã PIN (VD: 686868)" required>
        <input type="number" name="maxSlots" value="5" min="1" max="50" style="width:95px;" title="Số slot">
        <input type="number" name="days" value="30" min="1" max="3650" style="width:95px;" title="Số ngày">
        <select name="allowedMode" title="Quyền được cấp cho gói">
          <option value="both">Cả 2 (Voice + Chat)</option>
          <option value="voice">Chỉ treo Voice</option>
          <option value="chat">Chỉ Chat</option>
        </select>
        <button type="submit" id="savePkgBtn" class="btn btn-green" onclick="this.textContent='Đang lưu...';this.style.opacity='0.75';">Cấp / Cập Nhật Gói</button>
      </form>
      <table>
        <thead>
          <tr>
            <th>Khách Hàng & User ID</th>
            <th>Mã PIN & Link Vào Nhanh</th>
            <th>Slot & Thời Hạn</th>
            <th>Thao Tác</th>
          </tr>
        </thead>
        <tbody>${adminUsersHtml}</tbody>
      </table>
    </div>

    <div class="panel" id="admin-config">
      <h3>⚙️ Kho Proxy & Nội Dung Spam Chung</h3>
      <form method="POST" action="/vcp-admin-config" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">
        <div>
          <div style="font-size:12px;color:#94a3b8;margin-bottom:6px;">Danh sách Proxy (mỗi dòng 1 proxy ip:port hoặc ip:port:user:pass)</div>
          <textarea name="proxies" rows="5" style="width:100%;">${escapeHtml(proxiesRaw)}</textarea>
        </div>
        <div>
          <div style="font-size:12px;color:#94a3b8;margin-bottom:6px;">Nội dung tin nhắn spam mặc định chung (mỗi dòng 1 câu)</div>
          <textarea name="messages" rows="5" style="width:100%;">${escapeHtml(messagesRaw)}</textarea>
        </div>
        <div style="grid-column:1/-1;">
          <button type="submit" class="btn btn-blue">Lưu Proxy & Nội Dung Chat</button>
        </div>
      </form>
    </div>`
        : ""
    }

    <div class="panel" id="logs">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;">📜 Log Hệ Thống Trực Tiếp</h3>
        <button type="button" class="btn btn-cyan" onclick="location.reload()">Làm mới</button>
      </div>
      <pre style="background:#0d111a;border:1px solid #283044;border-radius:9px;padding:12px;max-height:200px;overflow-y:auto;font-size:12px;line-height:1.45;color:#cbd5e1;">${logsText}</pre>
    </div>
  </main>
  <script>
    window.setDailyMax = function(inputId, val) {
      const el = document.getElementById(inputId);
      if (el) {
        el.value = String(val);
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    };

    (function() {
      const ALL_GUILDS = ${JSON.stringify(allCatalogGuilds)};
      const SLOT_GUILDS = ${JSON.stringify(slotGuildMapPayload)};

      function isHiddenOrNoiseChannelName(name) {
        const clean = String(name || "").trim();
        if (!clean) return true;
        if (/^_{2,}\\s*hidden\\s*_{2,}$/i.test(clean)) return true;
        if (clean.toLowerCase().includes("__hidden__")) return true;
        return false;
      }

      function buildChannelOptionsHtml(guilds, type, selectedId, filterGuildId) {
        const gid = String(filterGuildId || "").trim();
        const labelType = type === "voice" ? "phòng Voice" : "kênh Chat";
        let html = '<option value="">-- Chọn ' + labelType + ' theo tên --</option>';
        for (const g of (guilds || [])) {
          if (gid && g.id !== gid) continue;
          const rawList = type === "voice" ? (g.voiceChannels || []) : (g.textChannels || []);
          const list = rawList.filter((ch) => !isHiddenOrNoiseChannelName(ch && ch.name));
          if (!list.length) continue;
          html += '<optgroup label="' + g.name.replace(/"/g, "&quot;") + ' (' + g.id + ')">';
          for (const ch of list) {
            const sel = ch.id === selectedId ? " selected" : "";
            html += '<option value="' + ch.id + '" data-guild="' + g.id + '"' + sel + '>' + ch.name.replace(/</g, "&lt;") + ' [' + ch.id + ']</option>';
          }
          html += "</optgroup>";
        }
        return html;
      }

      function bindGuildFilterGroup(guildSelect, guildInput, voiceSelect, voiceInput, chatSelect, chatInput, guildsPool) {
        function syncChannelLists(preferredGuildId) {
          const gid = String(
            (preferredGuildId !== undefined ? preferredGuildId : (guildInput ? guildInput.value : (guildSelect ? guildSelect.value : ""))) || ""
          ).trim();
          if (guildSelect) guildSelect.value = gid;
          if (guildInput && guildInput.value.trim() !== gid) guildInput.value = gid;

          if (voiceSelect) {
            const curV = voiceInput ? voiceInput.value.trim() : voiceSelect.value;
            voiceSelect.innerHTML = buildChannelOptionsHtml(guildsPool, "voice", curV, gid);
            if (curV && Array.from(voiceSelect.options).some((o) => o.value === curV)) {
              voiceSelect.value = curV;
            }
          }
          if (chatSelect) {
            const curC = chatInput ? chatInput.value.trim() : chatSelect.value;
            chatSelect.innerHTML = buildChannelOptionsHtml(guildsPool, "chat", curC, gid);
            if (curC && Array.from(chatSelect.options).some((o) => o.value === curC)) {
              chatSelect.value = curC;
            }
          }
        }

        if (guildSelect) {
          guildSelect.addEventListener("change", () => syncChannelLists(guildSelect.value));
        }
        if (guildInput) {
          guildInput.addEventListener("input", () => syncChannelLists(guildInput.value));
          guildInput.addEventListener("change", () => syncChannelLists(guildInput.value));
        }
        if (voiceSelect && voiceInput) {
          voiceSelect.addEventListener("change", () => {
            voiceInput.value = voiceSelect.value;
            const opt = voiceSelect.options[voiceSelect.selectedIndex];
            const optGid = opt ? opt.getAttribute("data-guild") : "";
            if (optGid && !(guildInput && guildInput.value.trim())) {
              syncChannelLists(optGid);
            }
          });
        }
        if (chatSelect && chatInput) {
          chatSelect.addEventListener("change", () => {
            chatInput.value = chatSelect.value;
            const opt = chatSelect.options[chatSelect.selectedIndex];
            const optGid = opt ? opt.getAttribute("data-guild") : "";
            if (optGid && !(guildInput && guildInput.value.trim())) {
              syncChannelLists(optGid);
            }
          });
        }

        syncChannelLists(guildInput ? guildInput.value : (guildSelect ? guildSelect.value : ""));
      }

      bindGuildFilterGroup(
        document.getElementById("addGuildSelect"),
        null,
        document.getElementById("addVoiceSelect"),
        document.getElementById("newVoiceId"),
        document.getElementById("addChatSelect"),
        document.getElementById("newChatId"),
        ALL_GUILDS
      );

      bindGuildFilterGroup(
        document.getElementById("bulkGuildSelect"),
        null,
        document.getElementById("bulkVoiceSelect"),
        document.getElementById("bulkVoiceId"),
        null,
        null,
        ALL_GUILDS
      );

      document.querySelectorAll("tr.slot-row").forEach((row) => {
        const idx = row.getAttribute("data-slot-idx");
        const pool = SLOT_GUILDS[idx] || ALL_GUILDS;
        bindGuildFilterGroup(
          row.querySelector(".slot-guild-select"),
          row.querySelector(".slot-guild-input"),
          row.querySelector(".slot-voice-select"),
          row.querySelector(".slot-voice-input"),
          row.querySelector(".slot-chat-select"),
          row.querySelector(".slot-chat-input"),
          pool
        );
      });
    })();
  </script>
</body>
</html>`;
}

// === HTTP SERVER ===
ensureFiles();

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = parsedUrl.pathname;

  if (req.method === "GET" && pathname === "/" && parsedUrl.searchParams.get("uid") && parsedUrl.searchParams.get("pin")) {
    const uid = parsedUrl.searchParams.get("uid").trim();
    const pin = parsedUrl.searchParams.get("pin").trim();
    const users = loadUsers();
    const u = users[uid];
    if (u && u.pin === pin) {
      if (u.expiresAt && u.expiresAt < Date.now()) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderLoginGate("❌ Gói của ID này đã hết hạn, vui lòng liên hệ Admin!", true));
        return;
      }
      createSession(res, { role: "user", userId: uid });
      res.writeHead(302, { Location: "/" });
      res.end();
      return;
    }
  }

  if (req.method === "GET" && pathname === "/") {
    const sess = getSession(req);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(sess ? renderVcpDashboard(sess) : renderLoginGate());
    return;
  }

  if (req.method === "POST" && pathname === "/vcp-login") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const params = new URLSearchParams(body);
      const uid = (params.get("userId") || "").trim();
      const pin = (params.get("pin") || "").trim();
      const users = loadUsers();
      const u = users[uid];
      if (!u || u.pin !== pin) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderLoginGate("❌ Sai ID Người Dùng hoặc Mã PIN!", true));
        return;
      }
      if (u.expiresAt && u.expiresAt < Date.now()) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderLoginGate("❌ Gói của bạn đã hết hạn!", true));
        return;
      }
      createSession(res, { role: "user", userId: uid });
      res.writeHead(302, { Location: "/" });
      res.end();
    });
    return;
  }

  if (req.method === "POST" && pathname === "/vcp-admin-login") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const params = new URLSearchParams(body);
      const adminPass = (params.get("adminPass") || "").trim();
      if (adminPass !== ADMIN_PASS) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderLoginGate("❌ Mật khẩu Admin không chính xác!", true));
        return;
      }
      createSession(res, { role: "admin", userId: "ADMIN" });
      res.writeHead(302, { Location: "/" });
      res.end();
    });
    return;
  }

  if (req.method === "POST" && pathname === "/vcp-logout") {
    clearSession(req, res);
    res.writeHead(302, { Location: "/" });
    res.end();
    return;
  }

  if (req.method === "POST" && pathname.startsWith("/vcp-")) {
    const sess = getSession(req);
    if (!sess) {
      res.writeHead(302, { Location: "/" });
      res.end();
      return;
    }

    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const params = new URLSearchParams(body);
      const users = loadUsers();

      if (pathname === "/vcp-user-messages" && sess.role === "user") {
        const lines = parseLines(params.get("customMessages") || "");
        if (!users[sess.userId]) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "❌ Không tìm thấy tài khoản người dùng!", true));
          return;
        }
        users[sess.userId].customMessages = lines;
        saveUsers(users);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderVcpDashboard(sess, `✅ Đã lưu ${lines.length} dòng nội dung tin nhắn của bạn!`));
        return;
      }

      if (pathname === "/vcp-admin-user-save" && sess.role === "admin") {
        const t0 = Date.now();
        const uid = (params.get("userId") || "").trim();
        const name = (params.get("name") || "Khách").trim();
        const pin = (params.get("pin") || "123456").trim();
        const maxSlots = Math.max(1, parseInt(params.get("maxSlots") || "5", 10));
        const days = Math.max(1, parseInt(params.get("days") || "30", 10));
        const allowedMode = normalizeAllowedMode(params.get("allowedMode") || users[uid]?.allowedMode || "both");
        const prevTokens = users[uid]?.tokens || [];
        const prevMsgs = users[uid]?.customMessages || ["Hello mọi người!", "Chúc cả nhà vui vẻ nhé!"];
        users[uid] = {
          userId: uid,
          name,
          pin,
          maxSlots,
          allowedMode,
          planName: `${formatAllowedModeLabel(allowedMode)} (${maxSlots} Slot)`,
          expiresAt: Date.now() + days * 24 * 60 * 60 * 1000,
          tokens: prevTokens,
          customMessages: prevMsgs
        };
        enqueueSaveUsers(users).then(() => {
          const saveMs = Date.now() - t0;
          const tRender = Date.now();
          const html = renderVcpDashboard(sess, `✅ Đã cấp/cập nhật gói ${maxSlots} slot cho ID ${uid} (lưu ${saveMs}ms)!`);
          const renderMs = Date.now() - tRender;
          console.log(`⚡ [Admin Save User ${uid}] save=${saveMs}ms, render=${renderMs}ms, total=${Date.now() - t0}ms`);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(html);
        });
        return;
      }

      if (pathname === "/vcp-admin-user-del" && sess.role === "admin") {
        const uid = (params.get("userId") || "").trim();
        if (users[uid]) {
          (users[uid].tokens || []).forEach((t) => {
            const inf = activeClients.get(t);
            if (inf && typeof inf.stop === "function") inf.stop(true);
          });
          delete users[uid];
          saveUsers(users);
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderVcpDashboard(sess, `🗑️ Đã xóa gói của ID ${uid}.`));
        return;
      }

      if (pathname === "/vcp-admin-config" && sess.role === "admin") {
        fs.writeFileSync(PROXIES_FILE, (params.get("proxies") || "").trim(), "utf8");
        fs.writeFileSync(MESSAGES_FILE, (params.get("messages") || "").trim(), "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderVcpDashboard(sess, "✅ Đã lưu danh sách Proxy và nội dung tin nhắn!"));
        return;
      }

      if (pathname === "/vcp-add-slot") {
        const token = (params.get("token") || "").trim();
        const userPerm = sess.role === "user" ? getUserAllowedMode(users[sess.userId]) : "both";
        const mode = enforceModeAgainstPermission(params.get("mode") || userPerm, userPerm);
        const serverId = (params.get("serverId") || "").trim();
        const voiceId = (params.get("voiceId") || "").trim();
        const chatId = (params.get("chatId") || "").trim();
        const chatDelaySec = Math.max(5, parseInt(params.get("chatDelaySec") || "30", 10));
        const maxDailyMessages = Math.max(0, parseInt(params.get("maxDailyMessages") || "0", 10));
        const slotMessages = parseLines(params.get("slotMessages") || "");
        const autoRejoin = params.get("autoRejoin") === "1";
        const autoFollow = params.get("autoFollow") === "1";
        const leaderId = (params.get("leaderId") || (sess.role === "user" ? sess.userId : "")).trim();
        let proxy = (params.get("proxy") || "").trim();

        if (sess.role === "user") {
          const u = users[sess.userId];
          const activeCount = (u?.tokens || []).filter((t) => activeClients.has(t)).length;
          const limit = u?.maxSlots || 5;
          if (activeCount >= limit) {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(renderVcpDashboard(sess, `❌ Bạn đã dùng tối đa ${limit}/${limit} slot của gói!`, true));
            return;
          }
        }

        if (activeClients.has(token)) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "⚠️ Token này đã tồn tại trên hệ thống!", true));
          return;
        }

        if (!proxy) {
          const pool = loadProxies();
          const usedProxies = new Set(Array.from(activeClients.values()).map((c) => c.proxy).filter(Boolean));
          const freeProxy = pool.find((p) => !usedProxies.has(p));
          if (freeProxy) proxy = freeProxy;
        }

        if (sess.role === "user") bindTokenToUser(sess.userId, token);
        const ownerTag = sess.role === "admin" ? "admin" : `user:${sess.userId}`;
        const nextIdx = activeClients.size;
        scheduleLogin(() =>
          startBot(
            token,
            mode,
            serverId,
            voiceId,
            chatId,
            ownerTag,
            proxy,
            nextIdx,
            chatDelaySec,
            slotMessages,
            { autoRejoin, autoFollow, leaderId },
            0,
            { maxDailyMessages, dailySentCount: 0, dailyDateKey: getVnDateKey() }
          )
        );

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderVcpDashboard(sess, "✅ Đã thêm tài khoản vào slot và xếp hàng khởi chạy!"));
        return;
      }

      if (pathname === "/vcp-update-slot") {
        const token = (params.get("token") || "").trim();
        const info = activeClients.get(token);
        if (!info) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "❌ Không tìm thấy slot!", true));
          return;
        }
        if (sess.role === "user" && !getUserOwnedTokens(sess.userId).includes(token)) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "❌ Bạn không có quyền sửa slot này!", true));
          return;
        }
        const userPerm = sess.role === "user" ? getUserAllowedMode(users[sess.userId]) : "both";
        const mode = enforceModeAgainstPermission(params.get("mode") || info.mode || userPerm, userPerm);
        const serverId = ((params.get("serverIdManual") || params.get("serverId")) || "").trim();
        const voiceId = (params.get("voiceId") || "").trim();
        const chatId = (params.get("chatId") || "").trim();
        const delay = Math.max(5, parseInt(params.get("chatDelaySec") || info.chatDelaySec || "30", 10));
        const maxDailyMessages = Math.max(0, parseInt(params.get("maxDailyMessages") ?? info.maxDailyMessages ?? 0, 10));
        const todayKey = getVnDateKey();
        const dailySentCount = info.dailyDateKey === todayKey ? (info.dailySentCount || 0) : 0;
        const slotMessages = parseLines(params.get("slotMessages") || "");
        const autoRejoin = params.get("autoRejoin") === "1";
        const autoFollow = params.get("autoFollow") === "1";
        const leaderId = (params.get("leaderId") || "").trim();
        const owner = info.owner;
        const proxy = info.proxy;
        const idx = info.index;
        const prevSent = info.sentCount || 0;
        info.stop(true);
        scheduleLogin(() =>
          startBot(
            token,
            mode,
            serverId,
            voiceId,
            chatId,
            owner,
            proxy,
            idx,
            delay,
            slotMessages,
            { autoRejoin, autoFollow, leaderId },
            prevSent,
            { maxDailyMessages, dailySentCount, dailyDateKey: todayKey }
          )
        );
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderVcpDashboard(sess, "✅ Đã cập nhật cấu hình phòng, giới hạn ngày & nội dung tin nhắn cho slot!"));
        return;
      }

      if (pathname === "/vcp-bulk-voice") {
        const bulkAct = (params.get("bulkAct") || "apply_toggles").trim();
        const newVoiceId = (params.get("voiceId") || "").trim();
        const autoRejoin = params.get("autoRejoin") === "1";
        const autoFollow = params.get("autoFollow") === "1";
        const leaderId = (params.get("leaderId") || (sess.role === "user" ? sess.userId : "")).trim();
        const targetTokens = sess.role === "admin" ? Array.from(activeClients.keys()) : getUserOwnedTokens(sess.userId);
        let affected = 0;

        for (const tok of targetTokens) {
          const inf = activeClients.get(tok);
          if (!inf) continue;
          affected++;

          if (bulkAct === "disconnect_all") {
            if (inf.setVoiceOptions) inf.setVoiceOptions({ autoRejoin: false, autoFollow, leaderId });
            if (inf.setVoicePaused) inf.setVoicePaused(true);
            continue;
          }

          if (bulkAct === "join_all") {
            const targetV = newVoiceId || inf.customVoiceId || "";
            if (newVoiceId && newVoiceId !== inf.customVoiceId) {
              const cfg = {
                mode: inf.mode,
                serverId: inf.customServerId,
                voiceId: targetV,
                chatId: inf.customChatId,
                owner: inf.owner,
                proxy: inf.proxy,
                idx: inf.index,
                delay: inf.chatDelaySec,
                slotMessages: inf.slotMessages || [],
                sentCount: inf.sentCount || 0,
                dailyCfg: {
                  maxDailyMessages: inf.maxDailyMessages || 0,
                  dailySentCount: inf.dailySentCount || 0,
                  dailyDateKey: inf.dailyDateKey || getVnDateKey()
                }
              };
              inf.stop(true);
              scheduleLogin(() =>
                startBot(tok, cfg.mode, cfg.serverId, cfg.voiceId, cfg.chatId, cfg.owner, cfg.proxy, cfg.idx, cfg.delay, cfg.slotMessages, { autoRejoin, autoFollow, leaderId }, cfg.sentCount, cfg.dailyCfg)
              );
            } else {
              if (inf.setVoiceOptions) inf.setVoiceOptions({ autoRejoin, autoFollow, leaderId });
              if (inf.forceRejoinVoice) inf.forceRejoinVoice();
            }
            continue;
          }

          // apply_toggles
          if (inf.setVoiceOptions) inf.setVoiceOptions({ autoRejoin, autoFollow, leaderId });
        }

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderVcpDashboard(sess, `✅ Đã áp dụng điều khiển Voice cho ${affected} slot!`));
        return;
      }

      if (pathname === "/vcp-slot-action") {
        const token = (params.get("token") || "").trim();
        const act = (params.get("act") || "").trim();
        const info = activeClients.get(token);
        if (!info) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "❌ Không tìm thấy slot!", true));
          return;
        }
        if (sess.role === "user" && !getUserOwnedTokens(sess.userId).includes(token)) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "❌ Bạn không có quyền thao tác trên slot này!", true));
          return;
        }
        if (act === "toggle_voice_off") {
          const nextM = modeHasChat(info.mode) ? "chat" : "none";
          if (info.applyLiveMode) info.applyLiveMode(nextM);
          if (info.setVoicePaused) info.setVoicePaused(true);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "🔇 Đã tắt Voice cho slot!"));
          return;
        }
        if (act === "toggle_voice_on") {
          const userPerm = sess.role === "user" ? getUserAllowedMode(users[sess.userId]) : "both";
          if (userPerm === "chat") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(renderVcpDashboard(sess, "❌ Gói của bạn chỉ cho phép bật Chat!", true));
            return;
          }
          const nextM = modeHasChat(info.mode) ? "both" : "voice";
          if (info.setVoicePaused) info.setVoicePaused(false);
          if (info.applyLiveMode) info.applyLiveMode(nextM);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "🔊 Đã bật Voice cho slot!"));
          return;
        }
        if (act === "toggle_chat_off") {
          const nextM = modeHasVoice(info.mode) ? "voice" : "none";
          if (info.applyLiveMode) info.applyLiveMode(nextM);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "🔕 Đã tắt Chat cho slot!"));
          return;
        }
        if (act === "toggle_chat_on") {
          const userPerm = sess.role === "user" ? getUserAllowedMode(users[sess.userId]) : "both";
          if (userPerm === "voice") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(renderVcpDashboard(sess, "❌ Gói của bạn chỉ cho phép bật Voice!", true));
            return;
          }
          const nextM = modeHasVoice(info.mode) ? "both" : "chat";
          if (info.applyLiveMode) info.applyLiveMode(nextM);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "💬 Đã bật Chat cho slot!"));
          return;
        }
        if (act === "scan_rooms" && info.refreshGuildCache) {
          info.refreshGuildCache();
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(renderVcpDashboard(sess, "🔄 Đã quét lại danh sách Server & tên phòng của tài khoản!"));
          return;
        }
        if (act === "pause_v" && info.setVoicePaused) info.setVoicePaused(true);
        if (act === "resume_v" && info.setVoicePaused) info.setVoicePaused(false);
        if (act === "rejoin_v" && info.forceRejoinVoice) info.forceRejoinVoice();
        if (act === "restart") {
          const cfg = {
            mode: info.mode,
            serverId: info.customServerId,
            voiceId: info.customVoiceId,
            chatId: info.customChatId,
            owner: info.owner,
            proxy: info.proxy,
            idx: info.index,
            delay: info.chatDelaySec,
            slotMessages: info.slotMessages || [],
            sentCount: info.sentCount || 0,
            dailyCfg: {
              maxDailyMessages: info.maxDailyMessages || 0,
              dailySentCount: info.dailySentCount || 0,
              dailyDateKey: info.dailyDateKey || getVnDateKey()
            },
            voiceOpts: {
              autoRejoin: info.autoRejoin !== false,
              autoFollow: Boolean(info.autoFollow),
              leaderId: info.leaderId || ""
            }
          };
          info.stop(true);
          scheduleLogin(() =>
            startBot(token, cfg.mode, cfg.serverId, cfg.voiceId, cfg.chatId, cfg.owner, cfg.proxy, cfg.idx, cfg.delay, cfg.slotMessages, cfg.voiceOpts, cfg.sentCount, cfg.dailyCfg)
          );
        }
        if (act === "delete") {
          info.stop(true);
          unbindTokenFromAllUsers(token);
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderVcpDashboard(sess, "✅ Đã thực thi thao tác trên slot!"));
        return;
      }
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("404 Not Found");
});

// === AUTO-RESUME SAVED SLOTS ===
const savedSlots = loadSavedSlots();
const _usersAtBoot = loadUsers();
savedSlots.forEach((s, i) => {
  if (s && s.token) {
    let effectiveMode = normalizeAllowedMode(s.mode || "both");
    if (s.owner && String(s.owner).startsWith("user:")) {
      const uid = String(s.owner).slice(5);
      if (_usersAtBoot[uid]) {
        effectiveMode = enforceModeAgainstPermission(effectiveMode, getUserAllowedMode(_usersAtBoot[uid]));
      }
    }
    scheduleLogin(() =>
      startBot(
        s.token,
        effectiveMode,
        s.serverId,
        s.voiceId,
        s.chatId,
        s.owner,
        s.proxy,
        i,
        s.chatDelaySec || 30,
        s.slotMessages || [],
        {
          autoRejoin: s.autoRejoin !== false,
          autoFollow: Boolean(s.autoFollow),
          leaderId: s.leaderId || ""
        },
        s.sentCount || 0,
        {
          maxDailyMessages: s.maxDailyMessages || 0,
          dailySentCount: s.dailySentCount || 0,
          dailyDateKey: s.dailyDateKey || getVnDateKey()
        }
      )
    );
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🌐 Voice Controller Pro đang chạy tại: http://0.0.0.0:${PORT}`);
});