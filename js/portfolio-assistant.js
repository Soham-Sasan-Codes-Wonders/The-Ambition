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
        { terms: ["10-k", "10k", "annual report", "filing", "bank", "finance", "financial"], links: [["10-K, Decoded", "decoded.html"], ["Experience", "main.html#experience"]] },
        { terms: ["risk", "forecast", "market", "model"], links: [["Experience", "main.html#experience"], ["Projects", "codingProjects.html"]] },
        { terms: ["resume", "job", "recruit", "contact"], links: [["Resumes and contact", "main.html#resume"], ["Experience", "main.html#experience"]] },
        { terms: ["code", "python", "java", "matlab", "curve", "software"], links: [["Projects", "codingProjects.html"], ["Lab", "lab.html"]] },
        { terms: ["school", "award", "research paper", "competition"], links: [["High school", "highSchool.html"], ["About me", "aboutMe.html"]] },
        { terms: ["llm", "language model", "local model"], links: [["LLM chatbots", "llms.html"], ["How this assistant works", "#assistant-title"]] },
        { terms: ["who", "about", "background", "interest"], links: [["About me", "aboutMe.html"], ["High school", "highSchool.html"]] }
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
        label.textContent = "Related";
        relatedLinks.append(label);
        for (const [title, href] of matchingRoutes.links) {
            const link = document.createElement("a");
            link.textContent = title;
            link.href = href;
            relatedLinks.append(link);
        }
    }

    async function connect() {
        setConnectionState("Connecting…");
        connectButton.disabled = true;
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 45000);

        try {
            const response = await fetch(`${apiBase}/models`, {
                signal: controller.signal,
                headers: { Accept: "application/json" }
            });
            if (!response.ok) {
                throw new Error(`The model service returned an error (${response.status}). It may be offline or not set up yet.`);
            }

            const payload = await response.json();
            const models = Array.isArray(payload.data) ? payload.data : [];
            if (models.length === 0 || !models.some((model) => model.id)) {
                throw new Error("My computer answered, but no model is loaded in LM Studio.");
            }

            modelSelect.replaceChildren(...models
                .filter((model) => model.id)
                .map((model) => new Option(model.id, model.id)));
            setConnectionState(`Connected · ${models.length} model${models.length === 1 ? "" : "s"} available`, true);
        } catch (error) {
            const reason = error.name === "AbortError"
                ? "No response after 45 seconds. My computer may be off or still starting up."
                : error instanceof TypeError
                    ? "Couldn't reach the model service. My computer may be off, or the service may not be set up."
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
        statusText.textContent = `Asking ${modelSelect.value}…`;
        statusDot.dataset.state = "connected";
        const loadingMessage = appendMessage("Waiting for an answer…", "system");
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
                throw new Error(detail.error || `The model service returned an error (${response.status}).`);
            }

            const payload = await response.json();
            const answer = payload.choices?.[0]?.message?.content;
            if (typeof answer !== "string" || !answer.trim()) {
                throw new Error("The model sent back an empty answer. Try again or pick another model.");
            }

            loadingMessage.remove();
            conversation.push({ role: "assistant", content: answer.trim() });
            appendMessage(answer.trim(), "assistant");
            setConnectionState(`Connected · ${modelSelect.value}`, true);
        } catch (error) {
            loadingMessage.remove();
            const message = error.name === "AbortError"
                ? "The model took longer than 75 seconds to answer. It may be busy, so try again in a bit."
                : error instanceof TypeError
                    ? "Couldn't reach the model service. My computer may be off or temporarily unavailable."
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
        appendMessage("Connect to start asking questions. The conversation stays on this page and is cleared when you disconnect.", "system");
        modelSelect.replaceChildren(new Option("Connect to load models"));
        relatedLinks.replaceChildren(
            Object.assign(document.createElement("span"), { textContent: "Explore" }),
            ...[
                ["Projects", "codingProjects.html"],
                ["Experience", "main.html#experience"],
                ["10-K, Decoded", "decoded.html"],
                ["About me", "aboutMe.html"],
                ["Resumes", "main.html#resume"]
            ].map(([title, href]) => {
                const link = document.createElement("a");
                link.textContent = title;
                link.href = href;
                return link;
            })
        );
        setConnectionState("Disconnected. The chat has been cleared.");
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
                setConnectionState("Connect to my model first, then ask your question.");
                return;
            }
            ask(prompt);
        });
    });
});
