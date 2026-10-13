import { initializeApp } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";

// 【Firebase Authentication】會員註冊、登入、Google 登入與登出
import {
    getAuth,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    GoogleAuthProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-auth.js";

// 【Cloud Firestore】儲存及即時讀取龍眼辨識歷史紀錄
import {
    getFirestore,
    collection,
    addDoc,
    serverTimestamp,
    query,
    where,
    limit,
    onSnapshot
} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-firestore.js";

// Firebase 專案連線設定
const firebaseConfig = {
    apiKey: "AIzaSyA9SLEf8pfIG48jOLUMi4g4IS3w6u0Wi5k",
    authDomain: "longan-ai-system.firebaseapp.com",
    projectId: "longan-ai-system",
    storageBucket: "longan-ai-system.firebasestorage.app",
    messagingSenderId: "535686510095",
    appId: "1:535686510095:web:36080dbe72540a65f4957a"
};

// 初始化 Firebase、Authentication、Google 登入提供者與 Firestore
const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const googleProvider = new GoogleAuthProvider();
const db = getFirestore(firebaseApp);

// 紀錄目前使用的 AI 模型版本，儲存辨識紀錄時會一起寫入 Firestore
const MODEL_VERSION = "v2.0";

// ============================================================
// 【網頁 DOM 元素】取得 HTML 中各區塊、按鈕與顯示欄位
// ============================================================

// 登入／會員介面
const authPanel = document.getElementById("authPanel");
const systemPanel = document.getElementById("systemPanel");

const emailInput = document.getElementById("emailInput");
const passwordInput = document.getElementById("passwordInput");
const registerButton = document.getElementById("registerButton");
const loginButton = document.getElementById("loginButton");
const googleLoginButton = document.getElementById("googleLoginButton");
const logoutButton = document.getElementById("logoutButton");
const authMessage = document.getElementById("authMessage");
const currentUserEmail = document.getElementById("currentUserEmail");

// 攝影機畫面與 YOLO 辨識框 Canvas
const video = document.getElementById("camera");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");

// 攝影機及辨識紀錄操作按鈕
const startButton = document.getElementById("startButton");
const stopButton = document.getElementById("stopButton");
const saveButton = document.getElementById("saveButton");

// 風扇控制按鈕與狀態顯示
const fanOnButton = document.getElementById("fanOnButton");
const fanOffButton = document.getElementById("fanOffButton");
const fanStateText = document.getElementById("fanStateText");
const fanControlMessage = document.getElementById("fanControlMessage");


// 即時 AI 辨識結果顯示
const stageText = document.getElementById("stage");
const confidenceText = document.getElementById("confidence");
const detectionCountText = document.getElementById("detectionCount");
const statusText = document.getElementById("status");
const stageSummaryBody = document.getElementById("stageSummaryBody");
const saveMessage = document.getElementById("saveMessage");

// Firestore 歷史紀錄表格
const historyBody = document.getElementById("historyBody");
const recordCount = document.getElementById("recordCount");

// 歷史資料統計分析欄位
const analysisRecordTotal = document.getElementById("analysisRecordTotal");
const analysisFruitTotal = document.getElementById("analysisFruitTotal");
const analysisTopStage = document.getElementById("analysisTopStage");
const analysisLatestTime = document.getElementById("analysisLatestTime");

// 歷史紀錄 Stage 與日期篩選器
const historyStageFilter = document.getElementById("historyStageFilter");
const historyDateFilter = document.getElementById("historyDateFilter");
const clearFilterButton = document.getElementById("clearFilterButton");

// Chart.js 長條圖與圓環圖 Canvas
const stageBarCanvas = document.getElementById("stageBarChart");
const stagePieCanvas = document.getElementById("stagePieChart");

// ============================================================
// 【系統狀態變數】保存登入、攝影機、辨識與歷史資料狀態
// ============================================================
let currentUser = null;
let unsubscribeHistory = null;

let stream = null;
let timer = null;
let isSendingFrame = false;

let latestPrimaryStage = "";
let latestPrimaryConfidence = 0;
let latestStageSummary = [];
let latestDetectionCount = 0;

let allHistoryDocuments = [];
let stageBarChart = null;
let stagePieChart = null;

// 顯示會員登入／註冊成功或錯誤訊息
function showAuthMessage(message, isError = false) {
    authMessage.textContent = message;
    authMessage.className = isError
        ? "message error-message"
        : "message success-message";
}

// 【會員註冊】使用 Email 與密碼建立 Firebase 帳號
registerButton.addEventListener("click", async () => {
    const email = emailInput.value.trim();
    const password = passwordInput.value;

    if (!email || password.length < 6) {
        showAuthMessage(
            "請輸入有效 Email，密碼至少需要 6 個字元。",
            true
        );
        return;
    }

    try {
        await createUserWithEmailAndPassword(
            auth,
            email,
            password
        );

        showAuthMessage("註冊成功。");
    } catch (error) {
        console.error(error);
        showAuthMessage(
            `註冊失敗：${getFriendlyAuthError(error.code)}`,
            true
        );
    }
});

// 【會員登入】使用 Email 與密碼登入 Firebase
loginButton.addEventListener("click", async () => {
    const email = emailInput.value.trim();
    const password = passwordInput.value;

    try {
        await signInWithEmailAndPassword(
            auth,
            email,
            password
        );

        showAuthMessage("登入成功。");
    } catch (error) {
        console.error(error);
        showAuthMessage(
            `登入失敗：${getFriendlyAuthError(error.code)}`,
            true
        );
    }
});


// 【Google 登入】開啟 Google 彈出式登入視窗
googleLoginButton.addEventListener("click", async () => {
    try {
        await signInWithPopup(auth, googleProvider);
        showAuthMessage("Google 登入成功。");
    } catch (error) {
        console.error(error);

        if (error.code === "auth/popup-closed-by-user") {
            showAuthMessage("你已關閉 Google 登入視窗。", true);
            return;
        }

        if (error.code === "auth/popup-blocked") {
            showAuthMessage(
                "瀏覽器阻擋了登入視窗，請允許彈出式視窗後再試。",
                true
            );
            return;
        }

        showAuthMessage(
            `Google 登入失敗：${getFriendlyAuthError(error.code)}`,
            true
        );
    }
});

// 【登出】先關閉攝影機，再登出 Firebase 帳號
logoutButton.addEventListener("click", async () => {
    stopCamera();
    await signOut(auth);
});

// 將 Firebase Authentication 錯誤代碼轉換成較容易理解的中文訊息
function getFriendlyAuthError(code) {
    const messages = {
        "auth/email-already-in-use": "這個 Email 已經註冊。",
        "auth/invalid-email": "Email 格式不正確。",
        "auth/weak-password": "密碼強度不足。",
        "auth/invalid-credential": "Email 或密碼錯誤。",
        "auth/account-exists-with-different-credential":
            "這個 Email 已使用其他登入方式註冊。",
        "auth/unauthorized-domain":
            "目前網站網域尚未加入 Firebase 授權網域。",
        "auth/too-many-requests": "嘗試次數過多，請稍後再試。"
    };

    return messages[code] ?? code;
}

// 【登入狀態監聽】依使用者是否登入切換登入頁面與系統操作頁面
// 登入後同時初始化辨識狀態、風扇狀態及該會員的歷史紀錄
onAuthStateChanged(auth, user => {
    currentUser = user;

    if (unsubscribeHistory) {
        unsubscribeHistory();
        unsubscribeHistory = null;
    }

    if (user) {
        authPanel.hidden = true;
        systemPanel.hidden = false;

        currentUserEmail.textContent = user.email ?? user.uid;
        resetDetectionState();
        refreshFanState();
        listenToHistory(user.uid);
    } else {
        authPanel.hidden = false;
        systemPanel.hidden = true;

        currentUserEmail.textContent = "";
        historyBody.innerHTML = "";
        recordCount.textContent = "尚未登入";
        allHistoryDocuments = [];
        renderHistory([]);
        renderHistoryAnalysis([]);
        resetDetectionState();
    }
});

// ============================================================
// 【攝影機】開啟裝置攝影機
// 優先使用後鏡頭，並每 300 ms 呼叫 sendFrame() 傳送一張影像。
// ============================================================
async function startCamera() {
    if (!currentUser) {
        return;
    }

    try {
        if (stream) {
            stopCamera();
        }

        stream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: "environment"
            },
            audio: false
        });

        video.srcObject = stream;
        statusText.textContent = "攝影機已開啟";
        saveMessage.textContent = "";

        video.onloadedmetadata = () => {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;

            clearInterval(timer);
            timer = setInterval(sendFrame, 300);
        };
    } catch (error) {
        console.error("開啟攝影機失敗：", error);
        statusText.textContent =
            `無法開啟攝影機 (${error.name || "UnknownError"})`;
    }
}

