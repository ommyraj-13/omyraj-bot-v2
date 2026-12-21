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
