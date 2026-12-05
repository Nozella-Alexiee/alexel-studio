#!/usr/bin/env node
// Offline Ed25519 signing utility for release update manifests (latest*.yml -> latest*.yml.sig).
// Usage:
//   node scripts/sign-release.mjs --keygen
//   ALEXEL_UPDATE_PRIVATE_KEY="<pem>" node scripts/sign-release.mjs release/latest*.yml

import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";

const args = process.argv.slice(2);
if (args.includes("--keygen")) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  console.log("# Save private key as GitHub secret ALEXEL_UPDATE_PRIVATE_KEY (keep offline/secure):");
  console.log(privateKey.trim());
  console.log("\n# Embed or configure public key as ALEXEL_UPDATE_PUBKEY:");
  console.log(publicKey.trim());
  process.exit(0);
}

const privKey = process.env.ALEXEL_UPDATE_PRIVATE_KEY?.trim();
if (!privKey) {
  console.error("Missing ALEXEL_UPDATE_PRIVATE_KEY environment variable.");
  process.exit(1);
}
if (!args.length) {
  console.error("Usage: node scripts/sign-release.mjs <latest.yml> [latest-mac.yml ...]");
  process.exit(1);
}

for (const file of args) {
  const raw = fs.readFileSync(file);
  const sig = sign(null, raw, privKey).toString("base64");
  fs.writeFileSync(`${file}.sig`, `${sig}\n`, "utf8");
  console.log(`Signed ${file} -> ${file}.sig`);
}
