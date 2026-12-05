document.addEventListener("DOMContentLoaded", () => {
    const apiBase = "https://ambition-proxy-server.onrender.com/api/portfolio-assistant";
    const connectButton = document.getElementById("assistant-connect");
    const disconnectButton = document.getElementById("assistant-disconnect");
    const modelSelect = document.getElementById("assistant-model");
    const statusText = document.getElementById("assistant-connection-status");
    const statusDot = document.getElementById("assistant-connection-dot");
    const chatLog = document.getElementById("assistant-chat-log");
    const chatForm = document.getElementById("assistant-form");
    const chatInput = document.getElementById("assistant-input");
    const sendButton = document.getElementById("assistant-send");
    const relatedLinks = document.getElementById("assistant-related");

    if (!connectButton || !modelSelect || !chatForm || !chatLog) return;

    const conversation = [];
    let isConnected = false;
    const routeSuggestions = [
        { terms: ["risk", "forecast", "commodity", "market", "finance", "model", "gld", "slv", "dbc"], links: [["AI Risk Model", "riskModel.html"], ["Open the interactive dashboard", "../risk-model/dashboard/index.html"]] },
        { terms: ["resume", "job", "recruit", "contact"], links: [["Resumes and contact", "main.html#resume"], ["Experience", "main.html#experience"]] },
        { terms: ["code", "python", "java", "matlab", "curve", "software"], links: [["Projects", "codingProjects.html"], ["Lab", "lab.html"]] },
        { terms: ["school", "award", "research paper", "competition"], links: [["High School Section", "highSchool.html"], ["About Me", "aboutMe.html"]] },
        { terms: ["llm", "language model", "local model"], links: [["LLM Chatbots", "llms.html"], ["Site guide setup", "#assistant-title"]] },
        { terms: ["who", "about", "background", "interest"], links: [["About Me", "aboutMe.html"], ["High School Section", "highSchool.html"]] }
    ];

    function setConnectionState(message, connected = false, isError = false) {
        isConnected = connected;
        statusText.textContent = message;
        statusDot.dataset.state = isError ? "error" : connected ? "connected" : "disconnected";
        connectButton.disabled = connected;
        disconnectButton.hidden = !connected;
        modelSelect.disabled = !connected;
        chatInput.disabled = !connected;
        sendButton.disabled = !connected;
    }

    function appendMessage(text, kind) {
        const message = document.createElement("p");
        message.className = `assistant-message assistant-message-${kind}`;
        message.textContent = text;
        chatLog.append(message);
        chatLog.scrollTop = chatLog.scrollHeight;
        return message;
    }

    function updateSuggestions(query) {
        const normalizedQuery = query.toLowerCase();
        const matchingRoutes = routeSuggestions.find(({ terms }) =>
            terms.some((term) => normalizedQuery.includes(term))
        );
        if (!matchingRoutes) return;

        relatedLinks.replaceChildren();
        const label = document.createElement("span");
        label.textContent = "RELATED";
        relatedLinks.append(label);
        for (const [title, href] of matchingRoutes.links) {
            const link = document.createElement("a");
            link.textContent = title;
            link.href = href;
            relatedLinks.append(link);
        }
    }

    async function connect() {
        setConnectionState("Connecting to Soham's model…");
        connectButton.disabled = true;
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 45000);

        try {
            const response = await fetch(`${apiBase}/models`, {
                signal: controller.signal,
                headers: { Accept: "application/json" }
            });
            if (!response.ok) {
                throw new Error(`The portfolio model service returned ${response.status}. It may be offline or not configured yet.`);
            }

            const payload = await response.json();
            const models = Array.isArray(payload.data) ? payload.data : [];
            if (models.length === 0 || !models.some((model) => model.id)) {
                throw new Error("The host responded, but no model is loaded in LM Studio.");
            }

            modelSelect.replaceChildren(...models
                .filter((model) => model.id)
                .map((model) => new Option(model.id, model.id)));
            setConnectionState(`Connected · ${models.length} model${models.length === 1 ? "" : "s"} available`, true);
        } catch (error) {
            const reason = error.name === "AbortError"
                ? "The model service did not respond within 45 seconds. The host computer may be offline or starting up."
                : error instanceof TypeError
                    ? "Could not reach the protected model service. The host computer may be offline, or the service may not be configured."
                    : error.message;
            setConnectionState(`${reason} Nothing was sent.`, false, true);
            connectButton.disabled = false;
        } finally {
            window.clearTimeout(timeout);
        }
    }

    async function ask(question) {
        const text = question.trim();
        if (!text || sendButton.disabled) return;

        appendMessage(text, "user");
        updateSuggestions(text);
        conversation.push({ role: "user", content: text });
        chatInput.value = "";
        chatInput.disabled = true;
        sendButton.disabled = true;
        statusText.textContent = `Asking ${modelSelect.value} on the host computer…`;
        statusDot.dataset.state = "connected";
        const loadingMessage = appendMessage("Waiting for the host computer…", "system");
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 75000);

        try {
            const response = await fetch(`${apiBase}/chat/completions`, {
                method: "POST",
                signal: controller.signal,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    model: modelSelect.value,
                    messages: conversation.slice(-8)
                })
            });
            if (!response.ok) {
                const detail = await response.json().catch(() => ({}));
                throw new Error(detail.error || `The portfolio model service returned ${response.status}.`);
            }

            const payload = await response.json();
            const answer = payload.choices?.[0]?.message?.content;
            if (typeof answer !== "string" || !answer.trim()) {
                throw new Error("The local model returned an empty response. Try again or select another model.");
            }

            loadingMessage.remove();
            conversation.push({ role: "assistant", content: answer.trim() });
            appendMessage(answer.trim(), "assistant");
            setConnectionState(`Connected · ${modelSelect.value}`, true);
        } catch (error) {
            loadingMessage.remove();
            const message = error.name === "AbortError"
                ? "The model took longer than 75 seconds. It may be underpowered or busy; try again later."
                : error instanceof TypeError
                    ? "The protected model service could not be reached. The host may be offline or temporarily unavailable."
                    : error.message;
            appendMessage(message, "error");
            conversation.pop();
            setConnectionState(message, false, true);
            connectButton.disabled = false;
        } finally {
            window.clearTimeout(timeout);
            chatInput.disabled = !isConnected;
            sendButton.disabled = !isConnected;
            if (isConnected) chatInput.focus();
        }
    }

    connectButton.addEventListener("click", connect);
    disconnectButton.addEventListener("click", () => {
        conversation.length = 0;
        chatLog.replaceChildren();
        appendMessage("Connect to the portfolio guide to ask questions. Your conversation is held in this page and clears when you disconnect.", "system");
        modelSelect.replaceChildren(new Option("Connect to load models"));
        relatedLinks.replaceChildren(
            Object.assign(document.createElement("span"), { textContent: "EXPLORE" }),
            ...[
                ["AI Risk Model", "riskModel.html"],
                ["Projects", "codingProjects.html"],
                ["About Soham", "aboutMe.html"],
                ["Resumes", "main.html#resume"]
            ].map(([title, href]) => {
                const link = document.createElement("a");
                link.textContent = title;
                link.href = href;
                return link;
            })
        );
        setConnectionState("Disconnected. Chat cleared from this session.");
        connectButton.disabled = false;
    });

    chatForm.addEventListener("submit", (event) => {
        event.preventDefault();
        ask(chatInput.value);
    });

    document.querySelectorAll("[data-assistant-prompt]").forEach((button) => {
        button.addEventListener("click", () => {
            const prompt = button.dataset.assistantPrompt;
            if (!isConnected) {
                setConnectionState("Connect to Soham's model before asking a question.");
                return;
            }
            ask(prompt);
        });
    });
});
