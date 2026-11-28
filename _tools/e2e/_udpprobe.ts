import puppeteer from "puppeteer-core";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const url = "https://anabatic.gg/?shim=8787\https://anabatic.gg/?shim=8787&autopilot=1&room=udpprobeautopilot=1\https://anabatic.gg/?shim=8787&autopilot=1&room=udpproberoom=udpprobe";
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true,
  args: ["--use-angle=default", "--enable-gpu", "--disable-features=LocalNetworkAccessChecks", "--no-sandbox", "--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage();
page.on("console", (m) => { const t = m.text(); if (/UdpLane|udp|transport/i.test(t)) {console.log("[con]", t.slice(0, 160));} });
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
await new Promise((r) => setTimeout(r, 25000));
const diag = await page.evaluate((): unknown => (window as never as { __netdiag?: () => unknown }).__netdiag?.() ?? null);
console.log("diag:", JSON.stringify(diag)?.slice(0, 400));
const transport = await page.evaluate((): unknown => {
  const w = window as never as Record<string, unknown>;
  return w.__transport ?? null;
});
console.log("transport hook:", transport);
await browser.close();
