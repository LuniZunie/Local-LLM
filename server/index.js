const UUID = require("uuid");
const http = require("node:http");
const logger = require("../client/modules/logger.js");
const { createHash, timingSafeEqual } = require("node:crypto");
const { WebSocketServer } = require("ws");
const { Session } = require("./lm-studio.js");

const { PORT, SECRET, HOST = "::" } = globalThis.process.env;
const port = Number(PORT);

if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new RangeError("PORT must be an integer from 1 to 65535");
if (typeof SECRET !== "string" || !UUID.validate(SECRET) || UUID.version(SECRET) !== 7) throw new TypeError("SECRET must be a valid UUIDv7");

class Limiter {
    static #DELAY = 30_000;
    static #MAX_DELAY = 3_600_600;

    static #FAIL_DECAY = 3_600_000;

    static #FREE_FAILS = 2;
    static #MAX_CONNECTIONS = 10;

    static #GLOBAL_FREE_FAILS = 30;
    static #GLOBAL_FAIL_WINDOW = 60_000;

    #clientFails = new Map();
    #clientConnections = new Map();

    #globalFails = 0;
    #globalWindowStart = 0;

    static key (address) {
        if (address.includes(".")) return address;

        let [ head, tail ] = address.split("%")[0].split("::");
        head = head ? head.split(":") : [ ];
        tail = tail ? tail.split(":") : [ ];

        const groups = head.concat(new Array(8 - head.length - tail.length).fill("0"), tail);
        return groups.slice(0, 4).map((x) => globalThis.parseInt(x, 16).toString(16)).join(":");
    }

    #roll (now) {
        if (now - this.#globalWindowStart <= Limiter.#GLOBAL_FAIL_WINDOW) return;
        this.#globalFails = 0;
        this.#globalWindowStart = now;
    }

    wait (key) {
        const now = Date.now();
        this.#roll(now);

        let ms = (this.#clientFails.get(key)?.until ?? 0) - now;
        if (this.#globalFails >= Limiter.#GLOBAL_FREE_FAILS) ms = globalThis.Math.max(ms, this.#globalWindowStart + Limiter.#GLOBAL_FAIL_WINDOW - now);
        return globalThis.Math.max(ms, 0);
    }

    fail (key) {
        const now = Date.now();
        const record = this.#clientFails.get(key) ?? { count: 0, until: 0, last: 0 };

        this.#roll(now);
        this.#globalFails++;
        record.count++;
        record.last = now;

        if (record.count > Limiter.#FREE_FAILS)
            record.until = now + globalThis.Math.min(Limiter.#DELAY * 2 ** (record.count - Limiter.#FREE_FAILS - 1), Limiter.#MAX_DELAY);
        this.#clientFails.set(key, record);
    }

    pass (key) {
        this.#clientFails.delete(key);
    }

    full (key) {
        return (this.#clientConnections.get(key) ?? 0) >= Limiter.#MAX_CONNECTIONS;
    }

    open (key) {
        this.#clientConnections.set(key, (this.#clientConnections.get(key) ?? 0) + 1);
    }

    close (key) {
        const n = this.#clientConnections.get(key);
        if (n > 1) this.#clientConnections.set(key, n - 1);
        else this.#clientConnections.delete(key);
    }

    sweep () {
        const now = Date.now();
        for (const [ key, record ] of this.#clientFails)
            if (now > record.until && now - record.last > Limiter.#FAIL_DECAY) this.#clientFails.delete(key);
    }
}

const check = (function (msg) {
    if (typeof msg !== "string") return false;
    return timingSafeEqual(createHash("sha256").update(msg).digest(), this.hash);
}).bind({ hash: createHash("sha256").update(SECRET).digest() });

const limiter = new Limiter();
const server = http.createServer((req, res) => res.writeHead(426).end());
const wss = new WebSocketServer({ noServer: true, maxPayload: 67_108_864 });
server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());

    const address = socket.remoteAddress;
    if (!address) return void(socket.destroy());

    const key = Limiter.key(address);
    if (limiter.wait(key) || limiter.full(key))
        return void(socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n"));

    wss.handleUpgrade(req, socket, head, (ws) => {
        limiter.open(key);
        const timer = globalThis.setTimeout(() => {
            limiter.fail(key);
            ws.terminate();
        }, 10_000);

        ws.on("error", () => ws.terminate());
        ws.on("close", () => {
            globalThis.clearTimeout(timer);
            limiter.close(key);
        });
        ws.once("message", (data, isBinary) => {
            globalThis.clearTimeout(timer);
            if (limiter.wait(key)) return void(ws.close(1_008, "rate limited"));

            let msg, id;
            try {
                if (isBinary || data.length > 1_024) throw -1;

                const temp = JSON.parse(data.toString());
                msg = temp.data, id = temp.id;
                if (!id || !check(msg)) throw 0;
            } catch {
                limiter.fail(key);
                return void(ws.close(1_008, "auth failed"));
            }

            limiter.pass(key);
            ws.send(JSON.stringify({ data: true, id: id }));

            const session = new Session((obj) => {
                if (ws.readyState === ws.OPEN) ws.send(globalThis.JSON.stringify(obj));
            });
            ws.once("close", () => session.close());
            ws.on("message", (data, isBinary) => {
                if (isBinary) return;

                let msg, id;
                try {
                    const temp = JSON.parse(data.toString());
                    msg = temp.data, id = temp.id;
                } catch { return; }

                session.handle(id, msg);
            });
        });
    });
});

globalThis.setInterval(() => limiter.sweep(), 60_000);

server.listen({ host: HOST, port, ipv6Only: true }, () => globalThis.console.log(`listening on [${HOST}]:${port}`));