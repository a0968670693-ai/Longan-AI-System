# 【一、函式庫載入】匯入系統路徑、時間、影像處理、PyTorch 與 Flask 所需套件。
import sys
import time
from collections import defaultdict
from pathlib import Path
from threading import Lock

import cv2
import numpy as np
import torch
from flask import Flask, jsonify, render_template, request
from flask_cors import CORS

# 【二、YOLOv9 專案路徑】取得目前程式位置，設定 YOLOv9 專案根目錄。
FILE = Path(__file__).resolve()
YOLO_ROOT = FILE.parents[1]

# 將 YOLOv9 根目錄加入 Python 搜尋路徑，以便匯入模型與工具函式。
if str(YOLO_ROOT) not in sys.path:
    sys.path.insert(0, str(YOLO_ROOT))

# 匯入 YOLOv9 模型載入、影像縮放、非極大值抑制與座標還原等工具。
from models.common import DetectMultiBackend
from utils.augmentations import letterbox
from utils.general import check_img_size, non_max_suppression, scale_boxes
from utils.torch_utils import select_device

# 【三、模型與推論參數】指定四階段龍眼辨識模型的最佳權重 best.pt。
WEIGHTS_PATH = (
    YOLO_ROOT
    / "runs"
    / "train"
    / "longan_stage1_stage2_stage3_stage4"
    / "weights"
    / "best.pt"
)

# 設定輸入影像尺寸、最低辨識信心度、IoU 閾值與運算裝置。
IMAGE_SIZE = 640
CONFIDENCE_THRESHOLD = 0.25
IOU_THRESHOLD = 0.45
DEVICE = "0"

# 【四、Flask 伺服器】建立網站後端，指定 HTML 模板與靜態檔案資料夾。
app = Flask(
    __name__,
    template_folder="templates",
    static_folder="static",
)

# 允許跨來源請求，方便網頁與後端 API 進行資料交換。
CORS(app)

# 【五、辨識狀態暫存】保存最近一次辨識結果，提供 ESP32 查詢。
latest_result = {
    "stage": "--",
    "confidence": 0.0,
    "stageSummary": [],
    "detectionCount": 0,
}

# 依使用者 ID 保存最新結果；Lock 避免多個請求同時存取時發生衝突。
latest_results_by_user = {}
latest_result_lock = Lock()

print("=" * 60)
print(f"YOLO 根目錄：{YOLO_ROOT}")
print(f"模型位置：{WEIGHTS_PATH}")
print("=" * 60)

# 【六、模型檔案檢查】若找不到權重檔，停止啟動並提示檢查路徑。
if not WEIGHTS_PATH.exists():
    raise FileNotFoundError(
        f"找不到模型檔案：{WEIGHTS_PATH}\n"
        "請確認 best.pt 的資料夾名稱是否正確。"
    )

# 【七、載入 YOLOv9 模型】選擇運算裝置並載入已訓練好的模型。
device = select_device(DEVICE)

model = DetectMultiBackend(
    str(WEIGHTS_PATH),
    device=device,
    dnn=False,
    data=None,
    fp16=False,
)

# 取得模型步幅、類別名稱與模型類型，供後續影像前處理使用。
stride = model.stride
class_names = model.names
is_pytorch_model = model.pt

# 確認輸入尺寸符合模型步幅要求。
image_size = check_img_size(
    (IMAGE_SIZE, IMAGE_SIZE),
    s=stride,
)

# 預先執行模型暖機，減少首次推論的額外延遲。
model.warmup(
    imgsz=(1, 3, image_size[0], image_size[1])
)

print("YOLOv9 模型載入完成")
print(f"類別名稱：{class_names}")


# 【八、乾燥階段統計】將偵測結果依 Stage 分組，計算數量、最高及平均信心度。
def build_stage_summary(detections_result):
    grouped = defaultdict(list)

    for detection in detections_result:
        grouped[detection["class_name"]].append(
            float(detection["confidence"])
        )

    summary = []

    for stage_name, confidence_values in grouped.items():
        summary.append(
            {
                "stage": stage_name,
                "count": len(confidence_values),
                "maxConfidence": round(max(confidence_values), 1),
                "avgConfidence": round(
                    sum(confidence_values) / len(confidence_values),
                    1,
                ),
            }
        )

    summary.sort(
        key=lambda item: (
            item["count"],
            item["maxConfidence"],
        ),
        reverse=True,
    )

    return summary


