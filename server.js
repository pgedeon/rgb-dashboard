const express = require('express');
const path = require('path');
const fs = require('fs');
const { Client } = require('openrgb-sdk');

const https = require('https');
const http = require('http');
const app = express();
const PORT = 31337;
const LEDS = 6;
const CONFIG_PATH = path.join(__dirname, 'config.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let animInterval = null;
let currentAnimName = null;
let currentSpeed = 50;
let currentBrightness = 100;
let currentEffect = null;
let latestAudioData = null;
let audioSensitivity = 1.0;
let audioFreqBias = 0;
let audioMinThreshold = 15;   // noise floor, raised default
let audioBeatMode = true;
let latestBeatIntensity = 0;
let beatDecay = 0.72;
let prevBassEnergy = 0;
let beatEma = 0;
let beatCooldown = 0;
const BEAT_COOLDOWN = 6;
let audioDebugLog = [];         // ring buffer of recent audio frames
const DEBUG_MAX = 60;
let currentPalette = ['#ff003c', '#0040ff', '#00ffaa', '#ff00ff'];

// ========== Multi-Server Connection Pool ==========

const SERVERS = [
  { name: 'Local', host: '127.0.0.1', port: 6742, client: null },
  { name: 'Windows', host: '172.25.64.1', port: 6742, client: null }
];

let reconnecting = false;

process.on('uncaughtException', (err) => {
  if (err.code === 'ECONNRESET' || err.code === 'EPIPE') {
    SERVERS.forEach(s => { if (s.client) { try { s.client.on('error', ()=>{}); } catch {} } });
    return;
  }
  console.error('Uncaught:', err);
});

async function connectServer(server) {
  if (server.client && server.client.isConnected) return server.client;
  try {
    if (server.client) { try { server.client.disconnect(); } catch {} server.client = null; }
    const c = new Client('RGB Dashboard', server.port, server.host);
    c.on('error', () => { server.client = null; });
    c.on('disconnect', () => { server.client = null; });
    await c.connect();
    server.client = c;
    return c;
  } catch (err) {
    server.client = null;
    throw err;
  }
}

async function getConnected() {
  const results = [];
  for (const s of SERVERS) {
    try {
      const c = await connectServer(s);
      results.push({ server: s, client: c });
    } catch (err) {
      results.push({ server: s, client: null, error: err.message });
    }
  }
  return results;
}

// ========== Config ==========

function loadConfig() {
  try { if (fs.existsSync(CONFIG_PATH)) return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch {}
  return { brightness: 100, palette: currentPalette, servers: SERVERS.map(s => ({ name: s.name, host: s.host, port: s.port })) };
}
function saveConfig() {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({
      brightness: currentBrightness,
      palette: currentPalette,
      servers: SERVERS.map(s => ({ name: s.name, host: s.host, port: s.port }))
    }, null, 2));
  } catch {}
}

const saved = loadConfig();
currentBrightness = saved.brightness || 100;
if (saved.palette && saved.palette.length >= 2) currentPalette = saved.palette;
if (saved.servers) {
  for (const sc of saved.servers) {
    const s = SERVERS.find(x => x.name === sc.name);
    if (s && sc.host) { s.host = sc.host; s.port = sc.port || 6742; }
  }
}

// ========== Color Helpers ==========

function hex2rgb(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return { red: (v >> 16) & 0xFF, green: (v >> 8) & 0xFF, blue: v & 0xFF };
}

function applyBrightness(rgb) {
  const b = currentBrightness / 100;
  return { red: Math.round(rgb.red * b), green: Math.round(rgb.green * b), blue: Math.round(rgb.blue * b) };
}

function lerp(a, b, t) {
  return { red: Math.round(a.red + (b.red - a.red) * t), green: Math.round(a.green + (b.green - a.green) * t), blue: Math.round(a.blue + (b.blue - a.blue) * t) };
}

function samplePalette(palette, t) {
  const len = palette.length;
  t = ((t % 1) + 1) % 1;
  const scaled = t * len;
  const i = Math.floor(scaled) % len;
  const frac = scaled - Math.floor(scaled);
  return lerp(palette[i], palette[(i + 1) % len], frac);
}

