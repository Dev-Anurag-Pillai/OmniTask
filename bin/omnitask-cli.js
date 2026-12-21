#!/usr/bin/env node
// OmniTask CLI — headless launcher and job/status utility.
const { parseArgs } = require("node:util");
const { listProtocols } = require("../src/omnitask/motor");

function printUsage() {
  console.log(`Usage: omnitask-cli [command] [options]

Commands:
  protocols       List supported model protocols (local and cloud)
  help            Show this help

Options:
  --json          Output JSON
  -h, --help      Show this help
`);
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const cmd = parsed.positionals[0] || "help";
  if (parsed.values.help || cmd === "help") {
    printUsage();
    return;
  }
  if (cmd === "protocols") {
    const protocols = listProtocols();
    if (parsed.values.json) {
      console.log(JSON.stringify(protocols, null, 2));
    } else {
      for (const p of protocols) {
        console.log(`${p.id.padEnd(20)} ${p.label} (${p.category})`);
      }
    }
    return;
  }
  console.error(`Unknown command: ${cmd}`);
  process.exitCode = 2;
}

if (require.main === module) main();
module.exports = { main };