// 【停止攝影機】停止所有影像軌道、清除辨識框並重設辨識狀態
function stopCamera() {
    clearInterval(timer);
    timer = null;

    if (stream) {
        stream.getTracks().forEach(track => track.stop());
        stream = null;
    }

    video.srcObject = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    resetDetectionState();
    statusText.textContent = "攝影機已關閉";
}

// ============================================================
// 【YOLO 即時辨識】
// 1. 將目前攝影機畫面繪製到暫存 Canvas
// 2. 轉成 JPEG Blob
// 3. 使用 POST 傳送到 Flask 後端 /detect
// 4. 接收 JSON 辨識結果並交由 drawResult() 顯示
// ============================================================
async function sendFrame() {
    if (
        !currentUser ||
        !video.videoWidth ||
        isSendingFrame
    ) {
        return;
    }

    isSendingFrame = true;

    try {
        const tempCanvas = document.createElement("canvas");
        tempCanvas.width = video.videoWidth;
        tempCanvas.height = video.videoHeight;

        tempCanvas
            .getContext("2d")
            .drawImage(video, 0, 0);

        const blob = await new Promise(resolve => {
            tempCanvas.toBlob(
                resolve,
                "image/jpeg",
                0.8
            );
        });

        if (!blob) {
            throw new Error("無法建立影像資料");
        }

        const formData = new FormData();
        formData.append("image", blob, "frame.jpg");
        formData.append("userId", currentUser.uid);

        const response = await fetch("/detect", {
            method: "POST",
            body: formData
        });

        if (!response.ok) {
            throw new Error(
                `辨識請求失敗：${response.status}`
            );
        }

        const result = await response.json();
        drawResult(result);

    } catch (error) {
        console.error("辨識失敗：", error);
        statusText.textContent = "辨識連線失敗";
    } finally {
        isSendingFrame = false;
    }
}