# 【九、YOLOv9 影像辨識主函式】接收影像，完成前處理、推論及結果整理。
def detect_image(original_frame):
    start_time = time.time()

# 依模型輸入尺寸縮放並補邊，保留原影像比例。
    processed_image = letterbox(
        original_frame,
        image_size,
        stride=stride,
        auto=is_pytorch_model,
    )[0]

# 將影像由 HWC/BGR 轉成 CHW/RGB，符合模型輸入格式。
    processed_image = processed_image.transpose((2, 0, 1))[::-1]
    processed_image = np.ascontiguousarray(processed_image)

# 將影像轉為張量並移至模型裝置，再正規化像素值。
    image_tensor = torch.from_numpy(processed_image).to(model.device)
    image_tensor = (
        image_tensor.half()
        if model.fp16
        else image_tensor.float()
    )
    image_tensor /= 255.0

    if image_tensor.ndim == 3:
        image_tensor = image_tensor.unsqueeze(0)

# 執行 YOLOv9 推論，取得候選物件偵測結果。
    prediction = model(
        image_tensor,
        augment=False,
        visualize=False,
    )

# 使用非極大值抑制（NMS），移除重複或重疊過高的候選框。
    prediction = non_max_suppression(
        prediction,
        CONFIDENCE_THRESHOLD,
        IOU_THRESHOLD,
        classes=None,
        agnostic=False,
        max_det=1000,
    )

    detections_result = []
    detections = prediction[0]

# 若有偵測到物件，將框座標還原至原始影像大小。
    if len(detections):
        detections[:, :4] = scale_boxes(
            image_tensor.shape[2:],
            detections[:, :4],
            original_frame.shape,
        ).round()

# 逐一整理類別、信心度及邊界框座標，供前端繪製辨識框。
        for *bounding_box, confidence, class_id in detections:
            class_index = int(class_id)
            confidence_value = float(confidence)
            class_name = str(class_names[class_index])

            x1, y1, x2, y2 = [
                int(value.item())
                for value in bounding_box
            ]

            detections_result.append(
                {
                    "class_id": class_index,
                    "class_name": class_name,
                    "confidence": round(confidence_value * 100, 1),
                    "box": {
                        "x1": x1,
                        "y1": y1,
                        "x2": x2,
                        "y2": y2,
                    },
                }
            )

# 統計各階段的偵測數量與信心度。
    stage_summary = build_stage_summary(detections_result)

# 以統計排序後的第一個階段作為主要乾燥階段；無偵測則回傳預設值。
    if stage_summary:
        primary_stage = stage_summary[0]["stage"]
        primary_confidence = stage_summary[0]["maxConfidence"]
    else:
        primary_stage = "--"
        primary_confidence = 0.0

# 計算本次影像推論處理時間及對應 FPS。
    elapsed_time = time.time() - start_time
    fps = 1.0 / elapsed_time if elapsed_time > 0 else 0.0

# 回傳主要階段、信心度、各階段統計、偵測框及影像尺寸等資訊。
    return {
        "stage": primary_stage,
        "confidence": primary_confidence,
        "primaryStage": primary_stage,
        "primaryConfidence": primary_confidence,
        "stageSummary": stage_summary,
        "detectionCount": len(detections_result),
        "fps": round(fps, 1),
        "detections": detections_result,
        "image_width": original_frame.shape[1],
        "image_height": original_frame.shape[0],
    }


# 【十、網站首頁】開啟根網址時，回傳 index.html 網頁。
@app.route("/")
def home():
    return render_template("index.html")


# 【十一、伺服器狀態 API】提供伺服器、模型及類別等狀態資訊。
@app.route("/status")
def status():
    return jsonify(
        {
            "server": "正常運作",
            "model": "正常運作",
            "weights": str(WEIGHTS_PATH),
            "classes": class_names,
        }
    )


