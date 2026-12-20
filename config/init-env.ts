import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const template = readFileSync(".env.example", "utf8").trim().split(/\r?\n/);
const content = template.map(line => {
  if (!/^[A-Z_]+=$/.test(line)) throw new Error("Expected an empty password field in .env.example");
  return line + randomBytes(32).toString("hex");
});
writeFileSync(".env", content.join("\n") + "\n", { flag: "wx", mode: 0o600 });
console.log("Created project-local .env");