// 重設目前 AI 辨識資料與網頁顯示內容
function resetDetectionState() {
    latestPrimaryStage = "";
    latestPrimaryConfidence = 0;
    latestStageSummary = [];
    latestDetectionCount = 0;

    stageText.textContent = "尚未辨識";
    confidenceText.textContent = "0%";
    detectionCountText.textContent = "0";
    stageSummaryBody.innerHTML =
        '<p class="muted-text">尚未偵測到龍眼</p>';

    saveButton.disabled = true;
}

// 【辨識結果顯示】更新 Stage、信心度、數量，並在 Canvas 畫出紅色辨識框與標籤
function drawResult(result) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (
        !result.success ||
        !Array.isArray(result.detections)
    ) {
        resetDetectionState();
        return;
    }

    latestPrimaryStage = result.primaryStage ?? result.stage;
    latestPrimaryConfidence = Number(
        result.primaryConfidence ?? result.confidence
    );

    latestStageSummary = Array.isArray(result.stageSummary)
        ? result.stageSummary
        : [];

    latestDetectionCount = Number(
        result.detectionCount ?? result.detections.length
    );

    stageText.textContent =
        latestPrimaryStage === "--"
            ? "未偵測到龍眼"
            : latestPrimaryStage;

    confidenceText.textContent =
        `${latestPrimaryConfidence}%`;

    detectionCountText.textContent =
        String(latestDetectionCount);

    statusText.textContent = "AI 辨識中";

    renderStageSummary(latestStageSummary);

    saveButton.disabled =
        latestStageSummary.length === 0;

    result.detections.forEach(det => {
        const box = det.box;

        ctx.strokeStyle = "red";
        ctx.lineWidth = 3;
        ctx.strokeRect(
            box.x1,
            box.y1,
            box.x2 - box.x1,
            box.y2 - box.y1
        );

        const label =
            `${det.class_name} ${det.confidence}%`;

        ctx.font = "20px Arial";

        const labelWidth =
            ctx.measureText(label).width + 12;

        const labelY =
            Math.max(24, box.y1);

        ctx.fillStyle = "red";
        ctx.fillRect(
            box.x1,
            labelY - 24,
            labelWidth,
            26
        );

        ctx.fillStyle = "white";
        ctx.fillText(
            label,
            box.x1 + 6,
            labelY - 5
        );
    });
}

