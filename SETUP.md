# Chikku Electron — Local Development Setup

**Hotel Saigon Chatbot Desktop App** (Electron + Whisper STT + Edge-TTS)

---

## What This App Does

A voice-enabled hotel chatbot desktop application. It:
- Records voice via microphone → transcribes with Whisper (offline, runs locally)
- Detects which language was spoken (Tamil or English) and tells the backend
- Sends text to a backend API (saigonbot server)
- Reads back the response using Text-to-Speech (Edge-TTS neural voice), in a
  voice matching the answer's language

See [Multilingual (Tamil) Support](#multilingual-tamil-support) for what has to be
configured for the Tamil path to work.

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
# One voice speaks one language: TTS_VOICE is English, TTS_VOICE_<LANG> the rest.
TTS_VOICE=en-IN-NeerjaExpressiveNeural # Microsoft Edge neural voice
TTS_RATE=-5%                           # speech speed (-50% slower, +50% faster)
TTS_VOICE_TA=ta-IN-PallaviNeural       # Tamil (or ta-IN-ValluvarNeural)
TTS_RATE_TA=+0%                        # Indic voices are already slow

# --- Speech-to-Text ---
# Multilingual weights. The `.en` variants CANNOT decode any other language.
WHISPER_MODEL=small                    # tiny | base | small | medium
WHISPER_LANG=auto                      # auto-detect per utterance | en | ta

# --- Branding ---
WELCOME_LANGUAGE=en                    # language WELCOME_TEXT is written in

# --- Window ---
WINDOW_WIDTH=1024
WINDOW_HEIGHT=600
FULLSCREEN_MODE=false

# --- Dev Mode (uncomment to enable verbose logs) ---
# ELECTRON_DEV=true
```

> **WHISPER_MODEL sizes** (accuracy vs speed tradeoff):
> - `tiny` — fastest, lower accuracy
> - `base` — good balance for fast machines
> - `small` — **recommended** (best accuracy/speed balance)
> - `medium` — highest accuracy, slower on older hardware
>
> Measured on a Tamil clip (macOS, CPU, `-ng`), transcribing
> *"என்ன சர்வீஸ் வைத்திருக்கிறாய்?"*:
>
> | model | pinned `-l ta` | `auto` | result |
> |---|---|---|---|
> | `small` | 4–6s | 8s | `என்ன சர்வீத் …` (one syllable off) |
> | `medium` | 14s | 22s | `என்ன செர்வீஸ் …` (closer) |
>
> `medium` is measurably better on Tamil but 3x slower — too slow for a kiosk
> turn. Prefer `small` with the language **pinned**; that combination was correct
> on clean audio in every configuration tested.
>
> ⚠️ The `.en`-suffixed variants (`small.en`, …) are trained on English only and
> **cannot** transcribe another language — they return plausible English nonsense
> rather than an error, which is silent and hard to diagnose. Only use them on a
> site that is certain to be English-only, and set `WHISPER_LANG=en` to match.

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
[Main] Whisper CLI (-l auto) → { text, language }
    ↓ IPC: api:send-message-stream  { query, conversationId, language }
[Main] Axios → saigonbot API
    ↓ SSE: language → items → token… → done
[Renderer] Show chat message
    ↓ IPC: tts:speak  { text, language }
[Main] Edge-TTS voice for that language → audio playback
```

`language` is threaded through every stage because each one needs it: the backend
translates the question for retrieval and answers back in the same language, and
the TTS voice must match the answer or it mispronounces rather than fails.

---

## Multilingual (Tamil) Support

The kiosk takes a question in Tamil or English, and answers in whichever was
spoken. Three things have to line up — a mismatch in any one of them fails
*silently*, which is why each is called out here.

### 0. The language picker (do this first)

A pill in the top status bar shows the current language. Tapping it opens a grid
of every configured language, each labelled in its own script — a visitor scans
for **தமிழ்**, not for "TA". One tap selects; the choice survives a restart.

```env
# Display order. The FIRST entry is the default a fresh kiosk starts on.
KIOSK_LANGUAGES=en,hi,ta,bn,gu,ml,kn,te,pa,auto
```

| code | language | speech in | reply spoken |
|---|---|---|---|
| `en` | English | ✅ | ✅ |
| `hi` | हिन्दी Hindi | ✅ | ✅ |
| `ta` | தமிழ் Tamil | ✅ | ✅ |
| `bn` | বাংলা Bengali | ✅ | ✅ |
| `gu` | ગુજરાતી Gujarati | ✅ | ✅ |
| `ml` | മലയാളം Malayalam | ✅ | ✅ |
| `kn` | ಕನ್ನಡ Kannada | ✅ | ✅ |
| `te` | తెలుగు Telugu | ✅ | ✅ |
| `pa` | ਪੰਜਾਬੀ Punjabi | ✅ | ⚠️ **text only** |
| `auto` | detect per utterance | ✅ | follows what was detected |

`auto` is listed **last** deliberately: it is the fallback, not the default. See
below for why. A single-entry list hides the picker entirely.

⚠️ **Punjabi has no neural voice.** Microsoft ships no `pa-*` voice, so there is
nothing to configure — speech input and the on-screen reply work fully, but the
answer is only read aloud where an offline voice happens to be installed
(`espeak-ng -v pa` on Linux). The picker marks it *text only*. Pointing
`TTS_VOICE_PA` at another language's voice would mispronounce it, not fix it.

Every other language's voice was verified present in edge-tts and confirmed to
synthesise real audio.

**Pick a language rather than leaving AUTO.** Auto-detection is the single largest
source of recognition failures, and it fails catastrophically rather than gracefully: when it
picks English for a Tamil utterance, Whisper phonetically transliterates into
Latin letters — *"enna service vaithirukirai"* comes back as
*"unna enna mathirunsellam"* — and every stage after it is then working from
nonsense. Naming the language removes that risk entirely, and is also faster
because there is no detection pass (measured: 8s → 6s on `small`, 22s → 14s on
`medium`).

Pinning also lets the recogniser use only that language's vocabulary hint instead
of a concatenated bilingual one, which is more accurate for both.

Under `AUTO` the detected language and its confidence are logged
(`Whisper auto-detected: ta (p=0.97)`) — a low number there means detection is
the problem, not the model.

### Minor mis-transcription is tolerated

Getting a word slightly wrong is usually harmless, because the backend translates
the question to English *before* retrieval:

| transcribed | translated | result |
|---|---|---|
| `என்ன சேவைகள் வைத்திருக்கிறாய்?` | "What services do you have?" | 6 chunks, correct |
| `என்ன சர்வீத் வைத்திருக்கிறாய்?` (wrong) | "What service do you have?" | 6 chunks, correct |

So do not chase a perfect transcript. Chase the language being right.

### 1. A multilingual Whisper model

```env
WHISPER_MODEL=small     # NOT small.en
WHISPER_LANG=auto
```

The `.en` models are trained on an English-only subset and cannot decode another
language. They do not error — they emit plausible English. Asking
*"சிக்கு ரோபோட்டிக்ஸ் நிறுவனத்தின் தயாரிப்புகள் என்ன?"* under `small.en` with
`-l en` transcribes as *"Who is the founder of S-Robot, or the Chi-Robot?"* —
words lifted from the prompt, with nothing to indicate anything went wrong.

`WHISPER_LANG=auto` makes whisper.cpp detect per utterance. Pinning `en` forces
English decoding even with multilingual weights, producing the same failure.

The app logs an error at startup if these two contradict each other.

After changing the model, download it:

```bash
npm run setup           # reads WHISPER_MODEL from .env
```

### 2. A voice per language

```env
TTS_VOICE=en-IN-NeerjaExpressiveNeural
TTS_VOICE_TA=ta-IN-PallaviNeural
TTS_RATE_TA=+0%
```

An Edge neural voice speaks exactly one language. Tamil text sent to the English
voice is read as mispronounced Latin phonemes — again, no error. The voice is
selected per utterance from the language of the answer.

List what is available:

```bash
edge-tts --list-voices | grep ^ta-IN
```

Offline fallbacks are weaker here, and deliberately fail rather than mispronounce:

| Platform | Fallback | If missing |
|---|---|---|
| Linux / Pi | Piper via `PIPER_MODEL_<LANG>`, else `espeak-ng -v <code>` | espeak-ng ships all ten |
| macOS | `say` with a matching voice (Lekha, Vani, Piya, Kalpana, Veena, Soumya, Geeta, Gurdeep) | stays silent, logs how to install |
| Windows | a System.Speech voice for that culture | stays silent, logs how to install |

Only Lekha (Hindi) and Rishi (Indian English) are present on a stock macOS
install, so the offline path on a Mac covers Hindi and English and nothing else.

macOS voices install under System Settings › Accessibility › Spoken Content ›
System Voice › Manage Voices. These paths only matter when edge-tts is
unreachable — with internet, Edge TTS covers every language.

### 3. Vocabulary hints per script

```env
WHISPER_PROMPT=Welcome to Chikku Robotics. … What is the S-Robot, WatchGuard6S …
WHISPER_PROMPT_TA=வணக்கம். சிக்கு ரோபோட்டிக்ஸ் … S-Robot, WatchGuard6S …
```

The prompt *biases* recognition toward the words it contains. With the language
pinned, only that language's list is used. Under `AUTO` there is no opportunity to
choose one — detection happens in the same pass that consumes the prompt — so the
lists are concatenated and bias both languages at once, which is weaker for each.

⚠️ Do not put near-synonyms in the prompt. A list containing `சேவைகள்` made the
recogniser return `சேவைகள்` for audio that clearly said `சர்வீஸ்` — the bias
overrode what was actually spoken. List proper nouns, not general vocabulary.

Whisper caps the prompt at ~224 tokens and truncates from the **front**, so the
names that matter most go last. Tamil script costs roughly 3x the tokens of
English, so keep each list short. Brand names stay in Latin script because that is
how they are pronounced aloud.

### The greeting

The welcome message is spoken before any visitor has said anything, so its
language cannot be detected. If you translate `WELCOME_TEXT`, set
`WELCOME_LANGUAGE` to match or the English voice will read it.

### Filler speech

The short lines that cover silent stages ("one moment…") are per language. Only
English and Tamil have built-in defaults (`src/tts-engine.js`); add others with
`FILLER_<LANG>_<STAGE>`, pipe-separated:

```env
FILLER_HI_THINKING=एक पल…|देख रहा हूँ…
FILLER_BN_THINKING=এক মুহূর্ত…
```

A language with neither defaults nor overrides gets **no** filler rather than
English ones — silence is the lesser wrong. So the seven languages without
defaults are simply quiet during the gaps, which is correct but worth knowing
before someone reports it as a bug.

English is warmed at startup; another language is warmed after the first turn that
uses it, because synthesis in the main process is single-slot and warming mid-turn
would fight the answer for the child process.

### The backend half

The kiosk only detects the language and asks for a matching voice. Translation and
the answer language live in `saigonbot` — see its README's *Multilingual* section.
`MULTILINGUAL_ENABLED=false` there makes every turn English regardless of what
this app sends.

### Verifying it works

```bash
# 1. Generate Tamil speech and transcribe it back
edge-tts --voice ta-IN-PallaviNeural \
  --text "சிக்கு ரோபோட்டிக்ஸ் நிறுவனத்தின் தயாரிப்புகள் என்ன?" \
  --write-media /tmp/ta.mp3
ffmpeg -y -i /tmp/ta.mp3 -ar 16000 -ac 1 -c:a pcm_s16le /tmp/ta.wav

node -e "
const fs=require('fs'); require('dotenv').config();
const W=require('./src/whisper-stt.js');
new W().transcribe(fs.readFileSync('/tmp/ta.wav')).then(r=>console.log(r));
"
# expect: { text: 'சிக்கு ரோபோட்டிக்ஸ் …', language: 'ta' }
```

If `language` comes back `en` with Latin text, the model is an `.en` variant or
the language is pinned to English.

### Capturing real audio for diagnosis

Synthetic speech is much easier to recognise than a real voice in a room, so a
problem that only shows up in person needs the actual clip:

```env
SAVE_RECORDINGS=/tmp/chikku-recordings
```

Every turn then writes `<timestamp>_<lang>.wav` plus a `.txt` naming the model,
the language and the transcript. Off by default — a kiosk records the public, so
keeping that has to be deliberate. Turn it off once diagnosed.

---

## Display Orientation (portrait / vertical panels)

The UI ships two layouts.

| | Landscape | Portrait |
|---|---|---|
| arrangement | avatar left, chat right | avatar full-bleed, chat floats over its lower half |
| status bar | one row | two rows (clock/weather drop below) |
| built for | 1024×600 | any vertical panel — 1080×1920, 600×1024, 540×960 |

```env
DISPLAY_ORIENTATION=auto      # auto | landscape | portrait
```

- **`auto`** (default) — picks from the real window aspect ratio and re-picks on
  resize. A display rotated at the OS level therefore needs no configuration.
- **`landscape` / `portrait`** — forced, whatever shape the window is. Mainly for
  testing: it lets a landscape dev machine render the portrait layout, which
  `auto` would never choose. The app logs a warning when a forced orientation
  contradicts `WINDOW_WIDTH`/`WINDOW_HEIGHT`.

On a real kiosk leave it `auto` and set `WINDOW_WIDTH`/`WINDOW_HEIGHT` (or
`FULLSCREEN_MODE=true`) to match the panel.

### Why portrait suits the avatar

The avatar videos are **1080×1920** — already 9:16. Portrait is the orientation
the asset was cut for: on a 1080×1920 panel it renders 1:1 with no crop at all,
where landscape downscales it to roughly a third of its height. Other ratios
crop from the bottom (`object-position: center top`), so the face is never lost —
and the chat card covers the legs regardless.

### Testing it

```bash
# portrait, forced on whatever window — the quickest look
DISPLAY_ORIENTATION=portrait WINDOW_WIDTH=600 WINDOW_HEIGHT=1024 npm run dev

# 9:16, exactly matching the avatar asset
DISPLAY_ORIENTATION=auto WINDOW_WIDTH=540 WINDOW_HEIGHT=960 npm run dev

# landscape regression check
npm run dev
```

The log line `Orientation: portrait (DISPLAY_ORIENTATION=auto)` confirms what was
resolved and from what.

Under `auto` you can also just **drag-resize the window** past square and watch it
flip — that is a sufficient test of the rotated-display case.

Test with a conversation on screen, not an empty chat: an empty chat hides most
layout faults. Setting a long `WELCOME_TEXT` is the cheapest way to fill it.

### Tuning the composition

One number controls how the screen is divided:

```css
/* renderer/styles.css, in the PORTRAIT LAYOUT block */
--chat-overlay-h: 46%;   /* share of the viewport the chat card claims */
```

If the avatar's head sits too high or low on a particular panel, turn that. The
idle hint, the barge-in button and the avatar's bottom edge are all expressed
relative to it, so they follow automatically.

### How it is implemented

`DISPLAY_ORIENTATION` → constant in `main.js` → the existing `app:branding` IPC
payload → `initOrientation()` in `renderer.js`, which resolves `auto` and writes
`data-orientation="portrait"|"landscape"` on `<html>`. All the CSS keys off that
attribute.

It is an attribute rather than `@media (orientation: portrait)` for two reasons: a
forced layout contradicting the window shape cannot be expressed as a media query
at all, and the stylesheet is ID-heavy — `:root[data-orientation]` carries the
specificity to override rules like `#kiosk-status-bar` without `!important` or any
dependence on source order.

Every portrait declaration lives in one block at the end of `renderer/styles.css`.
`grep data-orientation renderer/styles.css` is the complete inventory, which is
what makes "landscape cannot regress" checkable by inspection.

---

## Troubleshooting

### Whisper model not found / STT not working
```bash
npm run setup    # re-download and compile the model
```

### Layout looks wrong / squashed on a vertical screen
The portrait layout was not selected. Check the log for the `Orientation:` line.
```bash
grep Orientation ~/Library/Logs/Chikku/main.log | tail -1
```
Under `auto` it follows the window's real aspect ratio, so a window that is still
wider than tall stays landscape — set `WINDOW_WIDTH`/`WINDOW_HEIGHT` to the panel,
or force it with `DISPLAY_ORIENTATION=portrait`.

### Tamil recognised as the wrong words entirely (Latin letters in the output)
Auto-detection picked English and transliterated phonetically. **Tap the language
pill in the status bar to pin தமிழ்** — this is the fix, and it is also faster
than detecting. Check the log for `Whisper auto-detected:` and its `p=` value.

### Tamil speech comes back as English words
The model is an English-only variant, or the language is pinned. Both fail
silently — Whisper emits plausible English rather than an error.
```bash
grep -E 'WHISPER_MODEL|WHISPER_LANG' .env
# want: WHISPER_MODEL=small   (no .en suffix)
#       WHISPER_LANG=auto
npm run setup    # download the multilingual weights after changing the model
```
The app logs an error at startup when these two contradict each other; check the
log file (see Quick Reference) for `is English-only but WHISPER_LANG=`.

### Tamil text is read aloud in a mangled English accent
No Tamil voice was selected. An Edge voice speaks exactly one language.
```bash
grep TTS_VOICE_TA .env               # want: ta-IN-PallaviNeural
edge-tts --list-voices | grep ^ta-IN  # confirm the voice exists
```

### Reply is in Tamil but no filler speech plays
Expected on the first Tamil turn — that language's clips are warmed after the turn
ends, not during it. From the second turn on they play. A language with no filler
phrases configured stays silent by design rather than speaking English ones.

### Answer comes back in English even though Tamil was recognised
The kiosk side is working (check the log for `STT result [ta]`); the backend is
not answering in Tamil. Check `MULTILINGUAL_ENABLED=true` in **saigonbot's**
`.env`, and that `GET /stats` lists `ta` under `supported_languages`.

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
| List Tamil TTS voices | `edge-tts --list-voices \| grep ^ta-IN` | same |
| Preview portrait layout | `DISPLAY_ORIENTATION=portrait WINDOW_WIDTH=600 WINDOW_HEIGHT=1024 npm run dev` | same |

tewt
