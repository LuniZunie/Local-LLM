const UUID = require("uuid");

const sendAndReceive = (function (ws, data, onEvent, key = UUID.v7()) {
    const { promise, resolve, reject } = Promise.withResolvers();

    const cleanup = (function () {
        ws.off("message", onMessage);
        ws.off("close", onClose);
    });
    const onClose = (function () {
        cleanup();
        reject(new Error("connection closed"));
    });
    const onMessage = (function (raw, isBinary) {
        if (isBinary) return;

        let msg;
        try { msg = JSON.parse(raw.toString()); } catch { return; }
        if (msg?.id !== key) return;

        if ("event" in msg) return void(onEvent?.(msg.event));
        cleanup();
        if ("error" in msg) reject(new Error(msg.error));
        else resolve(msg.data);
    });

    ws.on("message", onMessage);
    ws.once("close", onClose);

    try {
        ws.send(JSON.stringify({ data, id: key }));
    } catch (err) {
        cleanup();
        reject(err);
    }

    return promise;
});

module.exports = { sendAndReceive };
