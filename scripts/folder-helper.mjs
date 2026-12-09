import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

export function buildFolderHelper(
  platform = process.platform,
  arch = process.arch,
) {
  const goos = { darwin: "darwin", linux: "linux", win32: "windows" }[platform];
  const goarch = { arm64: "arm64", x64: "amd64", ia32: "386" }[arch];
  if (!goos || !goarch) throw new Error("Unsupported folder helper target");
  const dir = resolve("dist/folder-helper", platform, arch);
  mkdirSync(dir, { recursive: true });
  execFileSync(
    "go",
    [
      "build",
      "-trimpath",
      "-ldflags=-s -w",
      "-o",
      resolve(dir, platform === "win32" ? "folders.exe" : "folders"),
      ".",
    ],
    {
      cwd: "native/folders",
      env: { ...process.env, CGO_ENABLED: "0", GOOS: goos, GOARCH: goarch },
      stdio: "inherit",
    },
  );
}

// electron-builder invokes this for each individual target architecture.
export default function beforePack(context) {
  const arch = ["ia32", "x64", "armv7l", "arm64", "universal"][context.arch];
  buildFolderHelper(context.electronPlatformName, arch);
}