// ========== Animation Engine ==========

const EFFECTS = {
  // === Original 10 ===
  'Rainbow Wave':    { desc: 'Colors sweep across channels', defaultSpeed: 50 },
  'Color Cycle':     { desc: 'All channels cycle the palette', defaultSpeed: 40 },
  'Breathing':       { desc: 'Pulse brightness through palette', defaultSpeed: 30 },
  'Fire':            { desc: 'Flickering warm tones', defaultSpeed: 60 },
  'Ocean':           { desc: 'Gentle wave motion', defaultSpeed: 35 },
  'Ripple':          { desc: 'Colors spread from center', defaultSpeed: 50 },
  'Strobe':          { desc: 'Rapid flash', defaultSpeed: 70 },
  'Chase':           { desc: 'Light chases across channels', defaultSpeed: 55 },
  'Gradient Flow':   { desc: 'Smooth gradient flowing', defaultSpeed: 45 },
  'Twinkle':         { desc: 'Random sparkle with palette', defaultSpeed: 50 },
  // === New 20 ===
  'Police':          { desc: 'Red and blue alternating flash', defaultSpeed: 65 },
  'Aurora':          { desc: 'Northern lights flowing', defaultSpeed: 25 },
  'Lava':            { desc: 'Slow molten glow', defaultSpeed: 20 },
  'Matrix':          { desc: 'Green falling drops', defaultSpeed: 55 },
  'Candle':          { desc: 'Warm flickering candlelight', defaultSpeed: 45 },
  'Heartbeat':       { desc: 'Double pulse like a heartbeat', defaultSpeed: 35 },
  'Snowfall':        { desc: 'White dots drifting down', defaultSpeed: 40 },
  'Lightning':       { desc: 'Random bright flashes', defaultSpeed: 30 },
  'Candy':           { desc: 'Pastel alternating stripes', defaultSpeed: 50 },
  'Volcano':         { desc: 'Deep rumble to bright eruption', defaultSpeed: 25 },
  'Bubbles':         { desc: 'Rising and popping dots', defaultSpeed: 45 },
  'Scanner':         { desc: 'Knight Rider sweeping red', defaultSpeed: 60 },
  'Disco':           { desc: 'Random color per LED each tick', defaultSpeed: 50 },
  'Morse':           { desc: 'Single LED blinks S-O-S pattern', defaultSpeed: 40 },
  'Pulse Ring':      { desc: 'Bright ring expanding outward', defaultSpeed: 45 },
  'Comet':           { desc: 'Bright head with fading tail', defaultSpeed: 55 },
  'Nebula':          { desc: 'Slow cosmic color blend', defaultSpeed: 15 },
  'Rain':            { desc: 'Blue drops falling randomly', defaultSpeed: 50 },
  'Sunrise':         { desc: 'Gradual warm glow rising', defaultSpeed: 20 },
  'Glitch':          { desc: 'Random white noise flicker', defaultSpeed: 60 },
  'Audio Reactive':   { desc: 'Reacts to microphone input', defaultSpeed: 50 },
};

function cl(v, a, b) { return Math.max(a, Math.min(b, v)); }
function getDelay(s) { return Math.max(150, 600 - s * 5); }

