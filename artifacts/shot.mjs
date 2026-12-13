// Headless stills for review. Usage:
//   node artifacts/shot.mjs <outDir> '<json views>' [--ui]
// views: [{ name, pose:{x,z,yaw,speed}, cam:[x,y,z,rel], look:[x,y,z,rel], settle, state, w, h }]
// rel=1 means relative to the horse. Omit cam to keep the game's chase camera.
// state: a QA state name (ride, ger-door, interior, project-panel, project-list) instead of pose.
// --ui keeps the HTML overlay visible.
import { chromium } from "@playwright/test";
import fs from "node:fs";
const [outDir, viewsJson, ...flags] = process.argv.slice(2);
const views = JSON.parse(viewsJson);
const ui = flags.includes("--ui");
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
for (const v of views) {
  const page = await browser.newPage({ viewport: { width: v.w ?? 1280, height: v.h ?? 720 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(process.env.URL ?? "http://localhost:3300/?qa");
  await page.waitForFunction(() => window.__steppe && window.__THREE_GAME_TEST_HOOKS__, null, { timeout: 90000 });
  if (!ui) await page.addStyleTag({ content: ".labels, header, nav, .hud, [class*=minimap], [class*=hint], [class*=prompt] { display: none !important; }" });
  if (v.state) {
    await page.evaluate((s) => window.__THREE_GAME_TEST_HOOKS__.setState(s), v.state);
  } else if (v.pose) {
    await page.evaluate((p) => { const s = window.__steppe.store.getState(); s.setPaused(false); s.teleport(p); }, v.pose);
  }
  await page.waitForTimeout(v.settle ?? 1500);
  if (v.cam) {
    await page.evaluate(() => window.__steppe.store.getState().setPaused(true));
    await page.waitForTimeout(100);
    await page.evaluate(({ cam, look }) => {
      const { camera, riderPose: p } = window.__steppe;
      const r = (a) => [a[0] + (a[3] ? p.x : 0), a[1] + (a[3] ? p.y : 0), a[2] + (a[3] ? p.z : 0)];
      camera.position.set(...r(cam)); camera.lookAt(...r(look));
    }, { cam: v.cam, look: v.look });
    await page.waitForTimeout(300);
  }
  await page.screenshot({ path: `${outDir}/${v.name}.png` });
  if (errors.length) console.log(`${v.name} errors:`, errors.slice(0, 5).join("\n"));
  await page.close();
}
await browser.close();
console.log("saved to", outDir);
