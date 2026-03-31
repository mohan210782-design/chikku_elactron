#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Chikku Electron — System Setup Script
# Run this ONCE before starting the app:
#   chmod +x install.sh && ./install.sh
#
# Supported platforms:
#   macOS (Intel + Apple Silicon)
#   Linux x86_64 (Ubuntu/Debian)
#   Raspberry Pi 4  (arm64 / armv7l)
#   NVIDIA Jetson   (arm64)
# ─────────────────────────────────────────────────────────────────────────────

set -e

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

info()    { echo -e "${CYAN}[INFO]${NC} $*"; }
success() { echo -e "${GREEN}[OK]${NC}   $*"; }
warn()    { echo -e "${YELLOW}[WARN]${NC} $*"; }
error()   { echo -e "${RED}[ERR]${NC}  $*"; exit 1; }

# ── Detect platform ───────────────────────────────────────────────────────────
OS="$(uname -s)"
ARCH="$(uname -m)"

info "Platform: $OS / $ARCH"

# ── Helper: check if a command exists ─────────────────────────────────────────
has() { command -v "$1" &>/dev/null; }

# ─────────────────────────────────────────────────────────────────────────────
# 1. Node.js
# ─────────────────────────────────────────────────────────────────────────────
echo ""
info "Checking Node.js..."
if has node; then
    NODE_VER=$(node -v)
    success "Node.js $NODE_VER found"
else
    warn "Node.js not found — installing..."
    if [ "$OS" = "Darwin" ]; then
        has brew || error "Homebrew not found. Install it first: https://brew.sh"
        brew install node
    elif has apt-get; then
        curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
        sudo apt-get install -y nodejs
    else
        error "Cannot auto-install Node.js on this platform. Install manually: https://nodejs.org"
    fi
    success "Node.js installed: $(node -v)"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 2. Build tools: cmake + make + C++ compiler
#    Required by nodejs-whisper to compile whisper.cpp
# ─────────────────────────────────────────────────────────────────────────────
echo ""
info "Checking build tools (cmake, make, g++)..."

if [ "$OS" = "Darwin" ]; then
    # macOS — Xcode Command Line Tools + Homebrew cmake
    if ! has make || ! has clang; then
        warn "Xcode Command Line Tools not found — installing..."
        xcode-select --install 2>/dev/null || true
        echo "  If a dialog appeared, complete the installation then re-run this script."
        read -r -p "  Press Enter once Xcode CLT installation is complete..."
    fi

    if ! has cmake; then
        warn "cmake not found — installing via Homebrew..."
        has brew || error "Homebrew not found. Install it: https://brew.sh"
        brew install cmake
    fi
    success "Build tools ready (clang + cmake)"

