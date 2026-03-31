# Chikku Electron — Local Development Setup

**Hotel Saigon Chatbot Desktop App** (Electron + Whisper STT + Edge-TTS)

---

## What This App Does

A voice-enabled hotel chatbot desktop application. It:
- Records voice via microphone → transcribes with Whisper (offline, runs locally)
- Sends text to a backend API (saigonbot server)
- Reads back the response using Text-to-Speech (Edge-TTS neural voice)

---

## Prerequisites

### Required
| Tool | Version | Install |
|------|---------|---------|
| Node.js | 18+ | https://nodejs.org or `brew install node` |
| npm | 9+ | Comes with Node.js |
| Python 3 | 3.8+ | https://python.org or `brew install python` |
| cmake | Any | `brew install cmake` (macOS) / `sudo apt install cmake` (Linux) / winget (Windows) |
| C++ compiler | Any | Xcode CLI Tools (macOS) / `build-essential` (Linux) / Visual Studio Build Tools (Windows) |

### macOS — Install build tools
```bash
xcode-select --install      # Xcode CLI tools (C++ compiler)
brew install cmake node     # cmake + Node.js
```

### Ubuntu / Debian — Install build tools
```bash
sudo apt update
sudo apt install -y build-essential cmake nodejs npm python3 python3-pip
sudo apt install -y mpg123 alsa-utils    # audio playback
```

### Windows — Install build tools

> **Use PowerShell or Command Prompt as Administrator for all steps below.**

**Step 1 — Install Node.js**
Download and install from https://nodejs.org (LTS version). npm is included.

**Step 2 — Install Python 3**
Download from https://python.org. During install, check **"Add Python to PATH"**.

**Step 3 — Install Visual Studio Build Tools (C++ compiler)**

This is required to compile the Whisper native module.

Option A — Automated (recommended):
```powershell
# Run in PowerShell as Administrator
winget install Microsoft.VisualStudio.2022.BuildTools
```
Then launch **Visual Studio Installer**, click **Modify** on Build Tools, and ensure **"Desktop development with C++"** workload is checked.

Option B — Manual: Download from https://visualstudio.microsoft.com/visual-cpp-build-tools/ and select **"Desktop development with C++"**.

**Step 4 — Install cmake**
```powershell
winget install Kitware.CMake
```
Or download from https://cmake.org/download — select **"Add CMake to system PATH"** during install.

**Step 5 — Verify everything is installed**

Open a new PowerShell window (important — to pick up updated PATH) and run:
```powershell
node --version     # should print v18.x or higher
npm --version      # should print 9.x or higher
python --version   # should print 3.x
cmake --version    # should print cmake version ...
```

---

## One-Time Setup (First Time Only)

### Step 1 — Clone / Navigate to the project
```bash
cd /path/to/chikku_electron
```

### Step 2 — Run the automated setup script

**macOS / Linux:**
```bash
chmod +x install.sh
./install.sh
```

