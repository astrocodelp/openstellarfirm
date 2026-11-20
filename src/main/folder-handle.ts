import { execFile } from "node:child_process";
import { join } from "node:path";

/** The helper uses os.Root for operations Node cannot express relative to a directory handle. */
export function folderOperation(
  op: "list" | "read" | "save",
  root: string,
  path: string,
  content?: string | Uint8Array,
): Promise<Buffer> {
  const name = process.platform === "win32" ? "folders.exe" : "folders";
  const executable =
    process.resourcesPath && __dirname.includes("app.asar")
      ? join(process.resourcesPath, "folder-helper", name)
      : join(
          __dirname,
          "../..",
          "dist",
          "folder-helper",
          process.platform,
          process.arch,
          name,
        );
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      [op, root, path || "."],
      { encoding: "buffer", maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr.toString() || "unavailable"));
        else resolve(stdout);
      },
    );
    // A rejected operation can close stdin before the content is consumed.
    child.stdin?.on("error", () => {});
    child.stdin?.end(content);
  });
}