const A = {
  'Rainbow Wave': (z, l, s, pal) => samplePalette(pal, (z / 8 + s * 0.02) % 1),
  'Color Cycle': (z, l, s, pal) => samplePalette(pal, (s * 0.015 + z * 0.05) % 1),
  'Breathing': (z, l, s, pal) => {
    const base = samplePalette(pal, (z / 8) % 1);
    const bri = (Math.sin(s * 0.05) + 1) / 2;
    return { red: Math.round(base.red * bri), green: Math.round(base.green * bri), blue: Math.round(base.blue * bri) };
  },
  'Fire': (z, l, s, pal) => {
    const warm = { red: cl(200 + Math.random() * 55, 0, 255), green: cl(40 + Math.random() * 120, 0, 255), blue: Math.floor(Math.random() * 30) };
    return lerp(samplePalette(pal, (z / 8 + Math.random() * 0.1) % 1), warm, 0.7);
  },
  'Ocean': (z, l, s, pal) => {
    const wave = Math.sin(s * 0.06 + z * 0.7);
    const c = samplePalette(pal, ((z / 8) + wave * 0.15 + s * 0.01) % 1);
    const bri = 0.5 + wave * 0.3;
    return { red: Math.round(c.red * bri), green: Math.round(c.green * bri), blue: Math.round(c.blue * bri) };
  },
  'Ripple': (z, l, s, pal) => samplePalette(pal, (Math.abs(z - 3.5) / 4 + s * 0.02) % 1),
  'Strobe': (z, l, s, pal) => s % 2 === 0 ? samplePalette(pal, (z / 8) % 1) : { red: 0, green: 0, blue: 0 },
  'Chase': (z, l, s, pal) => {
    const active = s % 8;
    const dist = Math.min(Math.abs(z - active), 8 - Math.abs(z - active));
    if (dist === 0) return samplePalette(pal, (s * 0.03) % 1);
    const fade = Math.max(0.05, 1 - dist * 0.25);
    const c = samplePalette(pal, (z / 8) % 1);
    return { red: Math.round(c.red * fade * 0.3), green: Math.round(c.green * fade * 0.3), blue: Math.round(c.blue * fade * 0.3) };
  },
  'Gradient Flow': (z, l, s, pal) => samplePalette(pal, (l / Math.max(LEDS - 1, 1) * 0.5 + z / 8 * 0.5 + s * 0.015) % 1),
  'Twinkle': (z, l, s, pal) => {
    const base = samplePalette(pal, (z / 8) % 1);
    const sparkle = Math.random() > 0.2 ? 1 : Math.random() * 0.3;
    return { red: Math.round(base.red * sparkle), green: Math.round(base.green * sparkle), blue: Math.round(base.blue * sparkle) };
  },

  // === New Effects ===
  'Police': (z, l, s, pal) => {
    const phase = Math.floor(s / 4) % 2;
    if (phase === 0) return z < 4 ? { red: 255, green: 0, blue: 0 } : { red: 0, green: 0, blue: 80 };
    else return z < 4 ? { red: 0, green: 0, blue: 80 } : { red: 255, green: 0, blue: 0 };
  },
  'Aurora': (z, l, s, pal) => {
    const t1 = Math.sin(s * 0.02 + z * 0.5) * 0.5 + 0.5;
    const t2 = Math.sin(s * 0.03 + z * 0.3 + 2) * 0.5 + 0.5;
    const c = lerp(samplePalette(pal, t1), samplePalette(pal, t2 + 0.3), 0.5);
    const bri = 0.3 + t1 * 0.5;
    return { red: Math.round(c.red * bri), green: Math.round(c.green * bri), blue: Math.round(c.blue * bri) };
  },
  'Lava': (z, l, s, pal) => {
    const heat = Math.sin(s * 0.015 + z * 0.4) * 0.5 + 0.5;
    const c = lerp({ red: 30, green: 0, blue: 0 }, samplePalette(pal, (z / 8 + s * 0.005) % 1), heat);
    const flicker = 0.85 + Math.random() * 0.15;
    return { red: Math.round(c.red * flicker), green: Math.round(c.green * flicker), blue: Math.round(c.blue * flicker) };
  },
  'Matrix': (z, l, s, pal) => {
    const bright = (Math.sin(s * 0.08 + z * 1.3 + l * 0.7) + 1) / 2;
    const g = Math.round(40 + bright * 215);
    return { red: 0, green: g, blue: Math.round(bright * 30) };
  },
  'Candle': (z, l, s, pal) => {
    const flicker = 0.6 + Math.random() * 0.4;
    const wobble = Math.sin(s * 0.1 + z) * 15;
    return { red: cl(Math.round(255 * flicker + wobble), 0, 255), green: cl(Math.round(140 * flicker + wobble * 0.5), 0, 255), blue: cl(Math.round(30 * flicker), 0, 255) };
  },
  'Heartbeat': (z, l, s, pal) => {
    const cycle = (s * 0.04) % (Math.PI * 2);
    const beat = Math.pow(Math.sin(cycle), 12) + Math.pow(Math.sin(cycle + 0.4), 12) * 0.6;
    const bri = Math.min(1, beat);
    const c = samplePalette(pal, (z / 8) % 1);
    return { red: Math.round(c.red * bri), green: Math.round(c.green * bri), blue: Math.round(c.blue * bri) };
  },
  'Snowfall': (z, l, s, pal) => {
    const drop = (s * 0.05 + z * 1.7 + l * 0.3) % (LEDS * 2);
    const intensity = drop < LEDS ? (1 - drop / LEDS) * Math.random() : 0;
    if (intensity < 0.15) return { red: 0, green: 0, blue: 0 };
    const w = Math.round(200 + intensity * 55);
    return { red: w, green: w, blue: cl(w + 20, 0, 255) };
  },
  'Lightning': (z, l, s, pal) => {
    if (Math.random() > 0.97) return { red: 255, green: 255, blue: 255 };
    const c = samplePalette(pal, (z / 8) % 1);
    const dim = 0.03 + Math.random() * 0.05;
    return { red: Math.round(c.red * dim), green: Math.round(c.green * dim), blue: Math.round(c.blue * dim) };
  },
  'Candy': (z, l, s, pal) => {
    const stripe = (z + Math.floor(s / 3)) % 2 === 0;
    const c = stripe ? samplePalette(pal, 0) : samplePalette(pal, 0.5);
    const bri = 0.7 + Math.sin(s * 0.06 + z * 0.5) * 0.3;
    return { red: Math.round(c.red * bri), green: Math.round(c.green * bri), blue: Math.round(c.blue * bri) };
  },
  'Volcano': (z, l, s, pal) => {
    const erupt = (Math.sin(s * 0.01) + 1) / 2;
    const base = lerp({ red: 20, green: 0, blue: 0 }, samplePalette(pal, (z / 8) % 1), erupt);
    const sparkle = erupt > 0.7 && Math.random() > 0.6 ? 1 : 0;
    return { red: Math.min(255, base.red + sparkle * 100), green: Math.min(255, base.green + sparkle * 60), blue: base.blue };
  },
  'Bubbles': (z, l, s, pal) => {
    const rise = (s * 0.04 + l * 2 + z * 3) % 12;
    const size = rise < 2 ? rise / 2 : rise > 10 ? (12 - rise) / 2 : 1;
    if (Math.random() > size * 0.8) return { red: 0, green: 0, blue: 0 };
    const c = samplePalette(pal, (l * 0.3 + z * 0.2 + s * 0.01) % 1);
    return { red: Math.round(c.red * 0.7), green: Math.round(c.green * 0.7), blue: Math.round(c.blue * 0.7) };
  },
  'Scanner': (z, l, s, pal) => {
    const pos = (Math.sin(s * 0.06) + 1) / 2;
    const ledPos = z / 8;
    const dist = Math.abs(ledPos - pos);
    const intensity = Math.max(0, 1 - dist * 3);
    if (intensity < 0.05) return { red: 0, green: 0, blue: 0 };
    return { red: Math.round(255 * intensity), green: Math.round(30 * intensity), blue: Math.round(10 * intensity) };
  },
  'Disco': (z, l, s, pal) => {
    return samplePalette(pal, Math.random());
  },
  'Morse': (z, l, s, pal) => {
    // S-O-S: ... --- ...
    const pattern = [1,0,1,0,1,0,0, 1,1,0,1,1,0,1,1,0, 1,0,1,0,1,0,0];
    const idx = (z * 3 + Math.floor(s / 2)) % pattern.length;
    const on = pattern[idx] === 1;
    const c = samplePalette(pal, (z / 8) % 1);
    return on ? c : { red: 0, green: 0, blue: 0 };
  },
  'Pulse Ring': (z, l, s, pal) => {
    const center = 3.5;
    const ring = ((s * 0.06) % 5);
    const dist = Math.abs(z - center);
    const ringDist = Math.abs(dist - ring);
    if (ringDist < 0.8) {
      const c = samplePalette(pal, (s * 0.02) % 1);
      const fade = 1 - ringDist / 0.8;
      return { red: Math.round(c.red * fade), green: Math.round(c.green * fade), blue: Math.round(c.blue * fade) };
    }
    return { red: 0, green: 0, blue: 0 };
  },
  'Comet': (z, l, s, pal) => {
    const head = ((s * 0.08) % 8);
    const dist = Math.min(Math.abs(z - head), 8 - Math.abs(z - head));
    if (dist === 0) return samplePalette(pal, (s * 0.03) % 1);
    const tail = Math.max(0, 1 - dist * 0.3);
    const c = samplePalette(pal, (s * 0.03) % 1);
    return { red: Math.round(c.red * tail * 0.5), green: Math.round(c.green * tail * 0.5), blue: Math.round(c.blue * tail * 0.5) };
  },
  'Nebula': (z, l, s, pal) => {
    const n1 = Math.sin(s * 0.008 + z * 0.6 + l * 0.4) * 0.5 + 0.5;
    const n2 = Math.cos(s * 0.012 + z * 0.3 - l * 0.2) * 0.5 + 0.5;
    const c = lerp(samplePalette(pal, n1), samplePalette(pal, n2 + 0.5), 0.4);
    const bri = 0.15 + n1 * 0.5 + n2 * 0.2;
    return { red: Math.round(c.red * bri), green: Math.round(c.green * bri), blue: Math.round(c.blue * bri) };
  },
  'Rain': (z, l, s, pal) => {
    const drop = Math.random();
    if (drop > 0.85) return { red: 100, green: 150, blue: 255 };
    if (drop > 0.8) return { red: 40, green: 60, blue: 120 };
    return { red: 5, green: 8, blue: 20 };
  },
  'Sunrise': (z, l, s, pal) => {
    const cycle = ((s * 0.008) % 1);
    if (cycle < 0.3) return { red: 0, green: 0, blue: Math.round(cycle / 0.3 * 40) };
    if (cycle < 0.6) {
      const t = (cycle - 0.3) / 0.3;
      return { red: Math.round(t * 200), green: Math.round(t * 80), blue: Math.round(40 * (1 - t)) };
    }
    const t = (cycle - 0.6) / 0.4;
    const c = samplePalette(pal, (z / 8) % 1);
    return { red: Math.min(255, 200 + Math.round(55 * t)), green: Math.min(255, 80 + Math.round((c.green - 80) * t)), blue: Math.round(c.blue * t) };
  },
  'Glitch': (z, l, s, pal) => {
    if (Math.random() > 0.7) {
      const c = samplePalette(pal, Math.random());
      return { red: cl(c.red + Math.round(Math.random() * 100 - 50), 0, 255), green: cl(c.green + Math.round(Math.random() * 100 - 50), 0, 255), blue: cl(c.blue + Math.round(Math.random() * 100 - 50), 0, 255) };
    }
    if (Math.random() > 0.5) return { red: 255, green: 255, blue: 255 };
    return { red: 0, green: 0, blue: 0 };
  },
  'Audio Reactive': (z, l, s, pal) => {
    if (!latestAudioData || latestAudioData.length === 0) {
      const c = samplePalette(pal, (z / 8 + s * 0.005) % 1);
      const bri = 0.08 + Math.sin(s * 0.03 + z * 0.3) * 0.05;
      return { red: Math.round(c.red * bri), green: Math.round(c.green * bri), blue: Math.round(c.blue * bri) };
    }
    if (!latestAudioData || latestAudioData.length === 0) {
      const c = samplePalette(pal, (z / 8 + s * 0.003) % 1);
      const bri = 0.06 + Math.sin(s * 0.03 + z * 0.3) * 0.04;
      return { red: Math.round(c.red * bri), green: Math.round(c.green * bri), blue: Math.round(c.blue * bri) };
    }

    const bands = latestAudioData.length;
    const pos = z / 8;

    if (audioBeatMode) {
      const beat = latestBeatIntensity * audioSensitivity;
      // Threshold: below 0.15 is essentially OFF
      if (beat < 0.12) {
        // Nearly off — just a faint glow
        const c = samplePalette(pal, pos % 1);
        return { red: Math.round(c.red * 0.02), green: Math.round(c.green * 0.02), blue: Math.round(c.blue * 0.02) };
      }
      // Full blast with intensity scaling
      const c = samplePalette(pal, (pos + s * 0.005) % 1);
      const bri = Math.min(1, beat);
      // White-hot core on strong beats
      const whiteMix = Math.max(0, beat - 0.6) * 2.5;
      return {
        red: Math.min(255, Math.round(c.red * bri * 1.2 + whiteMix * 120)),
        green: Math.min(255, Math.round(c.green * bri * 1.2 + whiteMix * 120)),
        blue: Math.min(255, Math.round(c.blue * bri * 1.2 + whiteMix * 120))
      };
    } else {
      // Raw frequency mode
      const biasedPos = Math.max(0, Math.min(1, pos + audioFreqBias / 200));
      const binIdx = Math.min(Math.floor(biasedPos * bands), bands - 1);
      const val = latestAudioData[binIdx] / 255;
      const prev = binIdx > 0 ? latestAudioData[binIdx - 1] / 255 : val;
      const next = binIdx < bands - 1 ? latestAudioData[binIdx + 1] / 255 : val;
      let smoothed = (prev + val * 2 + next) / 4;
      smoothed = Math.min(1, smoothed * audioSensitivity);
      if (smoothed < audioMinThreshold / 100) smoothed = 0;
      const c = samplePalette(pal, (smoothed * 0.8 + pos * 0.2) % 1);
      const avgAll = latestAudioData.reduce((a, b) => a + b, 0) / (bands * 255);
      const bri = Math.max(smoothed, smoothed * 0.7 + avgAll * audioSensitivity * 0.3);
      return {
        red: Math.min(255, Math.round(c.red * bri + smoothed * 40)),
        green: Math.min(255, Math.round(c.green * bri + smoothed * 40)),
        blue: Math.min(255, Math.round(c.blue * bri + smoothed * 40))
      };
    }
  },
};

