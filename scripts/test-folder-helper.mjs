import { execFileSync } from "node:child_process";
import { buildFolderHelper } from "./folder-helper.mjs";

export default function setup() {
  execFileSync("go", ["test", "."], {
    cwd: "native/folders",
    stdio: "inherit",
  });
  buildFolderHelper();
}
