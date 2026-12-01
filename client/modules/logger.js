module.exports = require("pino")({
    level: require("node:util").parseArgs({ options: { "log-level": { type: "string" } }, allowPositionals: true, strict: false }).values["log-level"] || "debug",
    redact: {
        censor: "[REDACTED]",
        paths: [
            "password",
            "*.password",
            "token",
            "*.token",
            "req.headers.authorization",
            "req.headers.cookie",
            "req.headers[\"set-cookie\"]"
        ],
    }
});