const fs = require("fs");
const text = fs.readFileSync("C:/temp/vip1.m3u8", "utf-8");

// Read source and strip IIFE in regex via direct call
import("./src/utils/m3u8-ad-strip/index.ts").then(({ stripM3u8Ads }) => {
  const stripped = stripM3u8Ads(text, {
    baseUrl: "https://vip1.lz-cdn1.com/20220428/3588_f2c53b3d/1200k/hls/mixed.m3u8",
    hostname: "vip1.lz-cdn1.com",
    rewriteUri: (l) => l,
    logTag: "check",
  });
  console.log("stripped has aef2af8bab8000000.ts:", stripped.includes("aef2af8bab8000000.ts"));
  console.log("stripped has aef2af8bab8000030.ts:", stripped.includes("aef2af8bab8000030.ts"));
  console.log("stripped has aef2af8bab8000065.ts:", stripped.includes("aef2af8bab8000065.ts"));
  console.log("stripped has aef2af8bab8001189.ts:", stripped.includes("aef2af8bab8001189.ts"));
  console.log("\nFirst 30 stripped lines:");
  stripped.split("\n").slice(0, 30).forEach((l, i) => console.log(`  ${i}: ${l}`));
});