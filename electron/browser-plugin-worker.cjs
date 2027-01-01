"use strict";

// One invocation, one VM. No Node values, module loader, host functions or WASI extensions.
const { workerData, parentPort } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");
const staged = path.join(__dirname, "plugin-runtime");
const runtime = fs.existsSync(staged) ? staged : path.dirname(require.resolve("quickjs-wasi/package.json"));
const { QuickJS } = require(path.join(runtime, "dist/index.js"));

async function run() {
  let deadline = Infinity;
  const vm = await QuickJS.create({
    wasm: fs.readFileSync(path.join(runtime, "quickjs.wasm")),
    memoryLimit: 8 * 1024 * 1024,
    interruptHandler: () => Date.now() > deadline,
  });
  try {
    deadline = Date.now() + 400;
    const { script, input } = workerData;
    const code = '"use strict";JSON.stringify((function({rows,query,state}){\n' +
      script + '\n})(' + JSON.stringify(input) + '))';
    const result = vm.evalCode(code);
    try {
      const json = result.toString();
      if (json.length > 32768) throw new Error();
      parentPort.postMessage(json);
    } finally { result.dispose(); }
  } finally { vm.dispose(); }
}
run().catch(() => parentPort.postMessage(null));