// 顯示本次畫面中各乾燥 Stage 的顆數、最高信心度與平均信心度
function renderStageSummary(stageSummary) {
    if (!stageSummary.length) {
        stageSummaryBody.innerHTML =
            '<p class="muted-text">尚未偵測到龍眼</p>';
        return;
    }

    stageSummaryBody.innerHTML = stageSummary
        .map(item => `
            <div class="summary-item">
                <strong>${item.stage}</strong>
                <span>${item.count} 顆</span>
                <span>最高 ${item.maxConfidence}%</span>
                <span>平均 ${item.avgConfidence}%</span>
            </div>
        `)
        .join("");
}

// ============================================================
// 【儲存辨識紀錄】
// 將目前多階段辨識結果、數量、模型版本及時間寫入 Firestore detections。
// 每筆資料會綁定目前登入會員的 UID。
// ============================================================
async function saveDetectionRecord() {
    if (
        !currentUser ||
        latestStageSummary.length === 0
    ) {
        saveMessage.textContent =
            "目前沒有可以儲存的辨識結果。";
        return;
    }

    saveButton.disabled = true;
    saveButton.textContent = "儲存中…";
    saveMessage.textContent = "";

    try {
        await addDoc(collection(db, "detections"), {
            userId: currentUser.uid,
            userEmail: currentUser.email ?? "",

            primaryStage: latestPrimaryStage,
            primaryConfidence: latestPrimaryConfidence,

            stage: latestPrimaryStage,
            confidence: latestPrimaryConfidence,

            stageSummary: latestStageSummary,
            detectionCount: latestDetectionCount,

            modelVersion: MODEL_VERSION,
            timestamp: serverTimestamp()
        });

        saveMessage.textContent =
            "✅ 本次多階段辨識紀錄已儲存。";

    } catch (error) {
        console.error("Firebase 儲存失敗：", error);

        saveMessage.textContent =
            "❌ 儲存失敗，請確認 Firestore 權限。";
    } finally {
        saveButton.textContent =
            "💾 儲存本次紀錄";

        saveButton.disabled =
            latestStageSummary.length === 0;
    }
}

// 將 Firestore Timestamp 轉換成台灣常用日期時間格式
function formatTimestamp(timestamp) {
    if (!timestamp) {
        return "時間同步中";
    }

    return timestamp.toDate().toLocaleString(
        "zh-TW",
        {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false
        }
    );
}

// 將 stageSummary 轉成「Stage1 × N、Stage2 × N」形式供歷史表格顯示
function formatDistribution(data) {
    const summary = Array.isArray(data.stageSummary)
        ? data.stageSummary
        : [];

    if (!summary.length) {
        return data.stage
            ? `${data.stage} × 1`
            : "-";
    }

    return summary
        .map(item => `${item.stage} × ${item.count}`)
        .join("、");
}

// 取得一筆紀錄的主要 Stage，並統一轉成小寫供篩選及統計使用
function getPrimaryStage(data) {
    return String(
        data.primaryStage ?? data.stage ?? "-"
    ).toLowerCase();
}


// 將 Firestore Timestamp 轉換成 JavaScript Date
function getDocumentDate(data) {
    const date = data.timestamp?.toDate?.();
    return date instanceof Date ? date : null;
}


// 【歷史紀錄篩選】依 Stage 與指定日期篩選會員的辨識紀錄
function applyHistoryFilters() {
    const stageValue = historyStageFilter.value;
    const dateValue = historyDateFilter.value;

    const filteredDocuments = allHistoryDocuments.filter(
        documentSnapshot => {
            const data = documentSnapshot.data();

            const matchesStage =
                stageValue === "all" ||
                getPrimaryStage(data) === stageValue;

            let matchesDate = true;

            if (dateValue) {
                const documentDate = getDocumentDate(data);

                if (!documentDate) {
                    matchesDate = false;
                } else {
                    const localDate = [
                        documentDate.getFullYear(),
                        String(documentDate.getMonth() + 1).padStart(2, "0"),
                        String(documentDate.getDate()).padStart(2, "0")
                    ].join("-");

                    matchesDate = localDate === dateValue;
                }
            }

            return matchesStage && matchesDate;
        }
    );

    renderHistory(filteredDocuments);
}


