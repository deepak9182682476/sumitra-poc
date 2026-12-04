# Quick Setup & Team Deployment Guide

This guide provides step-by-step instructions for team members to deploy, configure, run, and validate the **RTSP Streaming Gateway** on a new machine (Linux, macOS, or Windows with WSL).

---

## 📋 1. Prerequisites

### System Dependency: FFmpeg
The streaming server requires FFmpeg installed on the host system.

- **Ubuntu / Debian**:
  ```bash
  sudo apt update && sudo apt install -y ffmpeg
  ```
- **RHEL / CentOS / Rocky Linux**:
  ```bash
  sudo dnf install -y epel-release && sudo dnf install -y ffmpeg
  ```
- **macOS (Homebrew)**:
  ```bash
  brew install ffmpeg
  ```
- **Verify installation**:
  ```bash
  ffmpeg -version
  ```

---

## 🐍 2. Setting up Python & Virtual Environment

Python 3.9 to 3.12 is recommended.

### Option A: Standard Python `venv` (Recommended for team deployment)
```bash
# 1. Navigate to the project root directory
cd streaming_server

# 2. Create a clean virtual environment
python3 -m venv venv

# 3. Activate the virtual environment
source venv/bin/activate

# 4. Upgrade pip and install dependencies
pip install --upgrade pip
pip install -r requirements.txt
```

### Option B: Conda Environment
```bash
# 1. Create and activate a conda environment
conda create -n streaming_server python=3.10 -y
conda activate streaming_server

# 2. Install dependencies
pip install -r requirements.txt
```

---

## ⚙️ 3. Configuring Cameras (`config.json`)

Edit `config.json` to specify your camera feeds:

```json
{
    "cameras": {
        "connection_details": {
            "12.12.12.12": "input_videos/fight4.mp4",
            "192.168.1.101": "rtsp://admin:password@192.168.1.101:554/stream1",
            "192.168.1.102": "rtsp://admin:password@192.168.1.102:554/stream1"
        }
    },
    "video_stream": {
        "width": 1280,
        "height": 720,
        "fps": 25,
        "jpeg_quality": 85,
        "sleep_interval_after_each_frame_of_recorded_videos": 0.04,
        "connection_retry": true
    },
    "application": {
        "app_host": "0.0.0.0",
        "app_port": "5004"
    }
}
```

- **`12.12.12.12`**: Out-of-the-box offline mock feed (`fight4.mp4`). Use this to test immediately without a physical camera!
- **`app_host`**: `"0.0.0.0"` allows access from localhost and remote machines on your network.
- **`app_port`**: Port number (default `5004`).

---

## ▶️ 4. Running the Server

Make sure your virtual environment is activated (`source venv/bin/activate`), then run:

```bash
python src/app.py
```

You should see log output similar to:
```
[INFO] [App] Starting Streaming Gateway server on 0.0.0.0:5004
 * Running on all addresses (0.0.0.0)
 * Running on http://127.0.0.1:5004
```

---

## 🧪 5. Validation & Testing Commands

Open a new terminal window to test and validate:

### Test 1: Automated Validation Script
Run the included verification script:
```bash
python validate_stream.py
```
This script checks FFmpeg, verifies `config.json`, tests the status endpoint, and verifies frame reception.

### Test 2: Check Gateway Status (Diagnostics API)
```bash
curl -X GET "http://127.0.0.1:5004/status"
```
Response will list all cameras and frame health:
```json
{
  "cameras": {
    "12.12.12.12": {
      "has_frame": true,
      "seconds_since_last_frame": 0.04,
      "thread_alive": true,
      "url": "input_videos/fight4.mp4"
    }
  }
}
```

### Test 3: View Stream in Web Browser
Open your browser and navigate to:
```
http://localhost:5004/stream?ip=12.12.12.12
```
You will immediately see the continuous video stream in your browser.

### Test 4: Single Snapshot Endpoint (Base64 JPEG)
```bash
curl -s "http://127.0.0.1:5004/get_image?ip=12.12.12.12" | head -c 100
```

---

## 🚀 6. Production Deployment (Background Service)

