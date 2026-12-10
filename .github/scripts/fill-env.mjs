// Usage: node fill-env.mjs <env-file> NAME...
// Sets each NAME=value line in the env file. The value is the environment variable NAME,
// which Copilot sets from its Agents secrets and variables, or else FROM_ACTIONS_NAME,
// which the workflow sets from Actions secrets and variables. Names without either keep the
// file's line. Logs where each value came from, never the value.
import { readFileSync, writeFileSync } from "node:fs";

const [file, ...names] = process.argv.slice(2);
if (!file || names.length === 0) {
  console.error("usage: node fill-env.mjs <env-file> NAME...");
  process.exit(2);
}

const lines = readFileSync(file, "utf8").split("\n");
for (const name of names) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
    console.error(`${name}: not an env variable name, refusing`);
    process.exit(2);
  }
  const fromCopilot = process.env[name];
  const fromActions = process.env[`FROM_ACTIONS_${name}`];
  const value = fromCopilot || fromActions;
  if (!value) {
    console.log(`${name}: not set, keeping the ${file} value`);
    continue;
  }
  // A newline would split the value into a second, attacker-shaped line.
  if (/[\r\n]/.test(value)) {
    console.error(`${name}: value contains a newline, refusing`);
    process.exit(1);
  }
  const at = lines.findIndex((line) => line.startsWith(`${name}=`));
  if (at === -1) lines.push(`${name}=${value}`);
  else lines[at] = `${name}=${value}`;
  console.log(`${name}: set from ${fromCopilot ? "Copilot Agents settings" : "Actions secrets or variables"}`);
}
writeFileSync(file, `${lines.join("\n").trimEnd()}\n`);
