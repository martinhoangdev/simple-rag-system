// Usage: node fill-env.mjs <env-file> NAME...
// Sets each NAME=value line in the env file from the environment variable of the same name.
// Names without a value keep the file's line. Logs which names were set, never the values.
import { readFileSync, writeFileSync } from "node:fs";

const [file, ...names] = process.argv.slice(2);
if (!file || names.length === 0) {
  console.error("usage: node fill-env.mjs <env-file> NAME...");
  process.exit(2);
}

let text = readFileSync(file, "utf8");
for (const name of names) {
  const value = process.env[name];
  if (!value) {
    console.log(`${name}: no secret or variable, keeping the ${file} value`);
    continue;
  }
  // A newline would split the value into a second, attacker-shaped line.
  if (/[\r\n]/.test(value)) {
    console.error(`${name}: value contains a newline, refusing`);
    process.exit(1);
  }
  const line = new RegExp(`^${name}=.*$`, "m");
  // A function replacement, so `$` in a value is taken literally.
  text = line.test(text) ? text.replace(line, () => `${name}=${value}`) : `${text.trimEnd()}\n${name}=${value}\n`;
  console.log(`${name}: set from secrets or variables`);
}
writeFileSync(file, text);