**Windows:** The `install.sh` script does not run on Windows. Follow the [Windows Manual Setup](#windows-manual-setup) section below instead.

This script does the following automatically:
- Installs npm dependencies
- Downloads and compiles the Whisper speech-to-text model (`small.en` by default)
- Installs `edge-tts` (Python pip package) for neural text-to-speech
- On Linux: downloads Piper TTS binary + voice model
- Copies `.env.example` → `.env` if not already present

> **Note:** The Whisper model compilation takes 3–10 minutes on first run. This is a one-time step.

---

## Manual Setup (if `install.sh` fails)

Do these steps manually if the script encounters errors:

```bash
# 1. Install npm dependencies
npm install

# 2. Download and compile Whisper model
npm run setup

# 3. Install edge-tts (Python TTS engine)
pip3 install edge-tts

# 4. Create your .env file
cp .env.example .env      # macOS/Linux
copy .env.example .env    # Windows (Command Prompt)
```

---

## Windows Manual Setup

Since `install.sh` is a bash script, Windows developers must run these steps manually in **PowerShell or Command Prompt** (no admin required after prerequisites are installed).

### Step 1 — Install npm dependencies
```powershell
npm install
```

> If this fails with a native compilation error, make sure Visual Studio Build Tools and cmake are installed (see Prerequisites above), then open a **new terminal** and retry.

### Step 2 — Download and compile Whisper model
```powershell
npm run setup
```

This downloads the `small.en` Whisper model and compiles the native binary. It takes **3–10 minutes** on first run. You will see cmake build output — this is normal.

### Step 3 — Install edge-tts
```powershell
pip install edge-tts
```

Verify it works:
```powershell
edge-tts --text "Hello" --voice en-IN-NeerjaExpressiveNeural --write-media test.mp3
```

### Step 4 — Create your .env file
```powershell
copy .env.example .env
```

Then open `.env` in any text editor and set `API_BASE_URL` to your backend server address.

### Step 5 — Start the app
```powershell
npm run dev     # development mode
# or
npm start       # production mode
```

---

## Configure the Environment

Edit the `.env` file to point to your backend API:

```bash
# Open .env and update:
API_BASE_URL=http://127.0.0.1:8000    # URL of the running saigonbot API server
```

### Full `.env` options

```env
# --- Backend API ---
API_BASE_URL=http://127.0.0.1:8000    # saigonbot API URL (required)
API_TIMEOUT=180                        # seconds to wait for API response
API_RETRY_ATTEMPTS=3                   # auto-retry on failure
API_RETRY_DELAY=2                      # seconds between retries

# --- Text-to-Speech ---
TTS_VOICE=en-IN-NeerjaExpressiveNeural # Microsoft Edge neural voice
TTS_RATE=-5%                           # speech speed (-50% slower, +50% faster)

# --- Speech-to-Text ---
WHISPER_MODEL=small.en                 # tiny.en | base.en | small.en | medium.en

# --- Window ---
WINDOW_WIDTH=1024
WINDOW_HEIGHT=600
FULLSCREEN_MODE=false

# --- Dev Mode (uncomment to enable verbose logs) ---
# ELECTRON_DEV=true
```

> **WHISPER_MODEL sizes** (accuracy vs speed tradeoff):
> - `tiny.en` — fastest, lower accuracy
> - `base.en` — good balance for fast machines
> - `small.en` — **recommended** (best accuracy/speed balance)
> - `medium.en` — highest accuracy, slower on older hardware

---

## Start the App

### Development mode (with debug logs in console)
```bash
npm run dev
```

### Production mode (no extra logs)
```bash
npm start
```

The Electron window will open. On first launch it will:
1. Show a 5-second splash screen
2. Load and warm up the Whisper model (~5–15 seconds)
3. Connect to the API server
4. Show the chat interface once ready

---

## Backend API Requirement

The app **requires** the `saigonbot` API server to be running. The app will show an error on the loading screen if it cannot reach the API.

Make sure the saigonbot server is running before starting the Electron app:
```bash
# Expected endpoints:
POST /health            # → { status: "healthy" }
POST /conversation/new  # → { conversation_id: "..." }
POST /chat/text         # → { response: "...", items: [...] }
```

Set `API_BASE_URL` in `.env` to wherever the API is running (local machine, LAN IP, or remote server).

---

## Project Structure

```
chikku_electron/
├── main.js              # Electron main process — app lifecycle, IPC handlers
├── preload.js           # Security bridge between main and renderer
├── .env                 # Your local config (do not commit)
├── .env.example         # Config template
├── install.sh           # One-time setup script
│
├── renderer/            # Frontend UI (runs in Chromium)
│   ├── index.html       # App HTML (splash → loading → chat)
│   ├── renderer.js      # UI logic, audio recording, message rendering
│   └── styles.css       # Dark theme styling
│
├── src/                 # Backend services (Node.js, main process)
│   ├── api-client.js    # HTTP calls to saigonbot API
│   ├── logger.js        # Logging (electron-log)
│   ├── session-manager.js  # Persists conversation state to disk
│   ├── tts-engine.js    # Text-to-speech (Edge-TTS / say / espeak fallback)
│   └── whisper-stt.js   # Whisper speech-to-text wrapper
│
├── scripts/
│   └── download-model.js   # Downloads Whisper model (run via npm run setup)
│
├── assets/
│   └── icon.png         # App icon
│
└── dist/                # Build output (generated, do not commit)
```

---

## How It Works (Architecture)

```
Microphone
    ↓
[Renderer] Web Audio API → 16kHz mono WAV
    ↓ IPC: stt:transcribe
[Main] Whisper CLI → transcribed text
    ↓ IPC: api:send-message
[Main] Axios → saigonbot API
    ↓ IPC: response
[Renderer] Show chat message
    ↓ IPC: tts:speak
[Main] Edge-TTS / say → audio playback
```

---

## Troubleshooting

### Whisper model not found / STT not working
```bash
npm run setup    # re-download and compile the model
```

### edge-tts not found (TTS silent)
```bash
pip3 install edge-tts
# or
pip install edge-tts
```

### Cannot connect to API
- Confirm saigonbot server is running
- Check `API_BASE_URL` in `.env` matches the server address
- Try opening the URL in a browser: `http://127.0.0.1:8000/health`

### Linux: no audio playback
```bash
sudo apt install mpg123 alsa-utils
```

### macOS: microphone permission denied
- Go to System Preferences → Privacy & Security → Microphone → allow Terminal (or Electron)

### npm install fails (native module compilation error)
```bash
# macOS:
xcode-select --install
# Linux:
sudo apt install build-essential cmake
```

```powershell
# Windows: ensure Visual Studio Build Tools are installed with "Desktop development with C++"
# Then open a NEW terminal and retry npm install
npm install
```

### Windows: `edge-tts` command not found after install
Python scripts folder may not be in PATH. Add it:
```powershell
# Find the scripts path:
python -c "import sysconfig; print(sysconfig.get_path('scripts'))"
# Add that path to your system PATH via System Properties → Environment Variables
```

### Windows: Whisper binary not found after `npm run setup`
The compiled binary is at:
```
node_modules\nodejs-whisper\cpp\whisper.cpp\build\bin\Release\whisper-cli.exe
```
If it doesn't exist, cmake or the C++ compiler failed silently. Re-run with:
```powershell
npm run setup
```
And check the output for cmake errors.

### Windows: microphone not working
- Go to Settings → Privacy & Security → Microphone → allow Desktop apps

### Check logs
Logs are written to:
- **macOS**: `~/Library/Logs/Chikku/main.log`
- **Linux**: `~/.config/Chikku/logs/main.log`
- **Windows**: `%APPDATA%\Chikku\logs\main.log`

---

## Build for Distribution (optional)

```bash
# macOS (.dmg)
npm run build:mac

# Linux x86_64 (.AppImage + .deb)
npm run build:linux

# Linux ARM64 (Raspberry Pi 4, Jetson)
npm run build:linux-arm64
```

Output goes to the `dist/` folder.

---

## Quick Reference

| Task | macOS / Linux | Windows |
|------|--------------|---------|
| First-time setup | `./install.sh` | See Windows Manual Setup section |
| Install dependencies | `npm install` | `npm install` |
| Download Whisper model | `npm run setup` | `npm run setup` |
| Install edge-tts | `pip3 install edge-tts` | `pip install edge-tts` |
| Create .env | `cp .env.example .env` | `copy .env.example .env` |
| Start (dev mode) | `npm run dev` | `npm run dev` |
| Start (prod mode) | `npm start` | `npm start` |
| Build macOS app | `npm run build:mac` | — |
| Build Linux app | `npm run build:linux` | — |
| Log file location | `~/Library/Logs/Chikku/` | `%APPDATA%\Chikku\logs\` |

tewt
