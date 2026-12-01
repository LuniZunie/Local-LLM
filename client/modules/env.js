const { readFile, writeFile } = require("node:fs/promises");

const load = (async function (path) {
    return readFile(path, "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
    });
});

const get = (async function (key, path = ".env") {
    if (typeof key !== "string" || !key) throw new TypeError("key must be a non-empty string");

    const arr = (await load(path)).split("\n"), head = `${key}=`;

    for (let i = 0, _ = arr.length; i < _; i++) {
        if (!arr[i].startsWith(head)) continue;
        const str = arr[i].slice(head.length).trimEnd(), ch = str[0];

        if (str.length > 1 && str.endsWith(ch)) {
            if (ch === '"')
                try {
                    return JSON.parse(str);
                } catch {
                    return str.slice(1, -1);
                }
            if (ch === "'") return str.slice(1, -1);
        }

        return str;
    }

    return undefined;
});

const set = (async function (key, value, path = ".env") {
    if (typeof key !== "string" || !key) throw new TypeError("key must be a non-empty string");

    const str = await load(path), arr = str.split("\n"), head = `${key}=`;
    const val = `${value}`, line = `${head}${/[\s#"']/.test(val) ? JSON.stringify(val) : val}`;
    let found = false;

    for (let i = 0, _ = arr.length; i < _; i++) {
        if (!arr[i].startsWith(head)) continue;
        arr[i] = arr[i].endsWith("\r") ? `${line}\r` : line;
        found = true;
        break;
    }

    if (!found) {
        if (str && !str.endsWith("\n")) arr.push(line);
        else arr.splice(-1, 0, line);
    }

    await writeFile(path, arr.join("\n"));
    globalThis.process.env[key] = val;
});

module.exports = { getEnv: get, setEnv: set };