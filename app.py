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

FILE = Path(__file__).resolve()
YOLO_ROOT = FILE.parents[1]

if str(YOLO_ROOT) not in sys.path:
    sys.path.insert(0, str(YOLO_ROOT))

from models.common import DetectMultiBackend
from utils.augmentations import letterbox
from utils.general import check_img_size, non_max_suppression, scale_boxes
from utils.torch_utils import select_device

WEIGHTS_PATH = (
    YOLO_ROOT
    / "runs"
    / "train"
    / "longan_stage1_stage2_stage3_stage4"
    / "weights"
    / "best.pt"
)

IMAGE_SIZE = 640
CONFIDENCE_THRESHOLD = 0.25
IOU_THRESHOLD = 0.45
DEVICE = "0"

app = Flask(
    __name__,
    template_folder="templates",
    static_folder="static",
)

CORS(app)

latest_result = {
    "stage": "--",
    "confidence": 0.0,
    "stageSummary": [],
    "detectionCount": 0,
}

latest_results_by_user = {}
latest_result_lock = Lock()

print("=" * 60)
print(f"YOLO 根目錄：{YOLO_ROOT}")
print(f"模型位置：{WEIGHTS_PATH}")
print("=" * 60)

if not WEIGHTS_PATH.exists():
    raise FileNotFoundError(
        f"找不到模型檔案：{WEIGHTS_PATH}\n"
        "請確認 best.pt 的資料夾名稱是否正確。"
    )

device = select_device(DEVICE)

model = DetectMultiBackend(
    str(WEIGHTS_PATH),
    device=device,
    dnn=False,
    data=None,
    fp16=False,
)

stride = model.stride
class_names = model.names
is_pytorch_model = model.pt

image_size = check_img_size(
    (IMAGE_SIZE, IMAGE_SIZE),
    s=stride,
)

model.warmup(
    imgsz=(1, 3, image_size[0], image_size[1])
)

print("YOLOv9 模型載入完成")
print(f"類別名稱：{class_names}")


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


def detect_image(original_frame):
    start_time = time.time()

    processed_image = letterbox(
        original_frame,
        image_size,
        stride=stride,
        auto=is_pytorch_model,
    )[0]

    processed_image = processed_image.transpose((2, 0, 1))[::-1]
    processed_image = np.ascontiguousarray(processed_image)

    image_tensor = torch.from_numpy(processed_image).to(model.device)
    image_tensor = (
        image_tensor.half()
        if model.fp16
        else image_tensor.float()
    )
    image_tensor /= 255.0

    if image_tensor.ndim == 3:
        image_tensor = image_tensor.unsqueeze(0)

    prediction = model(
        image_tensor,
        augment=False,
        visualize=False,
    )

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

    if len(detections):
        detections[:, :4] = scale_boxes(
            image_tensor.shape[2:],
            detections[:, :4],
            original_frame.shape,
        ).round()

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

    stage_summary = build_stage_summary(detections_result)

    if stage_summary:
        primary_stage = stage_summary[0]["stage"]
        primary_confidence = stage_summary[0]["maxConfidence"]
    else:
        primary_stage = "--"
        primary_confidence = 0.0

    elapsed_time = time.time() - start_time
    fps = 1.0 / elapsed_time if elapsed_time > 0 else 0.0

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


@app.route("/")
def home():
    return render_template("index.html")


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


@app.route("/detect", methods=["POST"])
def detect():
    try:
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

        result = detect_image(original_frame)

        latest_payload = {
            "stage": result["primaryStage"],
            "confidence": result["primaryConfidence"],
            "primaryStage": result["primaryStage"],
            "primaryConfidence": result["primaryConfidence"],
            "stageSummary": result["stageSummary"],
            "detectionCount": result["detectionCount"],
        }

        global latest_result

        with latest_result_lock:
            latest_result = latest_payload

            if user_id:
                latest_results_by_user[user_id] = latest_payload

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
fan_state = {"fan": "off"}
fan_state_lock = Lock()


@app.route("/fan-status")
def fan_status():
    with fan_state_lock:
        return jsonify(fan_state)


@app.route("/fan-control", methods=["POST"])
def fan_control():
    data = request.get_json(silent=True) or {}
    state = str(data.get("fan", "")).strip().lower()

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


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False,
        threaded=True,
        use_reloader=False,
    )
