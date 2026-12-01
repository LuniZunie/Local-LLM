const { getEnv, setEnv } = require("../client/modules/env.js");

const { src, dest } = require("node:util").parseArgs({
    options: {
        src: { type: "string", short: "s" },
        dest: { type: "string", short: "d" }
    }
}).values;

(async function (keys) {
    for (let i = 0, _ = keys.length; i < _; i++) {
        const key = keys[i];
        await setEnv(key, await getEnv(key, src), dest);
    }
})([ "PORT", "SECRET" ]);
