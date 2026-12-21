import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  makeCacheableSignalKeyStore
} from "@whiskeysockets/baileys";
import express from "express";
import pino from "pino";
import axios from "axios";
import QRCode from "qrcode";
import { evaluate } from "mathjs";
import NodeCache from "node-cache";
import { Sticker, StickerTypes } from "wa-sticker-formatter";
import config from "./config.js";

const app = express();
const PORT = process.env.PORT || 3000;
const msgRetryCounterCache = new NodeCache({ stdTTL: 300, checkperiod: 60 });
const startTime = Date.now();

let botSettings = {
  mode: config.mode,
  groupReply: config.groupReply
};

let latestQR = null;
let connectionStatus = "Inaanzisha...";

app.get("/", (req, res) => {
  res.send(`
    <html>
      <head><title>${config.botName}</title></head>
      <body style="font-family:sans-serif;text-align:center;padding:40px;background:#111;color:#fff;">
        <h2>👑 ${config.botName}</h2>
        <p>Status: <b>${connectionStatus}</b></p>
        ${latestQR ? `<p>Scan QR Code hii kwenye WhatsApp > Linked Devices:</p><img src="${latestQR}" style="border-radius:10px;"/>` : "<p>Bot imeunganishwa au inasubiri pairing code kwenye logs.</p>"}
      </body>
    </html>
  `);
});

app.get("/health", (req, res) => res.status(200).json({ status: "OK", uptime: process.uptime() }));

function formatUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${d}d ${h}h ${m}m ${sec}s`;
}

function getEatTime() {
  return new Date().toLocaleString("en-GB", {
    timeZone: config.timezone,
    dateStyle: "full",
    timeStyle: "medium"
  });
}

function formatBox(colorEmoji, title, subtitle, lines) {
  const body = lines.map((l) => `│ ${l}`).join("\n");
  return `${colorEmoji} *${title}*\n_${subtitle}_\n────────────────────\n╭───────────────\n${body}\n╰───────────────\n\n${config.footer}`;
}
const validCommands = new Set([
  "menu", "help",
  "ping", "alive", "uptime", "time", "owner", "status",
  "groupinfo", "admins", "members", "poll",
  "calc", "translate", "qr", "short", "pp", "sticker",
  "settings", "privacy", "restart"
]);
async function deleteCommand(sock, msg) {
  try {
    await sock.sendMessage(msg.key.remoteJid, {
      delete: msg.key
    });
  } catch (err) {
    console.error("Delete error:", err.message);
  }
}
async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState("./auth_info");
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" }))
    },
    msgRetryCounterCache,
    browser: ["OMYRAJ BOT", "Chrome", "120.0.0"],
    syncFullHistory: false
  });

  if (!sock.authState.creds.registered && process.env.PAIRING_NUMBER) {
    setTimeout(async () => {
      try {
        const cleanNum = process.env.PAIRING_NUMBER.replace(/[^0-9]/g, "");
        const code = await sock.requestPairingCode(cleanNum);
        console.log(`\n🔑 PAIRING CODE YAKO: ${code}\n`);
      } catch (err) {
        console.error("Pairing code error:", err.message);
      }
    }, 4000);
  }

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      latestQR = await QRCode.toDataURL(qr);
      connectionStatus = "Inasubiri QR Scan (Fungua link ya web ku-scan)";
    }
    if (connection === "open") {
      latestQR = null;
      connectionStatus = "ONLINE (Connected)";
      console.log(`✅ ${config.botName} iko ONLINE!`);
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      connectionStatus = `Imekatika (${code || "Unknown"}) - Inajiunganisha...`;
      if (code !== DisconnectReason.loggedOut) {
        setTimeout(() => startBot(), 5000);
      } else {
        console.log("❌ Logged out. Futa folda la auth_info na uunganishe upya.");
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    const msg = messages[0];
    if (!msg?.message || msg.key.remoteJid === "status@broadcast") return;

    const from = msg.key.remoteJid;
    const isGroup = from.endsWith("@g.us");
    const sender = isGroup ? msg.key.participant : from;
    const senderNum = (sender || "").split("@")[0].split(":")[0];
    const isOwner = msg.key.fromMe || senderNum === config.ownerNumber;

    const mtype = Object.keys(msg.message)[0];
    const body =
      mtype === "conversation"
        ? msg.message.conversation
        : mtype === "extendedTextMessage"
        ? msg.message.extendedTextMessage?.text
        : mtype === "imageMessage"
        ? msg.message.imageMessage?.caption
        : mtype === "videoMessage"
        ? msg.message.videoMessage?.caption
        : "";

    if (!body || !body.startsWith(config.prefix)) return;
    if (botSettings.mode === "private" && !isOwner) return;

    const rawArgs = body.slice(config.prefix.length).trim().split(/\s+/);
    const cmd = rawArgs[0].toLowerCase();
    if (!validCommands.has(cmd)) return;
await deleteCommand(sock, msg);
    let args = rawArgs.slice(1);

    const hasHereFlag = args[args.length - 1]?.toLowerCase() === "here";
    if (hasHereFlag) args.pop();
    const text = args.join(" ");

    const replyTarget = isGroup && botSettings.groupReply === "dm" && !hasHereFlag ? sender : from;
    const sendReply = async (content) => {
      const payload = typeof content === "string" ? { text: content } : content;
      await sock.sendMessage(replyTarget, payload, { quoted: replyTarget === from ? msg : undefined });
    };

    try {
      if (cmd === "menu" || cmd === "help") {
        const sub = args[0];
        if (cmd === "help") {
          return sendReply(
            formatBox("ℹ️", "HELP GUIDE", "ALL COMMANDS", [
              "*LIST*",
              "• `.ping` `.alive` `.uptime` `.time` `.owner` `.status`",
              "• `.groupinfo` `.admins` `.members` `.poll`",
              "• `.calc` `.translate` `.qr` `.sticker` `.short` `.pp`",
              "• `.settings` `.privacy` `.restart`"
            ])
          );
        }
        if (sub === "1") {
          return sendReply(
            formatBox("🟢", "GENERAL COMMANDS", "SYSTEM & STATUS", [
              "• `.ping` – Kasi ya bot",
              "• `.alive` – Angalia kama ipo online",
              "• `.uptime` – Muda iliyokaa hewani",
              "• `.time` – Saa na tarehe (EAT)",
              "• `.owner` – Taarifa za mmiliki",
              "• `.status` – Hali ya mfumo",
              "",
              "*Back:* `.menu 0`"
            ])
          );
        }
        if (sub === "2") {
          return sendReply(
            formatBox("🔵", "GROUP COMMANDS", 'TUMIA "here" KUJIBU GROUP', [
              "• `.groupinfo` `.admins` `.members`",
              "• `.poll Swali | A | B`",
              "💡 *Mfano:* `.members here`",
              "",
              "*Back:* `.menu 0`"
            ])
          );
        }
        if (sub === "3") {
          return sendReply(
            formatBox("🟣", "TOOLS & UTILITIES", "USEFUL TOOLS", [
              "• `.calc` `.translate` `.qr`",
              "• `.sticker` `.short` `.pp`",
              "",
              "*Back:* `.menu 0`"
            ])
          );
        }
        if (sub === "4") {
          return sendReply(
            formatBox("🟡", "BOT SETTINGS", "CONTROL PANEL", [
              "• `.settings` – Badili mipangilio",
              "• `.privacy` – Sera na matumizi",
              "• `.restart` – Anzisha upya (Owner)",
              "",
              "*Back:* `.menu 0`"
            ])
          );
        }
        const mainMenu = `👑 *${config.botName}* 👑\n_Smart • Fast • Reliable_\n────────────────────\n╭── *SYSTEM OVERVIEW*\n│ 👤 *Owner:* ${config.ownerName}\n│ ✅ *Status:* ONLINE (Smart & Fast)\n│ 🕒 *Time:* Tanzania (EAT)\n│ ⏱️ *Uptime:* ${formatUptime(Date.now() - startTime)}\n╰───────────────\n\n👋 *Welcome to OMYRAJ BOT!*\n\n🟢 *1. General* ➤ \`.menu 1\`\n🔵 *2. Group* ➤ \`.menu 2\`\n🟣 *3. Tools* ➤ \`.menu 3\`\n🟡 *4. Settings* ➤ \`.menu 4\`\nℹ️ *5. Help* ➤ \`.help\`\n🔴 *0. Back* ➤ \`.menu 0\`\n\n_Enjoy Using OMYRAJ BOT 😎_\n\n${config.footer}`;
        return sendReply(mainMenu);
      }
      // === GENERAL COMMANDS ===
      if (cmd === "ping") {
        const t0 = Date.now();
        await sendReply(formatBox("🟢", "SPEED TEST", "RESULT", [`🚀 *Speed:* ${Date.now() - t0} ms`]));
      } else if (cmd === "alive") {
        await sendReply(formatBox("🟢", "SYSTEM ALIVE", "STATUS", ["✅ *OMYRAJ BOT iko ONLINE na inafanya kazi!*"]));
      } else if (cmd === "uptime") {
        await sendReply(formatBox("🟢", "UPTIME", "RUNNING TIME", [`⏱️ *Uptime:* ${formatUptime(Date.now() - startTime)}`]));
      } else if (cmd === "time") {
        await sendReply(formatBox("🟢", "TANZANIA TIME", "EAT CLOCK", [`🕒 *Muda:* ${getEatTime()}`]));
      } else if (cmd === "owner") {
        await sendReply(formatBox("🟢", "BOT OWNER", "DEVELOPER INFO", [`👤 *Jina:* ${config.ownerName}`, `📞 *Namba:* +${config.ownerNumber}`]));
      } else if (cmd === "status") {
        const memMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(2);
        await sendReply(formatBox("🟢", "BOT STATUS", "DIAGNOSTICS", [
          `✅ *Connection:* ${connectionStatus}`,
          `🔒 *Mode:* ${botSettings.mode.toUpperCase()}`,
          `📌 *Group Reply:* ${botSettings.groupReply.toUpperCase()}`,
          `💾 *RAM:* ${memMB} MB`,
          `⏱️ *Uptime:* ${formatUptime(Date.now() - startTime)}`
        ]));
      }

      // === GROUP COMMANDS ===
      else if (cmd === "groupinfo" || cmd === "admins" || cmd === "members") {
        if (!isGroup) return sendReply("❌ Command hii inatumika kwenye Group pekee.");
        const meta = await sock.groupMetadata(from);
        const admins = meta.participants.filter((p) => p.admin);

        if (cmd === "groupinfo") {
          await sendReply(formatBox("🔵", "GROUP INFO", meta.subject, [
            `🆔 *ID:* ${meta.id}`,
            `👥 *Members:* ${meta.participants.length}`,
            `🛡️ *Admins:* ${admins.length}`,
            `📝 *Maelezo:* ${meta.desc || "Hakuna maelezo"}`
          ]));
        } else if (cmd === "admins") {
          const list = admins.map((a, i) => `${i + 1}. @${a.id.split("@")[0]}`);
          await sendReply({
            text: formatBox("🔵", "ADMINS", `.....${meta.subject}.....`, ["*LIST*", ...list]),
            mentions: admins.map((a) => a.id)
          });
        } else if (cmd === "members") {
          const list = meta.participants.map((m, i) => `${i + 1}. @${m.id.split("@")[0]}`);
          await sendReply({
            text: formatBox("🔵", "GROUP MEMBERS", `${meta.subject} (${meta.participants.length})`, list),
            mentions: meta.participants.map((m) => m.id)
          });
        }
      } else if (cmd === "poll") {
        if (!isGroup) return sendReply("❌ Command hii inatumika kwenye Group pekee.");
        const parts = text.split("|").map((p) => p.trim()).filter(Boolean);
        if (parts.length < 3) return sendReply("💡 *Matumizi:* `.poll Swali lako | Chaguo 1 | Chaguo 2`");
        await sock.sendMessage(from, {
          poll: { name: parts[0], values: parts.slice(1), selectableCount: 1 }
        });
      }

      // === TOOLS & UTILITIES ===
      else if (cmd === "calc") {
        if (!text) return sendReply("💡 *Mfano:* `.calc 46+36`");
        try {
          const ans = evaluate(text);
          await sendReply(formatBox("🟣", "CALCULATOR", "MATH SOLVER", ["*RESULT*", `🔢 *Swali:* ${text}`, `✅ *Jibu:* ${ans}`]));
        } catch {
          await sendReply("❌ Hesabu haijakaa sawa. Jaribu tena mfano: `.calc 15*4`");
        }
      } else if (cmd === "translate") {
        const [lang, ...words] = args;
        const phrase = words.join(" ");
        if (!lang || !phrase) return sendReply("💡 *Mfano:* `.translate sw Hello how are you` (au `en Habari yako`)");
        const { data } = await axios.get(["https://translate", "https://googleapis.com"].join("."), {
          
          params: { client: "gtx", sl: "auto", tl: lang, dt: "t", q: phrase }
        });
        const translated = data[0].map((item) => item[0]).join("");
        await sendReply(formatBox("🟣", "TRANSLATOR", `TO: ${lang.toUpperCase()}`, [`📝 *Asili:* ${phrase}`, `✅ *Tafsiri:* ${translated}`]));
      } else if (cmd === "qr") {
        if (!text) return sendReply("💡 *Mfano:* `.qr https://github.com`");
        const buffer = await QRCode.toBuffer(text, { width: 500 });
        await sendReply({ image: buffer, caption: formatBox("🟣", "QR GENERATOR", "SUCCESS", [`🔗 *Data:* ${text}`]) });
      } else if (cmd === "short") {
                if (!text.startsWith("http")) return sendReply("💡 *Mfano:* `.short link`");
        const { data } = await axios.get(["https://tinyurl", "com/api-create.php?url="].join(".") + encodeURIComponent(text));
        
        await sendReply(formatBox("🟣", "URL SHORTENER", "TINYURL", [`🔗 *Link Fupi:* ${data}`]));
      } else if (cmd === "pp") {
        const quoted = msg.message?.extendedTextMessage?.contextInfo;
        const target = quoted?.mentionedJid?.[0] || quoted?.participant || (isGroup ? sender : from);
        try {
          const ppUrl = await sock.profilePictureUrl(target, "image");
          await sendReply({ image: { url: ppUrl }, caption: formatBox("🟣", "PROFILE PICTURE", "FETCHED", [`👤 *User:* @${target.split("@")[0]}`]), mentions: [target] });
        } catch {
          await sendReply("❌ Mtumiaji huyu hana profile picture au ameificha (Privacy).");
        }
      } else if (cmd === "sticker") {
        const quotedMsg = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const targetMsg = quotedMsg ? { message: quotedMsg } : msg;
        const targetType = Object.keys(targetMsg.message || {})[0];
        if (targetType !== "imageMessage" && targetType !== "videoMessage") {
          return sendReply("💡 Tuma picha/video fupi au reply picha/video kisha andika `.sticker`");
        }
        const buffer = await downloadMediaMessage(targetMsg, "buffer", {});
        const sticker = new Sticker(buffer, {
          pack: config.packName,
          author: config.authorName,
          type: StickerTypes.FULL,
          quality: 70
        });
        await sendReply({ sticker: await sticker.toBuffer() });
      }

      // === SETTINGS & PRIVACY ===
      else if (cmd === "settings") {
        if (!isOwner) return sendReply("🔒 Command hii ni kwa Owner pekee.");
        const key = args[0]?.toLowerCase();
        const val = args[1]?.toLowerCase();
        if (key === "mode" && (val === "public" || val === "private")) botSettings.mode = val;
        if (key === "groupreply" && (val === "dm" || val === "here")) botSettings.groupReply = val;

        await sendReply(formatBox("🟡", "SETTINGS", "SAVED CONTROL PANEL", [
          "*CURRENT*",
          `🔒 *Mode:* ${botSettings.mode.toUpperCase()}`,
          `📌 *Group Reply:* ${botSettings.groupReply.toUpperCase()}`,
          "",
          "`.settings mode public/private`",
          "`.settings groupreply dm/here`"
        ]));
      } else if (cmd === "privacy") {
        await sendReply(formatBox("🟡", "PRIVACY & POLICY", "OMYRAJ BOT", [
          "• Bot hii haikusanyi wala kuhifadhi siri za watumiaji.",
          "• Ujumbe uliofutwa au View Once hauhifadhiwi bila ridhaa.",
          "• Inafanya kazi kwa amri (commands) unazotuma pekee."
        ]));
      } else if (cmd === "restart") {
        if (!isOwner) return sendReply("🔒 Command hii ni kwa Owner pekee.");
        await sendReply("🔄 *Inaanzisha upya OMYRAJ BOT...*");
        process.exit(0);
      }
    } catch (err) {
      console.error("Command Error:", err.message);
      await sendReply("⚠️ Kuna hitilafu ndogo imetokea wakati wa kutekeleza amri hiyo.");
    }
  });
}

app.listen(PORT, () => console.log(`🌐 Server iko hewani kwenye port ${PORT}`));
startBot().catch((err) => console.error("Fatal Error:", err));
