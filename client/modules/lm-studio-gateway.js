const WebSocket = require("ws");
const UUID = require("uuid");
const logger = require("./logger.js");
const { sendAndReceive } = require("./send-and-receive.js");

const pick = (function (src, set) {
    const ret = { }, keys = this[set];
    for (let i = 0, n = keys.length; i < n; i++) {
        const key = keys[i];
        if (src?.[key] !== undefined) ret[key] = src[key];
    }

    return ret;
}).bind({
    chat: [ "system_prompt", "temperature", "top_p", "top_k", "min_p", "repeat_penalty", "max_output_tokens", "reasoning", "context_length", "search", "schema" ],
    load: [ "context_length", "eval_batch_size", "flash_attention", "num_experts", "offload_kv_cache_to_gpu", "echo_load_config" ]
});

const shape = (function (res, schema) {
    if (schema && res.parsed === undefined) throw new Error("The gateway server did not return structured output. Restart the gateway server so it runs the latest code.");
    const ret = { model: res.model_instance_id, text: "", reasoning: "", json: res.parsed, tools: [ ], output: res.output ?? [ ], stats: res.stats }, text = [ ], think = [ ];
    for (let i = 0, n = ret.output.length; i < n; i++) {
        const item = ret.output[i];
        switch (item.type) {
            case "message": text.push(item.content); break;
            case "reasoning": think.push(item.content); break;
            case "tool_call":
            case "invalid_tool_call": ret.tools.push(item); break;
        }
    }
    ret.text = text.join("\n\n");
    ret.reasoning = think.join("\n\n");

    return ret;
});

const checkInput = (function (input) {
    if (typeof input === "string" ? !input : !Array.isArray(input) || !input.length)
        throw new TypeError("input must be a non-empty string or a non-empty array of { type, content | data_url } items");
});

let ws, models, epoch = 0, connecting;

const request = (async function (data, onEvent, id) {
    if (!ws) throw new Error("Not connected");
    return sendAndReceive(ws, data, onEvent, id);
});

const open = (async function () {
    const { IPv6, PORT, SECRET } = globalThis.process.env;
    if (!IPv6 || !PORT || !SECRET) throw new Error("IPv6, PORT and SECRET must be set");

    const sock = new WebSocket(`ws://[${IPv6}]:${PORT}`);
    sock.on("error", (err) => logger.debug(err));

    try {
        await new Promise((res, rej) => {
            sock.once("open", res);
            sock.once("error", rej);
        });

        if (await sendAndReceive(sock, SECRET) !== true) throw new Error("Could not connect");

        const list = await sendAndReceive(sock, { action: "models" });
        if (!Array.isArray(list)) throw new Error("Could not fetch models");

        models = Object.freeze(list.map((model) => {
            const { loaded_instances, ...rest } = model;
            return Object.freeze({
                ...rest,
                quantization: model.quantization ? Object.freeze({ ...model.quantization }) : undefined,
                capabilities: model.capabilities ? Object.freeze(globalThis.structuredClone(model.capabilities)) : undefined,
                variants: model.variants ? Object.freeze([ ...model.variants ]) : undefined
            });
        }));
    } catch (err) {
        sock.terminate();
        throw err;
    }

    sock.once("close", (code, reason) => {
        if (ws === sock) {
            ws = undefined;
            epoch++;
        }
        logger.debug(`WS ${code}: ${reason.toString()}`);
    });

    ws = sock;
    epoch++;
});

class LMStudioChat {
    #model;
    #options;
    #epoch;
    #id = UUID.v7();
    #req;
    #last;
    #closed = false;

    constructor (model, options, at) {
        this.#model = model;
        this.#options = pick(options, "chat");
        this.#epoch = at;
    }

    get id () {
        return this.#id;
    }

    get busy () {
        return this.#req !== undefined;
    }

    get last () {
        return this.#last;
    }

