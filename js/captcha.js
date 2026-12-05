document.addEventListener("DOMContentLoaded", () => {
    const canvas = document.getElementById("captcha");
    const input = document.getElementById("textBox");
    const submitButton = document.getElementById("submitButton");
    const refreshButton = document.getElementById("refreshButton");
    const output = document.getElementById("output");
    const context = canvas?.getContext("2d");
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let challenge = "";

    if (!canvas || !input || !submitButton || !refreshButton || !output || !context) {
        console.error("CAPTCHA could not initialize because a required page element is missing.");
        return;
    }

    function createChallenge() {
        const randomValues = new Uint32Array(6);
        crypto.getRandomValues(randomValues);
        challenge = Array.from(randomValues, (value) => alphabet[value % alphabet.length]).join("");

        const scale = window.devicePixelRatio || 1;
        canvas.width = 230 * scale;
        canvas.height = 76 * scale;
        canvas.style.width = "230px";
        canvas.style.height = "76px";
        context.scale(scale, scale);
        context.clearRect(0, 0, 230, 76);
        context.fillStyle = "#183c36";
        context.fillRect(0, 0, 230, 76);
        context.font = "700 31px Georgia, serif";
        context.textBaseline = "middle";
        context.textAlign = "center";
        context.fillStyle = "#f4f2e9";
        context.fillText(challenge, 115, 39);
        context.strokeStyle = "#b9d444";
        context.lineWidth = 2;
        context.beginPath();
        context.moveTo(12, 61);
        context.lineTo(217, 16);
        context.stroke();
        input.value = "";
        output.textContent = "";
        output.className = "";
        input.focus();
    }

    function checkAnswer() {
        if (input.value.trim().toUpperCase() === challenge) {
            output.textContent = "Correct. Verification complete.";
            output.className = "correctCaptcha";
            submitButton.disabled = true;
            input.disabled = true;
            return;
        }

        output.textContent = "That did not match. Try again or refresh the challenge.";
        output.className = "incorrectCaptcha";
        input.select();
    }

    submitButton.addEventListener("click", checkAnswer);
    input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") checkAnswer();
    });
    refreshButton.addEventListener("click", () => {
        submitButton.disabled = false;
        input.disabled = false;
        createChallenge();
    });

    createChallenge();
});