### Option A: Using PM2 (Node Process Manager)
```bash
# Install PM2 if not installed
npm install -g pm2

# Start server using the virtualenv python
pm2 start src/app.py --name "streaming-gateway" --interpreter $(pwd)/venv/bin/python

# View logs
pm2 logs streaming-gateway

# Set to auto-start on system reboot
pm2 startup
pm2 save
```

### Option B: Using systemd Service (Linux) — used on site (V7)
The ready unit file is `streaming-gateway.service` in this folder (user `ubuntu`, folder
`/home/ubuntu/Documents/Sunderban/bhuj_poc/streaming_server 1`, site config `config.site.json`,
`Restart=always`, `RestartSec=2`, `KillMode=control-group` so FFmpeg stops with the server).
Stop any pm2 / terminal copy first, then:
```bash
sudo cp "streaming-gateway.service" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now streaming-gateway
journalctl -u streaming-gateway -f
```
The generic example below is kept for reference.

Create `/etc/systemd/system/streaming-gateway.service`:
```ini
[Unit]
Description=RTSP Streaming Gateway Server
After=network.target

[Service]
User=vamshi
WorkingDirectory=/path/to/streaming_server
ExecStart=/path/to/streaming_server/venv/bin/python src/app.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```
Enable and start:
```bash
sudo systemctl daemon-reload
sudo systemctl enable streaming-gateway
sudo systemctl start streaming-gateway
sudo systemctl status streaming-gateway
```

---

## 🎞️ 7. Site config, SD / HD, NO VIDEO (integrator review, 4 Dec 2026)
- `config.json` keeps every earlier entry (mock videos included) and adds the named sources
  `eo`, `ir`, `uav`, `office-day` and the test keys `eo-rec`, `ir-rec`, `uav-rec`.
- `config.site.json` is the site copy: `eo`, `ir`, `uav` only, `app_host` 0.0.0.0.
  Start it with `python3 src/app.py --config config.site.json` (or `SG_CONFIG=config.site.json`).
  Do not copy `test_api/` or `input_videos/` to the site.
- `GET /stream?ip=<key>&q=sd|hd` (default sd). One FFmpeg / camera connection per source whatever is
  shown: FFmpeg decodes at the camera's own size; SD (up to 720 lines, JPEG 80) and HD (native, JPEG 92)
  are encoded in Python only while a client of that quality is connected (`sd_height`,
  `sd_jpeg_quality`, `hd_jpeg_quality` in `video_stream`).
- `/status` now also gives `native_size`, `sd_size`, `clients` per quality and `transport`; URLs are
  shown with `<REDACTED>@` if they carry a login. The UI asks it every 2 s and shows NO VIDEO over a
  picture whose source has had no frame for more than 3 s.
- FFmpeg warnings/errors are in the log at WARNING (one line per 10 s per source, the rest counted).
- RTSP: TCP first; after 3 failed connects UDP is tried once and kept while it works.

### Testing without cameras (recorded videos as real RTSP, MediaMTX)
```bash
./mediamtx                                     # default config, RTSP on :8554
ffmpeg -re -stream_loop -1 -i day.mp4     -c copy -f rtsp rtsp://127.0.0.1:8554/eo
ffmpeg -re -stream_loop -1 -i thermal.mp4 -c copy -f rtsp rtsp://127.0.0.1:8554/ir
ffmpeg -re -stream_loop -1 -i uav.mp4     -c copy -f rtsp rtsp://127.0.0.1:8554/uav
```
Then use `?ip=eo-rec` / `ir-rec` / `uav-rec` (config.ts has the test lines, commented).
Count the server's own FFmpeg with `pgrep -fc "^ffmpeg .*rawvideo"` (anchored, so the shell running
pgrep is not counted).

---

## 🔍 Troubleshooting

| Issue | Solution |
| :--- | :--- |
| `ffmpeg: command not found` | Install FFmpeg via `sudo apt install ffmpeg`. |
| Port 5004 already in use | Change `app_port` in `config.json` to another port (e.g. `5005`). |
| Stream stalls or freezes | Gateway has an automatic watchdog (6s timeout) that auto-restarts the stream over TCP without dropping client sockets. |
| Camera credentials special characters | If your RTSP password contains `@` or `:`, URL-encode them (e.g., `@` becomes `%40`). |