    async #run (input, options, stream, onEvent) {
        checkInput(input);
        if (this.#closed) throw new Error("Chat is closed");
        if (this.#req) throw new Error("Chat is busy");
        if (this.#epoch !== epoch) throw new Error("Connection was reset, so this chat is no longer valid");

        const id = UUID.v7(), signal = options?.signal;
        const onAbort = () => this.abort();
        this.#req = id;
        signal?.addEventListener("abort", onAbort, { once: true });

        try {
            if (signal?.aborted) throw new Error("aborted");
            const res = await request({
                action: "chat", model: this.#model.key, chat: this.#id, input, stream,
                ...this.#options, ...pick(options, "chat")
            }, onEvent, id);

            return this.#last = shape(res, options?.schema ?? this.#options.schema);
        } finally {
            signal?.removeEventListener("abort", onAbort);
            this.#req = undefined;
        }
    }

    send (input, options) {
        return this.#run(input, options, false);
    }

    async * stream (input, options) {
        const queue = [ ];
        let head = 0, done = false, wake, err;

        const ping = () => {
            wake?.();
            wake = undefined;
        };

        this.#run(input, options, true, (evt) => {
            queue.push(evt);
            ping();
        }).then((res) => queue.push({ type: "chat.end", result: res }), (e) => void(err = e)).finally(() => {
            done = true;
            ping();
        });

        try {
            for (; ;) {
                if (head < queue.length) {
                    yield queue[head++];
                    if (head > 1_024) {
                        queue.splice(0, head);
                        head = 0;
                    }
                } else if (done) break;
                else await new Promise((res) => wake = res);
            }
            if (err) throw err;
        } finally {
            if (!done) this.abort();
        }
    }

    abort () {
        if (!this.#req) return false;
        request({ action: "abort", target: this.#req }).catch((e) => logger.debug(e));
        return true;
    }

    async close () {
        if (this.#closed) return;
        this.#closed = true;
        this.abort();
        if (this.#epoch === epoch && ws) await request({ action: "forget", chat: this.#id }).catch((e) => logger.debug(e));
    }

    async reset () {
        if (this.#closed) throw new Error("Chat is closed");
        if (this.#req) throw new Error("Chat is busy");
        if (this.#epoch === epoch && ws) await request({ action: "forget", chat: this.#id }).catch((e) => logger.debug(e));

        this.#id = UUID.v7();
        this.#last = undefined;
        this.#epoch = epoch;
    }
}

class LMStudioModel {
    #info;
    #instance;

    constructor (info) {
        if (!info || typeof info.key !== "string") throw new TypeError("Use LMStudioGateway.model(key)");
        this.#info = info;
    }

    get info () {
        return this.#info;
    }

    get key () {
        return this.#info.key;
    }

    get type () {
        return this.#info.type;
    }

    get instance () {
        return this.#instance;
    }

    async load (options) {
        const res = await request({ action: "load", model: this.key, ...pick(options, "load") });
        this.#instance = res.instance_id;
        return res;
    }

    async unload (instance = this.#instance ?? this.key) {
        if (typeof instance !== "string" || !instance) throw new TypeError("No instance to unload");

        const res = await request({ action: "unload", instance_id: instance });
        if (res.unloaded && instance === this.#instance) this.#instance = undefined;
        return res;
    }

    chat (options) {
        if (this.type !== "llm") throw new TypeError(`${this.key} is not a chat model`);
        return new LMStudioChat(this, options, epoch);
    }

    async ask (input, options) {
        checkInput(input);
        if (this.type !== "llm") throw new TypeError(`${this.key} is not a chat model`);

        const res = await request({ action: "chat", model: this.key, input, stream: false, ...pick(options, "chat") });
        this.#instance = res.model_instance_id ?? this.#instance;
        return shape(res, options?.schema);
    }
}

class LMStudioGateway {
    static #cache;

    static get connected () {
        return ws !== undefined;
    }

    static get Model () {
        if (!models) throw new Error("Not connected");
        return this.#cache ??= Object.freeze(Object.fromEntries(models.map((model) => [ model.key, LMStudioModel.bind(undefined, model) ])));
    }

    static models (options = { detailed: false }) {
        if (!models) throw new Error("Not connected");
        return options?.detailed ? models : models.map((model) => model.key);
    }

    static model (key) {
        if (!models) throw new Error("Not connected");

        const info = models.find((model) => model.key === key);
        if (!info) throw new RangeError(`Unknown model: ${key}`);
        return new LMStudioModel(info);
    }

    static image (data, mime = "image/png") {
        if (typeof mime !== "string" || !/^image\/(?:png|jpe?g|gif|webp)$/.test(mime)) throw new TypeError("mime must be image/png, image/jpeg, image/gif or image/webp");
        return { type: "image", data_url: `data:${mime};base64,${Buffer.from(data).toString("base64")}` };
    }

    static async connect () {
        if (ws) return;
        if (connecting) return connecting;

        this.#cache = undefined;
        connecting = open().finally(() => connecting = undefined);
        return connecting;
    }

    static async reconnect () {
        this.disconnect();
        await this.connect();
    }

    static disconnect () {
        if (!ws) return;

        const sock = ws;
        ws = undefined;
        epoch++;
        sock.close(1_000, "user disconnected");
    }
}

module.exports = (async function () {
    await LMStudioGateway.connect();
    return { LMStudioGateway, LMStudioModel, LMStudioChat };
})();
