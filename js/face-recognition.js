document.addEventListener("DOMContentLoaded", () => {
    const video = document.getElementById("video");
    const startButton = document.getElementById("startCameraBtn");
    const stopButton = document.getElementById("stopCameraBtn");
    const status = document.getElementById("cameraStatus");
    const expressionLabel = document.getElementById("moodLabel");
    const placeholder = document.getElementById("camera-placeholder");
    const modelUrl = "https://justadudewhohacks.github.io/face-api.js/models";

    if (!video || !startButton || !stopButton || !status || !expressionLabel) return;

    let stream;
    let running = false;
    let modelsReady = false;
    let detectionInProgress = false;
    let detectionTimer;
    const expressionHistory = [];
    const expressionNames = ["happy", "sad", "angry", "surprised", "neutral", "disgusted", "fearful"];
    const minimumFaceSize = 110;
    const minimumExpressionScore = 0.28;
    const minimumExpressionMargin = 0.06;

    function stopCamera() {
        running = false;
        window.clearTimeout(detectionTimer);
        expressionHistory.length = 0;
        document.body.classList.remove("theme-happy", "theme-sad", "theme-angry", "theme-surprised", "theme-neutral", "theme-disgusted", "theme-fearful");
        delete document.body.dataset.expression;
        if (stream) {
            stream.getTracks().forEach((track) => track.stop());
            stream = undefined;
        }
        video.srcObject = null;
        startButton.disabled = false;
        stopButton.disabled = true;
        placeholder.hidden = false;
    }

    function getSmoothedExpressions(expressions) {
        expressionHistory.push(expressions);
        // A short, weighted history removes frame-to-frame noise without making
        // the estimate lag behind a natural, small expression.
        if (expressionHistory.length > 4) expressionHistory.shift();
        const totalWeight = expressionHistory.reduce((total, _sample, index) => total + index + 1, 0);
        return Object.fromEntries(expressionNames.map((name) => [
            name,
            expressionHistory.reduce((total, sample, index) => total + sample[name] * (index + 1), 0) / totalWeight
        ]));
    }

    function renderExpression(expressions) {
        const smoothedExpressions = getSmoothedExpressions(expressions);
        const rankedExpressions = Object.entries(smoothedExpressions)
            .sort((first, second) => second[1] - first[1]);
        const [expression, score] = rankedExpressions[0];
        const runnerUpScore = rankedExpressions[1][1];

        document.body.classList.remove(...expressionNames.map((name) => `theme-${name}`));
        if (score < minimumExpressionScore || score - runnerUpScore < minimumExpressionMargin) {
            expressionLabel.textContent = "Expression estimate: uncertain";
            delete document.body.dataset.expression;
            return;
        }

        expressionLabel.textContent = `Expression estimate: ${expression} · ${Math.round(score * 100)}% model score`;
        document.body.dataset.expression = expression;
        document.body.classList.add(`theme-${expression}`);
    }

    async function detectExpression() {
        if (!running || document.hidden || detectionInProgress) return;
        detectionInProgress = true;

        try {
            const detections = await faceapi
                // The classifier needs a sufficiently detailed face crop. A more
                // permissive detector finds natural, less exaggerated expressions;
                // the size check below filters out unusable distant faces.
                .detectAllFaces(video, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.35 }))
                .withFaceExpressions();

            if (!running) return;
            if (detections.length) {
                const largestFace = detections.reduce((largest, current) =>
                    current.detection.box.width * current.detection.box.height >
                    largest.detection.box.width * largest.detection.box.height
                        ? current
                        : largest
                );
                const { width, height } = largestFace.detection.box;
                if (Math.min(width, height) < minimumFaceSize) {
                    expressionHistory.length = 0;
                    expressionLabel.textContent = "Move a little closer so the expression model can see your face clearly.";
                    delete document.body.dataset.expression;
                    document.body.classList.remove(...expressionNames.map((name) => `theme-${name}`));
                } else {
                    renderExpression(largestFace.expressions);
                }
            } else {
                expressionLabel.textContent = "Expression: no face detected";
                expressionHistory.length = 0;
                delete document.body.dataset.expression;
                document.body.classList.remove(...expressionNames.map((name) => `theme-${name}`));
            }
        } catch (error) {
            stopCamera();
            status.textContent = `Detection stopped: ${error.message}`;
            return;
        } finally {
            detectionInProgress = false;
        }

        if (running) detectionTimer = window.setTimeout(detectExpression, 250);
    }

    async function startCamera() {
        startButton.disabled = true;
        status.textContent = "Requesting camera permission…";

        try {
            if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
                throw new Error("Camera access requires HTTPS or localhost. Open this site from a secure address and try again.");
            }
            if (typeof faceapi === "undefined") {
                throw new Error("The face-expression library could not be loaded. Check your connection and reload the page.");
            }

            stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: {
                    facingMode: "user",
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                    frameRate: { ideal: 30, min: 15 }
                }
            });
            video.srcObject = stream;
            await video.play();
            placeholder.hidden = true;

            if (!modelsReady) {
                status.textContent = "Loading face-expression models…";
                await Promise.all([
                    faceapi.nets.ssdMobilenetv1.loadFromUri(modelUrl),
                    faceapi.nets.faceExpressionNet.loadFromUri(modelUrl)
                ]);
                modelsReady = true;
            }

            running = true;
            stopButton.disabled = false;
            status.textContent = "Camera is on. Keep your face centred and well lit for the clearest expression estimate.";
            expressionLabel.textContent = "Expression: looking for a face…";
            detectExpression();
        } catch (error) {
            stopCamera();
            status.textContent = error.name === "NotAllowedError"
                ? "Camera permission was denied. Allow camera access in your browser settings, then try again."
                : error.name === "NotFoundError"
                    ? "No camera was found. Connect a camera and try again."
                    : error.name === "NotReadableError"
                        ? "The camera is busy in another app. Close that app and try again."
                        : error.message;
            expressionLabel.textContent = "Expression: unavailable";
        }
    }

    startButton.addEventListener("click", startCamera);
    stopButton.addEventListener("click", () => {
        stopCamera();
        status.textContent = "Camera stopped.";
        expressionLabel.textContent = "Expression: camera is off";
        delete document.body.dataset.expression;
    });

    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            window.clearTimeout(detectionTimer);
        } else if (running) {
            detectExpression();
        }
    });

    window.addEventListener("pagehide", stopCamera);
});
