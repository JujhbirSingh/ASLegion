// Copies CesiumJS workers, styles and bundled imagery into public/c so they are served locally.
import { cpSync, existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const from = join(root, "node_modules/cesium/Build/Cesium");
const to = join(root, "public/c");
if (existsSync(to)) rmSync(to, { recursive: true });
for (const dir of ["Assets", "ThirdParty", "Workers", "Widgets"]) cpSync(join(from, dir), join(to, dir), { recursive: true });