async function tick(fn, step, paletteRgb) {
  const connected = await getConnected();
  for (const { server, client: c } of connected) {
    if (!c) continue;
    try {
      const count = await c.getControllerCount();
      for (let d = 0; d < count; d++) {
        c.setCustomMode(d);
        const ctrl = await c.getControllerData(d);
        const ledCount = ctrl.leds?.length || 48;
        const colors = [];
        for (let i = 0; i < ledCount; i++) {
          colors.push(applyBrightness(fn(i % 8, i % Math.max(LEDS, 1), step, paletteRgb)));
        }
        c.updateLeds(d, colors);
      }
    } catch (err) { server.client = null; }
  }
}

function stopAnim() {
  if (animInterval) { clearInterval(animInterval); animInterval = null; }
  currentAnimName = null;
  currentEffect = null;
}

// ========== API: Servers ==========

app.get('/api/servers', (req, res) => {
  res.json({ servers: SERVERS.map(s => ({
    name: s.name, host: s.host, port: s.port,
    connected: s.client?.isConnected || false
  }))});
});

app.put('/api/servers/:name', (req, res) => {
  const s = SERVERS.find(x => x.name === req.params.name);
  if (!s) return res.status(404).json({ error: 'Unknown server' });
  if (req.body.host) s.host = req.body.host;
  if (req.body.port) s.port = req.body.port;
  if (s.client) { try { s.client.disconnect(); } catch {} s.client = null; }
  saveConfig();
  res.json({ ok: true, server: { name: s.name, host: s.host, port: s.port } });
});

