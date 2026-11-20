# Sourced by CI and the Linux release builder. The pinned Node/Wine images
# have no Go toolchain. Keep the verified compiler inside the temporary build.
if ! command -v go >/dev/null; then
  if [ "$(uname -sm)" != "Linux x86_64" ]; then
    echo "Install Go 1.25 or newer to build the folder helper." >&2
    exit 1
  fi
  go_build_dir="$(mktemp -d)"
  curl --proto '=https' --tlsv1.2 -fsSL https://dl.google.com/go/go1.27.4.linux-amd64.tar.gz -o "$go_build_dir/go.tar.gz"
  (cd "$go_build_dir" && echo '7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840  go.tar.gz' | sha256sum -c - && tar -xzf go.tar.gz)
  export PATH="$go_build_dir/go/bin:$PATH"
fi