// 【歷史紀錄表格】將篩選後的 Firestore 文件顯示於網頁表格
function renderHistory(documents) {
    historyBody.innerHTML = "";

    if (documents.length === allHistoryDocuments.length) {
        recordCount.textContent =
            `共顯示 ${documents.length} 筆`;
    } else {
        recordCount.textContent =
            `篩選後 ${documents.length} 筆／全部 ${allHistoryDocuments.length} 筆`;
    }

    if (documents.length === 0) {
        historyBody.innerHTML = `
            <tr>
                <td colspan="6" class="empty-row">
                    沒有符合條件的歷史紀錄
                </td>
            </tr>
        `;
        return;
    }

    documents.forEach(documentSnapshot => {
        const data = documentSnapshot.data();
        const row = document.createElement("tr");

        row.innerHTML = `
            <td>${formatTimestamp(data.timestamp)}</td>
            <td>
                <span class="stage-badge">
                    ${data.primaryStage ?? data.stage ?? "-"}
                </span>
            </td>
            <td>
                ${data.primaryConfidence ?? data.confidence ?? 0}%
            </td>
            <td>${data.detectionCount ?? 1}</td>
            <td>${formatDistribution(data)}</td>
            <td>${data.modelVersion ?? "-"}</td>
        `;

        historyBody.appendChild(row);
    });
}


// 【Stage 統計】累計 Stage1～Stage4 的龍眼數量及全部龍眼總數
function collectStageTotals(documents) {
    const totals = {
        stage1: 0,
        stage2: 0,
        stage3: 0,
        stage4: 0
    };

    let fruitTotal = 0;

    documents.forEach(documentSnapshot => {
        const data = documentSnapshot.data();

        if (
            Array.isArray(data.stageSummary) &&
            data.stageSummary.length > 0
        ) {
            data.stageSummary.forEach(item => {
                const stageKey = String(item.stage).toLowerCase();
                const count = Number(item.count ?? 0);

                if (stageKey in totals) {
                    totals[stageKey] += count;
                }

                fruitTotal += count;
            });
        } else {
            const stageKey = getPrimaryStage(data);
            const count = Number(data.detectionCount ?? 1);

            if (stageKey in totals) {
                totals[stageKey] += count;
            }

            fruitTotal += count;
        }
    });

    return {
        totals,
        fruitTotal
    };
}


// 【歷史資料分析】計算紀錄總數、龍眼總數、最多 Stage 與最新辨識時間
function renderHistoryAnalysis(documents) {
    const { totals, fruitTotal } =
        collectStageTotals(documents);

    const stageEntries = Object.entries(totals);
    const topStageEntry = stageEntries.reduce(
        (best, current) =>
            current[1] > best[1] ? current : best,
        ["-", 0]
    );

    const latestData =
        documents.length > 0
            ? documents[0].data()
            : null;

    analysisRecordTotal.textContent =
        String(documents.length);

    analysisFruitTotal.textContent =
        String(fruitTotal);

    analysisTopStage.textContent =
        topStageEntry[1] > 0
            ? `${topStageEntry[0].replace("stage", "Stage")}（${topStageEntry[1]}）`
            : "-";

    analysisLatestTime.textContent =
        latestData
            ? formatTimestamp(latestData.timestamp)
            : "-";

    renderCharts(totals);
}


// 【Chart.js 圖表】根據 Stage 累計數量建立長條圖與圓環圖
function renderCharts(totals) {
    const labels = ["Stage1", "Stage2", "Stage3", "Stage4"];
    const values = [
        totals.stage1,
        totals.stage2,
        totals.stage3,
        totals.stage4
    ];

    if (stageBarChart) {
        stageBarChart.destroy();
    }

    if (stagePieChart) {
        stagePieChart.destroy();
    }

    stageBarChart = new Chart(stageBarCanvas, {
        type: "bar",
        data: {
            labels,
            datasets: [
                {
                    label: "累計辨識數量",
                    data: values
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: {
                        precision: 0
                    }
                }
            },
            plugins: {
                legend: {
                    display: false
                }
            }
        }
    });

    stagePieChart = new Chart(stagePieCanvas, {
        type: "doughnut",
        data: {
            labels,
            datasets: [
                {
                    label: "Stage 數量比例",
                    data: values
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: "bottom"
                }
            }
        }
    });
}