// ========== API: Devices ==========

app.get('/api/devices', async (req, res) => {
  try {
    const connected = await getConnected();
    const devices = [];
    for (const { server, client: c } of connected) {
      if (!c) continue;
      try {
        const count = await c.getControllerCount();
        for (let i = 0; i < count; i++) {
          const ctrl = await c.getControllerData(i);
          devices.push({
            id: i, server: server.name,
            name: ctrl.name, type: ctrl.type, location: ctrl.location,
            modes: (ctrl.modes || []).map(m => m.name),
            zones: (ctrl.zones || []).map(z => ({ name: z.name, ledsCount: z.leds_count || z.leds?.length || LEDS })),
            ledCount: ctrl.leds?.length || 0
          });
        }
      } catch {}
    }
    res.json({ devices });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/devices/:id/zones', async (req, res) => {
  // Not critical for now, skip multi-server zone reads
  res.json([]);
});

// ========== API: Static Colors ==========

app.put('/api/color', async (req, res) => {
  stopAnim();
  const rgb = applyBrightness(hex2rgb(req.body.color));
  const connected = await getConnected();
  for (const { client: c } of connected) {
    if (!c) continue;
    try {
      const count = await c.getControllerCount();
      for (let d = 0; d < count; d++) {
        c.setCustomMode(d);
        const ctrl = await c.getControllerData(d);
        c.updateLeds(d, new Array(ctrl.leds?.length || 48).fill(rgb));
      }
    } catch {}
  }
  res.json({ ok: true });
});

app.put('/api/off', async (req, res) => {
  stopAnim();
  const off = { red: 0, green: 0, blue: 0 };
  const connected = await getConnected();
  for (const { client: c } of connected) {
    if (!c) continue;
    try {
      const count = await c.getControllerCount();
      for (let d = 0; d < count; d++) { c.updateLeds(d, new Array(48).fill(off)); }
    } catch {}
  }
  res.json({ ok: true });
});

app.put('/api/random', async (req, res) => {
  stopAnim();
  const connected = await getConnected();
  for (const { client: c } of connected) {
    if (!c) continue;
    try {
      const count = await c.getControllerCount();
      for (let d = 0; d < count; d++) {
        c.setCustomMode(d);
        const ctrl = await c.getControllerData(d);
        const n = ctrl.leds?.length || 48;
        c.updateLeds(d, Array.from({length: n}, () => applyBrightness({
          red: Math.floor(Math.random()*256), green: Math.floor(Math.random()*256), blue: Math.floor(Math.random()*256)
        })));
      }
    } catch {}
  }
  res.json({ ok: true });
});

// ========== API: Audio ==========
app.post('/api/audio', (req, res) => {
  const data = req.body.bands;
  const beat = req.body.beat;
  if (!Array.isArray(data) || data.length === 0) return res.status(400).json({ error: 'Need bands array' });
  latestAudioData = data;
  // Client sends beat intensity, take the max with current (so we catch peaks)
  if (typeof beat === 'number' && beat > latestBeatIntensity) {
    latestBeatIntensity = Math.min(1, beat);
  }
  // === SERVER-SIDE BEAT DETECTION ===
  const bassEnd = Math.max(1, Math.floor(data.length * 0.4));
  let bassSum = 0;
  for (let i = 0; i < bassEnd; i++) bassSum += data[i];
  const bassEnergy = bassSum / (bassEnd * 255);

  // Spike detection: look for sudden increases
  const delta = bassEnergy - prevBassEnergy;
  prevBassEnergy = bassEnergy;
  // Skip duplicate frames for beat detection but still decay
  const isDup = (delta === 0 && beatCooldown > 0);

  // Slow-moving EMA for baseline
  beatEma = beatEma * 0.95 + bassEnergy * 0.05;

  // Spike threshold — 15% of EMA, lower = more sensitive
  const spikeThreshold = Math.max(0.02, beatEma * 0.15);
  let detectedBeat = 0;

  if (beatCooldown > 0) {
    beatCooldown--;
  } else if (!isDup && delta > spikeThreshold) {
    detectedBeat = Math.min(1, delta * audioSensitivity * 10);
    if (detectedBeat > 0.05) {
      beatCooldown = BEAT_COOLDOWN;
    }
  }

  // Apply decay every frame
  latestBeatIntensity *= beatDecay;
  if (latestBeatIntensity < 0.01) latestBeatIntensity = 0;
  // Update beat intensity (take max of new detection)
  const effectiveBeat = detectedBeat;
  if (effectiveBeat > latestBeatIntensity) {
    latestBeatIntensity = Math.min(1, effectiveBeat);
  }

  // Debug logging
  audioDebugLog.push({
    t: Date.now(),
    bass: Math.round(bassEnergy * 100),
    delta: Math.round(delta * 100),
    ema: Math.round(beatEma * 100),
    spikeThr: Math.round(spikeThreshold * 100),
    detected: Math.round(detectedBeat * 100),
    beatInst: Math.round(latestBeatIntensity * 100),
    cooldown: beatCooldown
  });
  if (audioDebugLog.length > DEBUG_MAX) audioDebugLog.shift();
  res.json({ ok: true });
});

app.get('/api/audio/debug', (req, res) => {
  res.json({ log: audioDebugLog, connected: audioDebugLog.length > 0, lastBeat: latestBeatIntensity });
});

app.get('/api/audio/settings', (req, res) => res.json({ sensitivity: audioSensitivity, freqBias: audioFreqBias, minThreshold: audioMinThreshold, beatMode: audioBeatMode }));

app.put('/api/audio/settings', (req, res) => {
  if (typeof req.body.sensitivity === 'number') audioSensitivity = Math.max(0.2, Math.min(3.0, req.body.sensitivity));
  if (typeof req.body.freqBias === 'number') audioFreqBias = Math.max(-100, Math.min(100, req.body.freqBias));
  if (typeof req.body.minThreshold === 'number') audioMinThreshold = Math.max(0, Math.min(100, req.body.minThreshold));
  if (typeof req.body.beatMode === 'boolean') audioBeatMode = req.body.beatMode;
  res.json({ sensitivity: audioSensitivity, freqBias: audioFreqBias, minThreshold: audioMinThreshold, beatMode: audioBeatMode });
});

// ========== API: Brightness ==========

app.get('/api/brightness', (req, res) => res.json({ brightness: currentBrightness }));
app.put('/api/brightness', (req, res) => {
  currentBrightness = Math.max(0, Math.min(100, parseInt(req.body.value) || 100));
  saveConfig();
  res.json({ brightness: currentBrightness });
});

// ========== API: Palette ==========

app.get('/api/palette', (req, res) => res.json({ palette: currentPalette }));
app.put('/api/palette', (req, res) => {
  const p = req.body.palette;
  if (!Array.isArray(p) || p.length < 2) return res.status(400).json({ error: 'Need at least 2 colors' });
  currentPalette = p;
  saveConfig();
  if (currentAnimName && currentEffect) {
    clearInterval(animInterval);
    const paletteRgb = currentPalette.map(hex2rgb);
    let step = 0;
    animInterval = setInterval(() => tick(currentEffect, step++, paletteRgb), getDelay(currentSpeed));
  }
  res.json({ palette: currentPalette });
});

// ========== API: Effects ==========

app.get('/api/effects', (req, res) => res.json({ effects: EFFECTS, current: currentAnimName, speed: currentSpeed }));
app.post('/api/effects/stop', (req, res) => { stopAnim(); res.json({ ok: true }); });

app.post('/api/effects/:name', async (req, res) => {
  const name = req.params.name;
  if (!A[name]) return res.status(404).json({ error: 'Unknown effect' });
  stopAnim();
  const speed = parseInt(req.body.speed) || EFFECTS[name].defaultSpeed || 50;
  let step = 0;
  currentAnimName = name;
  currentEffect = A[name];
  currentSpeed = speed;
  const paletteRgb = currentPalette.map(hex2rgb);
  animInterval = setInterval(() => tick(currentEffect, step++, paletteRgb), getDelay(speed));
  res.json({ ok: true, effect: name, speed, palette: currentPalette });
});

// ========== API: Status ==========

app.get('/api/status', (req, res) => res.json({
  servers: SERVERS.map(s => ({ name: s.name, connected: s.client?.isConnected || false })),
  animation: currentAnimName,
  speed: currentSpeed,
  brightness: currentBrightness,
  palette: currentPalette
}));

const SSL_PORT = 31338;
const sslOpts = {
  key: fs.readFileSync(path.join(__dirname, 'key.pem')),
  cert: fs.readFileSync(path.join(__dirname, 'cert.pem'))
};

// HTTPS server (main)
https.createServer(sslOpts, app).listen(SSL_PORT, '0.0.0.0', () => console.log('RGB Dashboard (HTTPS) on :' + SSL_PORT));

// HTTP redirect to HTTPS
const httpApp = express();
httpApp.use((req, res) => {
  const host = req.headers.host?.split(':')[0] || '192.168.0.81';
  res.redirect('https://' + host + ':' + SSL_PORT + req.url);
});
http.createServer(httpApp).listen(PORT, '0.0.0.0', () => console.log('RGB Dashboard (HTTP redirect) on :' + PORT));
