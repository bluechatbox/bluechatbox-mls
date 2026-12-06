const { createJiti } = require(process.argv[2]);
const jiti = createJiti(__filename);
jiti.import("./jiti_check.ts").then((m) => console.log("jiti:", m.result)).catch((e) => { console.error("jiti failed:", e.message); process.exit(1); });