elif has apt-get; then
    # Debian/Ubuntu/Raspberry Pi OS/Jetson
    MISSING_PKGS=()
    has cmake || MISSING_PKGS+=(cmake)
    has make  || MISSING_PKGS+=(make)
    has g++   || MISSING_PKGS+=(g++)

    if [ ${#MISSING_PKGS[@]} -gt 0 ]; then
        warn "Installing: ${MISSING_PKGS[*]}"
        sudo apt-get update -qq
        sudo apt-get install -y "${MISSING_PKGS[@]}"
    fi
    success "Build tools ready"

else
    # Fallback check
    has cmake || error "cmake not found. Install it manually then re-run this script."
    has make  || error "make not found. Install build tools then re-run this script."
    success "Build tools found"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 3. npm install
# ─────────────────────────────────────────────────────────────────────────────
echo ""
info "Installing npm dependencies..."
npm install
success "npm dependencies installed"

# ─────────────────────────────────────────────────────────────────────────────
# 4. Download + compile Whisper model
# ─────────────────────────────────────────────────────────────────────────────
echo ""
info "Downloading and compiling Whisper model (this may take a few minutes)..."
npm run setup
success "Whisper model downloaded"

# ─────────────────────────────────────────────────────────────────────────────
# 5. Text-to-Speech setup
# ─────────────────────────────────────────────────────────────────────────────
echo ""
info "Setting up Text-to-Speech..."

# Install edge-tts on all platforms (Microsoft NeerjaNeural — South Indian lady voice)
if has pip3; then
    info "Installing edge-tts (Microsoft neural TTS)..."
    pip3 install edge-tts --quiet && success "edge-tts installed" || warn "edge-tts install failed — will use system TTS"
elif has pip; then
    pip install edge-tts --quiet && success "edge-tts installed" || warn "edge-tts install failed"
fi

if [ "$OS" = "Darwin" ]; then
    success "macOS: edge-tts (NeerjaNeural) primary, 'say' as offline fallback"

elif has apt-get; then
    # Linux / Raspberry Pi / Jetson — install Piper TTS
    TTS_DIR="tts"
    mkdir -p "$TTS_DIR"

    if [ ! -f "$TTS_DIR/piper" ]; then
        warn "Piper TTS not found — downloading..."

        # Pick the right binary for this architecture
        if [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; then
            PIPER_ARCHIVE="piper_linux_aarch64.tar.gz"
        elif [ "$ARCH" = "armv7l" ]; then
            PIPER_ARCHIVE="piper_linux_armv7l.tar.gz"
        else
            PIPER_ARCHIVE="piper_linux_x86_64.tar.gz"
        fi

        PIPER_URL="https://github.com/rhasspy/piper/releases/download/2023.11.14-2/${PIPER_ARCHIVE}"
        info "Downloading Piper binary: $PIPER_ARCHIVE"
        curl -L "$PIPER_URL" | tar -xz -C "$TTS_DIR" --strip-components=1
        chmod +x "$TTS_DIR/piper"
        success "Piper binary downloaded"
    else
        success "Piper binary already present"
    fi

    # Download voice model — lessac-high: best quality natural female voice
    if [ ! -f "$TTS_DIR/en_US-lessac-high.onnx" ]; then
        warn "Downloading Piper voice model (en_US-lessac-high ~63MB)..."
        VOICE_BASE="https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/high"
        curl -L -o "$TTS_DIR/en_US-lessac-high.onnx"      "${VOICE_BASE}/en_US-lessac-high.onnx"
        curl -L -o "$TTS_DIR/en_US-lessac-high.onnx.json" "${VOICE_BASE}/en_US-lessac-high.onnx.json"
        success "Voice model downloaded (lessac-high)"
    else
        success "Voice model already present"
    fi

    # Ensure aplay + mpg123 available for audio playback
    AUDIO_PKGS=()
    has aplay  || AUDIO_PKGS+=(alsa-utils)
    has mpg123 || AUDIO_PKGS+=(mpg123)
    if [ ${#AUDIO_PKGS[@]} -gt 0 ]; then
        sudo apt-get install -y "${AUDIO_PKGS[@]}"
    fi
    success "TTS ready — Piper neural voice (en_US-amy-medium)"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 7. Create symlink for whisper.cpp binary
#    nodejs-whisper expects ./main in the whisper.cpp root,
#    but cmake builds it to build/bin/main
# ─────────────────────────────────────────────────────────────────────────────
echo ""
info "Linking whisper binary..."
WHISPER_DIR="node_modules/nodejs-whisper/cpp/whisper.cpp"
if [ -f "$WHISPER_DIR/build/bin/whisper-cli" ]; then
    ln -sf build/bin/whisper-cli "$WHISPER_DIR/main"
    success "Whisper binary linked (build/bin/whisper-cli → ./main)"
elif [ -f "$WHISPER_DIR/build/bin/main" ]; then
    ln -sf build/bin/main "$WHISPER_DIR/main"
    success "Whisper binary linked (build/bin/main → ./main)"
elif [ -f "$WHISPER_DIR/main" ]; then
    success "Whisper binary already in place"
else
    warn "Whisper binary not found — compiling manually..."
    cmake -S "$WHISPER_DIR" -B "$WHISPER_DIR/build"
    cmake --build "$WHISPER_DIR/build" --config Release
    ln -sf build/bin/main "$WHISPER_DIR/main"
    success "Whisper binary compiled and linked"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 8. .env file
# ─────────────────────────────────────────────────────────────────────────────
echo ""
if [ ! -f ".env" ]; then
    cp .env.example .env
    warn ".env created from .env.example — edit API_BASE_URL if needed"
else
    success ".env already exists"
fi

# ─────────────────────────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}  Chikku setup complete!${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
echo "  1. Make sure the saigonbot API is running"
echo "  2. Check API_BASE_URL in .env matches the server IP"
echo "  3. Start the app:"
echo ""
echo -e "     ${CYAN}npm start${NC}"
echo ""