// ============================================================
// 【Firestore 即時監聽】
// 讀取目前會員的 detections 紀錄，依時間由新到舊排序，
// 保留最新 50 筆並同步更新歷史表格及統計圖表。
// ============================================================
function listenToHistory(userId) {
    const historyQuery = query(
        collection(db, "detections"),
        where("userId", "==", userId),
        limit(100)
    );

    unsubscribeHistory = onSnapshot(
        historyQuery,
        snapshot => {
            const documents = [...snapshot.docs];

            documents.sort((a, b) => {
                const aTime =
                    a.data().timestamp?.toMillis?.() ?? 0;

                const bTime =
                    b.data().timestamp?.toMillis?.() ?? 0;

                return bTime - aTime;
            });

            allHistoryDocuments = documents.slice(0, 50);
            renderHistoryAnalysis(allHistoryDocuments);
            applyHistoryFilters();
        },
        error => {
            console.error(
                "讀取歷史紀錄失敗：",
                error
            );

            recordCount.textContent = "讀取失敗";

            historyBody.innerHTML = `
                <tr>
                    <td colspan="6" class="empty-row">
                        無法讀取會員歷史紀錄
                    </td>
                </tr>
            `;
        }
    );
}


// ============================================================
// 【風扇狀態讀取】
// GET /fan-status 取得 Flask 後端目前的風扇狀態，
// 並更新網頁上的 ON/OFF 文字與按鈕可用狀態。
// ============================================================
async function refreshFanState() {
    if (!fanStateText || !fanOnButton || !fanOffButton) {
        return;
    }

    try {
        const response = await fetch("/fan-status", {
            cache: "no-store"
        });

        if (!response.ok) {
            throw new Error(`讀取失敗：${response.status}`);
        }

        const data = await response.json();
        const isOn = data.fan === "on";

        fanStateText.textContent = isOn ? "ON" : "OFF";
        fanOnButton.disabled = isOn;
        fanOffButton.disabled = !isOn;
    } catch (error) {
        console.error("讀取風扇狀態失敗：", error);
        fanStateText.textContent = "連線失敗";
        fanOnButton.disabled = false;
        fanOffButton.disabled = false;
    }
}

// ============================================================
// 【風扇控制】
// POST /fan-control，將使用者選擇的 on/off 指令傳給 Flask 後端。
// ESP32 會再透過 /fan-status 取得此狀態並控制 Relay 與風扇。
// ============================================================
async function setFanState(state) {
    if (!fanOnButton || !fanOffButton || !fanStateText || !fanControlMessage) {
        return;
    }

    fanOnButton.disabled = true;
    fanOffButton.disabled = true;
    fanControlMessage.textContent = "控制指令傳送中...";

    try {
        const response = await fetch("/fan-control", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ fan: state })
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.error || `控制失敗：${response.status}`);
        }

        fanStateText.textContent = data.fan === "on" ? "ON" : "OFF";
        fanControlMessage.textContent =
            data.fan === "on"
                ? "已送出開啟風扇指令。"
                : "已送出關閉風扇指令。";

        await refreshFanState();
    } catch (error) {
        console.error("風扇控制失敗：", error);
        fanControlMessage.textContent = `風扇控制失敗：${error.message}`;
        fanOnButton.disabled = false;
        fanOffButton.disabled = false;
    }
}

// 綁定「開啟風扇」按鈕
if (fanOnButton) {
    fanOnButton.addEventListener("click", () => setFanState("on"));
}

// 綁定「關閉風扇」按鈕
if (fanOffButton) {
    fanOffButton.addEventListener("click", () => setFanState("off"));
}

// 每 2 秒自動向 Flask 更新一次目前風扇狀態
setInterval(() => {
    if (currentUser) {
        refreshFanState();
    }
}, 2000);

// ============================================================
// 【事件綁定】攝影機、儲存紀錄與歷史資料篩選按鈕
// ============================================================
startButton.addEventListener("click", startCamera);
stopButton.addEventListener("click", stopCamera);
saveButton.addEventListener(
    "click",
    saveDetectionRecord
);

historyStageFilter.addEventListener(
    "change",
    applyHistoryFilters
);

historyDateFilter.addEventListener(
    "change",
    applyHistoryFilters
);

clearFilterButton.addEventListener("click", () => {
    historyStageFilter.value = "all";
    historyDateFilter.value = "";
    applyHistoryFilters();
});