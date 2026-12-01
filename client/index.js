const gatewayPromise = require("./modules/lm-studio-gateway.js");
const makeDemoImage = require("./demos/demo-image.js");

const profileSchema = {
    type: "object",
    properties: {
        dogName: { type: "string" },
        favoriteColor: { type: "string" },
        hobbies: { type: "array", items: { type: "string" } },
        mood: { type: "string", enum: [ "happy", "neutral", "sad" ] }
    },
    required: [ "dogName", "favoriteColor", "hobbies", "mood" ],
    additionalProperties: false
};

async function main() {
    if (process.platform === "win32") require("node:child_process").execSync("chcp 65001", { stdio: "ignore" });

    const { LMStudioGateway } = await gatewayPromise;

    const say = (text) => process.stdout.write(text);
    const gray = (text) => `\x1b[2m${text}\x1b[0m`;
    const linebreak = (n = 1) => say("\n".repeat(n));
    const you = (text) => say(`\x1b[92m> ${text}\x1b[0m\n`);
    const heading = (text) => say(`\n\x1b[1m\x1b[36m== ${text} ==\x1b[0m\n`);
    const stats = (result) => say(gray(`${result.stats.total_output_tokens} tokens, ${result.stats.tokens_per_second.toFixed(1)} tokens/second\n`));

    const chatModels = LMStudioGateway.models({ detailed: true }).filter((model) => model.type === "llm");
    const visionInfo = chatModels.find((model) => model.capabilities?.vision);
    const mainInfo = chatModels.find((model) => model.capabilities?.trained_for_tool_use && model.capabilities?.reasoning)
        ?? chatModels.find((model) => model.capabilities?.trained_for_tool_use)
        ?? chatModels[0];
    if (!mainInfo) throw new Error("No chat models found in LM Studio");

    heading("Models installed in LM Studio");
    for (const model of chatModels) {
        const abilities = [];
        if (model.capabilities?.vision) abilities.push("vision");
        if (model.capabilities?.trained_for_tool_use) abilities.push("tools");
        if (model.capabilities?.reasoning) abilities.push("thinking");
        say(`${model.display_name} ${gray(`${model.params_string ?? "?"}, ${model.quantization?.name ?? "?"}, [${abilities.join(", ")}]`)}\n`);
    }

    if (visionInfo) {
        heading(`Vision: ${visionInfo.key}`);
        const visionModel = LMStudioGateway.model(visionInfo.key);

        say(gray("Sending a generated picture of a red circle and a yellow square on blue.\n"));
        const question = "Describe the shapes and colors in this image.";
        you(question);
        const result = await visionModel.ask([
            { type: "text", content: question },
            LMStudioGateway.image(makeDemoImage(), "image/png")
        ], { max_output_tokens: 1500 });
        say(`${result.text.trim()}\n`);
        stats(result);

        const unloaded = await visionModel.unload();
        say(gray(`Unloaded the vision model to free memory (unloaded: ${unloaded.unloaded}).\n`));
    }

    heading(`Loading ${mainInfo.key}`);
    const model = LMStudioGateway.model(mainInfo.key);
    const loaded = await model.load({ context_length: 16384 });
    say(gray(`Loaded as "${loaded.instance_id}", shared with other users: ${loaded.shared}\n`));

    const thinkingModes = mainInfo.capabilities?.reasoning?.allowed_options ?? [];
    const thinkingOff = thinkingModes.includes("off") ? "off" : undefined;
    const thinkingOn = thinkingModes.includes("on") ? "on" : undefined;

    const chat = model.chat({
        system_prompt: "You are friendly and concise.",
        max_output_tokens: 3000,
        reasoning: thinkingOff
    });

    heading("Chat that remembers (one chat is reused for everything below)");
    const intro = "My favorite color is teal, I have a dog named Biscuit, and I love hiking.";
    you(intro);
    const reply1 = await chat.send(intro);
    say(`${reply1.text.trim()}\n`);

    const question = "What's my dog's name and my favorite color?";
    you(question);
    const reply2 = await chat.send(question);
    say(`${reply2.text.trim()}\n`);
    stats(reply2);

    heading("Streaming, with the model's thinking in gray");
    const poemRequest = "Write a four line poem about my dog.";
    you(poemRequest);
    for await (const event of chat.stream(poemRequest, { reasoning: thinkingOn })) {
        if (event.type === "reasoning.delta") say(gray(event.content));
        if (event.type === "message.delta") say(event.content);
    }
    linebreak();

    heading("Structured output (the answer must match a JSON schema)");
    const profileRequest = "Fill out my profile based on what I told you. Guess my mood.";
    you(profileRequest);
    const profileReply = await chat.send(profileRequest, { schema: profileSchema });
    say(`${JSON.stringify(profileReply.json, null, 2)}\n`);
    say(gray(`In code: profile.json.dogName is "${profileReply.json.dogName}" and hobbies is a real array (${profileReply.json.hobbies.length} items).\n`));

    heading("Web search (SearXNG)");
    const searchRequest = "Search the web: what is a good hiking trail near Denver? Give one name and the source.";
    you(searchRequest);
    const searchReply = await chat.send(searchRequest, { search: true, reasoning: thinkingOn });
    for (const toolCall of searchReply.tools) {
        say(gray(`Searched for: ${toolCall.arguments.query}\n`));
    }
    say(`${searchReply.text.trim()}\n`);
    stats(searchReply);

    heading("Stopping an answer, then carrying on");
    setTimeout(() => chat.abort(), 1000);
    let received = 0;
    try {
        const countPrompt = "Count from 1 to 1000, one number per line.";
        you(countPrompt);
        for await (const event of chat.stream(countPrompt)) {
            if (event.type === "message.delta" || event.type === "reasoning.delta") {
                received += event.content.length;
                if (event.type === "reasoning.delta") say(gray(event.content));
                if (event.type === "message.delta") say(event.content);
            }
        }
    } catch (error) {
        say(`\nStopped after 1 seconds with ${received} characters received (${error.message}).\n`);
    }
    const afterAbortMessage = "Are you still there? Answer in one sentence and mention my dog.";
    you(afterAbortMessage);
    const afterAbort = await chat.send(afterAbortMessage);
    say(`${afterAbort.text.trim()}\n`);

    heading("Cleaning up");
    await chat.close();
    const result = await model.unload();
    say(gray(`Unloaded ${result.instance_id} (unloaded: ${result.unloaded}, other users still holding it: ${result.holders}).\n`));
    say(gray("If you forget, the gateway unloads anything you loaded when you disconnect, unless someone else is still using it.\n"));

    LMStudioGateway.disconnect();
}

main().catch((error) => {
    console.error(`\x1b[31m${error.message}\x1b[0m`);
    process.exitCode = 1;
});