# 【十二、影像辨識 API】接收網頁上傳的影像，執行 YOLOv9 辨識並回傳 JSON。
@app.route("/detect", methods=["POST"])
def detect():
    try:
# 檢查請求是否包含 image 欄位，避免空資料進入模型。
        if "image" not in request.files:
            return jsonify(
                {
                    "success": False,
                    "error": "沒有收到 image 欄位",
                }
            ), 400

        image_file = request.files["image"]
        user_id = request.form.get("userId", "").strip()

        if image_file.filename == "":
            return jsonify(
                {
                    "success": False,
                    "error": "沒有收到圖片內容",
                }
            ), 400

# 將上傳的圖片位元組轉成 OpenCV 可處理的影像。
        image_bytes = image_file.read()
        image_array = np.frombuffer(
            image_bytes,
            dtype=np.uint8,
        )

        original_frame = cv2.imdecode(
            image_array,
            cv2.IMREAD_COLOR,
        )

        if original_frame is None:
            return jsonify(
                {
                    "success": False,
                    "error": "圖片格式無法讀取",
                }
            ), 400

# 呼叫 YOLOv9 辨識主函式，取得各階段及邊界框結果。
        result = detect_image(original_frame)

# 整理主要階段、信心度與數量，供 ESP32 的 /latest API 使用。
        latest_payload = {
            "stage": result["primaryStage"],
            "confidence": result["primaryConfidence"],
            "primaryStage": result["primaryStage"],
            "primaryConfidence": result["primaryConfidence"],
            "stageSummary": result["stageSummary"],
            "detectionCount": result["detectionCount"],
        }

        global latest_result

# 更新最新辨識結果；若有使用者 ID，也保存該使用者的最新結果。
        with latest_result_lock:
            latest_result = latest_payload

            if user_id:
                latest_results_by_user[user_id] = latest_payload

# 將辨識結果以 JSON 格式回傳給網頁前端。
        return jsonify(
            {
                "success": True,
                **result,
            }
        )

    except Exception as error:
        print(f"辨識錯誤：{error}")

        return jsonify(
            {
                "success": False,
                "error": str(error),
            }
        ), 500


# 【十三、最新辨識結果 API】提供 ESP32 讀取最新 Stage 與 Confidence。
@app.route("/latest")
def latest():
    user_id = request.args.get("userId", "").strip()

    with latest_result_lock:
        if user_id:
            result = latest_results_by_user.get(
                user_id,
                {
                    "stage": "--",
                    "confidence": 0.0,
                    "primaryStage": "--",
                    "primaryConfidence": 0.0,
                    "stageSummary": [],
                    "detectionCount": 0,
                },
            )
        else:
            result = latest_result

    return jsonify(result)


# ==============================
# 風扇遠端控制
# ==============================
# 【十四、風扇狀態暫存】預設關閉，使用鎖定機制保護共享狀態。
fan_state = {"fan": "off"}
fan_state_lock = Lock()


# 【十五、風扇狀態 API】供 ESP32 或網頁查詢目前設定的 ON/OFF 狀態。
@app.route("/fan-status")
def fan_status():
    with fan_state_lock:
        return jsonify(fan_state)


# 【十六、風扇控制 API】接收網頁手動送出的 ON/OFF 指令。
@app.route("/fan-control", methods=["POST"])
def fan_control():
    data = request.get_json(silent=True) or {}
    state = str(data.get("fan", "")).strip().lower()

# 僅接受 on 或 off，避免不合法的控制值。
    if state not in ("on", "off"):
        return jsonify({
            "success": False,
            "error": "fan 必須是 on 或 off"
        }), 400

    with fan_state_lock:
        fan_state["fan"] = state

    print(f"風扇遠端控制：{state.upper()}")

    return jsonify({
        "success": True,
        "fan": state
    })


# 【十七、啟動 Flask】監聽 5000 埠，啟用多執行緒處理請求。
if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False,
        threaded=True,
        use_reloader=False,
    )
