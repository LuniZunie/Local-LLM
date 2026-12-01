const net = require("node:net");
const UUID = require("uuid");
const { setEnv } = require("../modules/env.js");

(async function () {
    const interface = require("node:readline/promises").createInterface({ input: globalThis.process.stdin, output: globalThis.process.stdout });

    while (true) {
        const answer = await interface.question("Enter IPv6 (blank to skip): ");
        if (!answer) break;

        if (!net.isIPv6(answer))
            globalThis.process.stdout.write(`Error: "${answer}" is not a valid IPv6 address.\n`);
        else {
            setEnv("IPv6", answer, ".env");
            break;
        }
    }

    while (true) {
        const answer = await interface.question("Enter secret (blank to skip): ");
        if (!answer) break;

        if (!(UUID.validate(answer) && UUID.version(answer) === 7))
            globalThis.process.stdout.write(`Error: "${answer}" is not a valid secret.\n`);
        else {
            setEnv("secret", answer, ".env");
            break;
        }
    }

    interface.close();
})();