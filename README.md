# 🌈 RGB Dashboard

Unified RGB lighting control across multiple machines via [OpenRGB](https://openrgb.org/).

![RGB Dashboard](docs/screenshot-desktop.png)

## Features

- **Multi-server** — control devices across multiple OpenRGB servers from one dashboard
- **31 animation effects** — palette-driven with live mini-previews
- **Audio reactive mode** — beat detection via browser microphone with adjustable sensitivity
- **11 color palettes** — presets + custom palette editor
- **Brightness control** — global brightness slider
- **HTTPS** — self-signed cert for mobile microphone access
- **Mobile responsive** — full control from phone/tablet

![Mobile View](docs/screenshot-mobile.png)

## Architecture

```
┌─────────────┐         ┌──────────────────┐
│   Browser    │◄──────►│   Express Server  │
│  (Dashboard) │  HTTPS  │   (Node.js)       │
│              │  + REST  │                  │
│  Mic input ──┼──►API──►│  Beat detection  │
│  (Web Audio) │         │  Animation engine │
└─────────────┘         └────────┬─────────┘
                                 │
                    ┌────────────┼────────────┐
                    ▼                         ▼
           ┌──────────────┐         ┌──────────────┐
           │  OpenRGB SDK  │         │  OpenRGB SDK  │
           │  (Local:6742) │         │ (Remote:6742) │
           └──────┬───────┘         └──────┬───────┘
                  │                        │
           ┌──────┴──────┐         ┌──────┴──────┐
           │  Motherboard │         │  RTX 5090    │
           │  Fan Control │         │  Motherboard  │
           └─────────────┘         └─────────────┘
```

## Supported Devices

Any device supported by [OpenRGB](https://openrgb.org/devices.html), including:

- ASUS motherboards (Aura RGB, Aura Addressable)
- NVIDIA/AMD GPUs
- NZXT, Corsair, Razer, and more
- Custom ARGB controllers (Nollie 8CH, etc.)

## Setup

### Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [OpenRGB](https://openrgb.org/) installed and running on each machine
- OpenRGB must run with **admin/root** permissions for write access

### Install

```bash
git clone https://github.com/pgedeon/rgb-dashboard.git
cd rgb-dashboard
npm install
```

### Configure

Edit `config.json` (auto-created on first run):

```json
{
  "brightness": 100,
  "palette": ["#ff003c", "#0040ff", "#00ffaa", "#ff00ff"],
  "servers": [
    { "name": "Local", "host": "127.0.0.1", "port": 6742 },
    { "name": "Windows", "host": "192.168.0.11", "port": 6742 }
  ]
}
```

### HTTPS (required for microphone on mobile)

```bash
openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 3650 -nodes -subj '/CN=RGB Dashboard'
```

### Run

```bash
node server.js
# HTTP:  http://localhost:31337  (redirects to HTTPS)
# HTTPS: https://localhost:31338
```

### Systemd Service

```bash
sudo tee /etc/systemd/system/rgb-dashboard.service << 'EOF'
[Unit]
Description=RGB Dashboard
After=network.target

[Service]
Type=simple
User=YOUR_USER
WorkingDirectory=/home/YOUR_USER/rgb-dashboard
ExecStart=/usr/bin/node /home/YOUR_USER/rgb-dashboard/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl enable --now rgb-dashboard
```

### Windows OpenRGB Server

On Windows, start OpenRGB as Administrator:

```cmd
"C:\Program Files\OpenRGB\openrgb.exe" --server --server-port 6742
```

**Important:** Close Armoury Crate / ASUS software — they conflict with OpenRGB and cause LED flickering.

For auto-start, create a Windows Scheduled Task that runs the above command at logon with highest privileges.

## Animation Effects

| Category | Effects |
|----------|---------|
| **Waves** | Rainbow Wave, Gradient Flow, Ocean, Aurora |
| **Pulse** | Breathing, Heartbeat, Pulse Ring |
| **Fire** | Fire, Lava, Volcano, Candle |
| **Motion** | Chase, Comet, Scanner, Ripple |
| **Nature** | Snowfall, Rain, Nebula, Sunrise |
| **Party** | Disco, Strobe, Police, Candy, Glitch, Lightning |
| **Ambient** | Twinkle, Bubbles, Matrix, Color Cycle, Morse |
| **Audio** | Audio Reactive 🎤 |

All effects sample from the active color palette — change the palette and the effect updates in real-time.

## Audio Reactive Mode

Click the microphone button to enable audio-reactive lighting:

1. **Browser captures mic** via Web Audio API (low FFT smoothing to preserve transients)
2. **Server-side beat detection** using spike-based onset detection:
   - Focuses on sub-bass frequencies (0-500Hz) where kick drums live
   - Tracks exponential moving average (EMA) for adaptive threshold
   - Detects sudden energy spikes (delta) above the EMA
   - Cooldown prevents double-triggers (~300ms)
3. **LED response** — full brightness flash on beat, sharp decay to near-black between beats

### Audio Controls

| Control | Range | Description |
|---------|-------|-------------|
| **Sensitivity** | 0.2x – 3.0x | How strongly LEDs react |
| **Freq Bias** | -100 to +100 | ← More bass / More treble → |
| **Noise Floor** | 0 – 80 | Suppresses ambient noise |
| **Beat Mode** | On/Off | Beat detection vs raw frequency |

## Color Palettes

11 presets with live preview:

Gaming, Red/Blue, Neon, Sunset, Ocean, Forest, Chill, Fire, Christmas, Purple, Rainbow

Plus a custom palette editor — add/remove colors, change individual values, apply on the fly.

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `Space` | Stop animation |
| `O` | Turn off all LEDs |
| `R` | Random colors |

## API Reference

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/status` | Full status (servers, animation, brightness, palette) |
| `GET` | `/api/servers` | List OpenRGB servers + connection status |
| `PUT` | `/api/servers/:name` | Update server host/port |
| `GET` | `/api/devices` | List all devices across all servers |
| `PUT` | `/api/color` | Set static color on all devices |
| `PUT` | `/api/off` | Turn off all devices |
| `PUT` | `/api/random` | Random colors on all |
| `GET` | `/api/brightness` | Get brightness |
| `PUT` | `/api/brightness` | Set brightness (0-100) |
| `GET` | `/api/palette` | Get current palette |
| `PUT` | `/api/palette` | Set palette (min 2 colors) |
| `GET` | `/api/effects` | List all effects + current + speed |
| `POST` | `/api/effects/:name` | Start an animation effect |
| `POST` | `/api/effects/stop` | Stop current animation |
| `POST` | `/api/audio` | Send audio frequency bands |
| `GET` | `/api/audio/settings` | Get audio settings |
| `PUT` | `/api/audio/settings` | Update audio settings |

## OpenRGB SDK Notes

- **One TCP client per server** — connecting a second client kicks the first (ECONNRESET)
- **Handshake required** — protocol version exchange + client name on connect
- **Fire-and-forget commands** — `updateLeds`/`updateZoneLeds` don't return data
- **`{red, green, blue}` objects** — NOT hex integers (common mistake with the SDK)
- **Linux needs root** — `sudo openrgb --server --server-port 6742`
- **Windows needs admin** — right-click → Run as Administrator

## Troubleshooting

### LEDs flickering/strobing on ASUS motherboard
Close Armoury Crate and all ASUS RGB software. They fight with OpenRGB for USB HID control.

### Can't connect to remote OpenRGB server
- Check the server is running: `openrgb --server --server-port 6742`
- Check firewall allows port 6742
- On Linux, check OpenRGB has root: `sudo openrgb --server`
- On Windows, check it's running as Administrator

### Microphone denied on mobile
- You must use **HTTPS** — HTTP blocks `getUserMedia` on mobile browsers
- Accept the self-signed certificate warning
- Check browser settings allow microphone for the site

### Addressable LED zones show 0 LEDs
Resize the zones in the OpenRGB GUI to match your actual hardware:
- Right-click device → Resize Zone → Set LED count

## License

MIT
