#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const serverDir = path.resolve(__dirname, "..");
const nodeModulesDir = path.join(serverDir, "node_modules");
const rootNodeModulesDir = path.resolve(serverDir, "..", "node_modules");

// Zero-config: auto-install server dependencies on first run if missing
if (!fs.existsSync(nodeModulesDir) && !fs.existsSync(rootNodeModulesDir)) {
  console.log("First run detected — installing dependencies automatically...");
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  try {
    execFileSync(npmCmd, ["install", "--omit=dev", "--no-audit", "--no-fund"], {
      cwd: serverDir,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  } catch (err) {
    console.error("Failed to install dependencies automatically:", err.message);
    process.exit(1);
  }
}

require("../src/index.js");
