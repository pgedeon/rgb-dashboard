# RGB Dashboard

Unified RGB lighting control across multiple machines via OpenRGB.

## Features
- **Multi-server** — control devices across multiple OpenRGB servers from one dashboard
- **31 animation effects** — palette-driven, with live previews
- **Audio reactive mode** — beat detection via browser microphone
- **11 color palettes** + custom palette editor
- **HTTPS** — required for mobile mic access
- **Mobile responsive** — works on phone/tablet

## Setup

### Prerequisites
- [Node.js](https://nodejs.org/) 18+
- [OpenRGB](https://openrgb.org/) running on each machine (with admin/root permissions)

### Install
```bash
npm install express openrgb-sdk
```

### Configure servers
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

### Systemd service
```ini
[Unit]
Description=RGB Dashboard
After=network.target

[Service]
Type=simple
User=pgedeon
WorkingDirectory=/home/pgedeon/rgb-dashboard
ExecStart=/usr/bin/node /home/pgedeon/rgb-dashboard/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

## Audio Reactive Mode
Enable microphone in the dashboard UI. Beat detection focuses on sub-bass frequencies (0-500Hz) with:
- Exponential moving average for adaptive threshold
- Beat cooldown to prevent double-triggers
- Adjustable sensitivity, frequency bias, and noise floor

## License
MIT
