```cpp
// ============================================================
// 龍眼乾燥 AI 辨識與風扇控制系統
// 功能：
// 1. ESP32 連接 Wi-Fi / 手機熱點
// 2. 透過 HTTPS 連線至 Flask + ngrok 伺服器
// 3. 取得 YOLO 辨識的龍眼乾燥階段與信心度
// 4. 將辨識結果顯示於 OLED
// 5. 讀取網站上的風扇控制狀態
// 6. 透過 Relay（繼電器）控制風扇開關
// ============================================================


// ==============================
// 引入函式庫
// ==============================

// ESP32 Wi-Fi 功能
#include <WiFi.h>

// HTTPS 安全連線
#include <WiFiClientSecure.h>

// HTTP / HTTPS GET 請求
#include <HTTPClient.h>

// I2C 通訊，用於 OLED
#include <Wire.h>

// OLED 圖形顯示函式庫
#include <Adafruit_GFX.h>

// SH1106 OLED 驅動函式庫
#include <Adafruit_SH110X.h>

// JSON 資料解析
#include <ArduinoJson.h>


// ==============================
// Wi-Fi 設定
// ==============================

// 手機熱點或 Wi-Fi 名稱
const char* WIFI_NAME = "zzz";

// Wi-Fi 密碼
const char* WIFI_PASSWORD = "k2088968";


// Flask 伺服器透過 ngrok 對外提供的 API
// 此 API 用來取得最新 YOLO 辨識結果
const char* LATEST_URL =
  "https://pronto-counting-lark.ngrok-free.dev/latest";


// 此 API 用來取得網站設定的風扇開關狀態
// Flask 回傳格式：
// {"fan":"on"}
// 或
// {"fan":"off"}
const char* FAN_STATUS_URL =
  "https://pronto-counting-lark.ngrok-free.dev/fan-status";


// ==============================
// OLED 設定
// ==============================

// OLED 寬度：128 pixels
#define SCREEN_WIDTH 128

// OLED 高度：64 pixels
#define SCREEN_HEIGHT 64

// OLED 不使用獨立 Reset Pin
#define OLED_RESET -1

// OLED I2C 位址
#define OLED_ADDRESS 0x3C

// ESP32 I2C SDA 腳位
#define SDA_PIN 21

// ESP32 I2C SCL 腳位
#define SCL_PIN 22


// 建立 SH1106 OLED 顯示物件
Adafruit_SH1106G display(
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  &Wire,
  OLED_RESET
);


// ==============================
// Relay 繼電器設定
// ==============================

// 繼電器控制腳位接 ESP32 GPIO 25
#define RELAY_PIN 25

// HIGH 代表開啟繼電器 / 風扇
#define RELAY_ON HIGH

// LOW 代表關閉繼電器 / 風扇
#define RELAY_OFF LOW


// 紀錄目前風扇狀態
// false = 關閉
// true  = 開啟
bool fanOn = false;


// ==============================
// HTTP 請求時間設定
// ==============================

// 紀錄上一次向伺服器請求資料的時間
unsigned long previousRequestTime = 0;

// 每 1000 ms（1 秒）向伺服器更新一次資料
const unsigned long REQUEST_INTERVAL = 1000;


// ==============================
// YOLO 辨識資料
// ==============================

// 儲存目前辨識出的龍眼乾燥階段
// 尚未取得資料時顯示 "--"
String lastStage = "--";

// 儲存 YOLO 辨識信心度
float lastConfidence = 0.0;


// ============================================================
// OLED 顯示函式
// ============================================================

void updateOLED() {

  // 清除上一個畫面
  display.clearDisplay();

  // 設定 OLED 文字顏色為白色
  display.setTextColor(SH110X_WHITE);


  // ------------------------------
  // 顯示系統名稱
  // ------------------------------

  display.setTextSize(1);
  display.setCursor(34, 0);
  display.println("Longan AI");


  // ------------------------------
  // 顯示 YOLO 辨識階段
  // ------------------------------

  display.setTextSize(2);
  display.setCursor(0, 18);
  display.print(lastStage);


  // ------------------------------
  // 顯示辨識信心度
  // ------------------------------

  display.setTextSize(1);
  display.setCursor(0, 43);

  display.print("Conf: ");

  // 顯示到小數點後 1 位
  display.print(lastConfidence, 1);

  display.println("%");


  // ------------------------------
  // 顯示風扇目前狀態
  // ------------------------------

  display.setCursor(0, 54);
  display.print("Fan: ");

  // 根據 fanOn 顯示 ON 或 OFF
  display.print(fanOn ? "ON" : "OFF");


  // 將以上內容真正更新至 OLED
  display.display();
}


// ============================================================
// OLED 訊息顯示函式
// 用於顯示 Wi-Fi 連線等系統訊息
// ============================================================

void showMessage(const String& msg) {

  // 清除 OLED
  display.clearDisplay();

  display.setTextColor(SH110X_WHITE);
  display.setTextSize(1);

  // 將文字顯示在畫面中央附近
  display.setCursor(0, 25);

  display.println(msg);

  // 更新 OLED
  display.display();
}


// ============================================================
// Wi-Fi 連線函式
// ============================================================

void connectWiFi() {

  // OLED 顯示正在連線
  showMessage("Connecting WiFi...");


  // 將 ESP32 設為 Wi-Fi Station 模式
  // 代表 ESP32 主動連接路由器或手機熱點
  WiFi.mode(WIFI_STA);


  // 使用設定好的 Wi-Fi 名稱及密碼進行連線
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);


  Serial.print("Connecting WiFi");


  // 紀錄重新嘗試次數
  int retry = 0;


  // 尚未成功連線時持續等待
  // 最多嘗試 40 次
  // 每次等待 500 ms
  // 最長約等待 20 秒
  while (
    WiFi.status() != WL_CONNECTED &&
    retry < 40
  ) {

    delay(500);

    Serial.print(".");

    retry++;
  }


  Serial.println();


  // ==============================
  // 判斷 Wi-Fi 是否成功連線
  // ==============================

  if (WiFi.status() == WL_CONNECTED) {

    Serial.println("WiFi connected");

    // 顯示 ESP32 取得的區域網路 IP
    Serial.print("ESP32 IP: ");
    Serial.println(WiFi.localIP());

  } else {

    // Wi-Fi 連線失敗
    Serial.println("WiFi Error");

    // OLED 顯示錯誤訊息
    showMessage("WiFi Error");
  }
}


// ============================================================
// 共用 HTTPS GET 函式
//
// 功能：
// ESP32 向指定網址發送 HTTPS GET Request
//
// url  = 要連線的 API
// body = 儲存伺服器回傳的內容
//
// 成功回傳 true
// 失敗回傳 false
// ============================================================

bool httpsGet(const char* url, String& body) {

  // 建立 HTTPS Client
  WiFiClientSecure client;


  // 不驗證 SSL 憑證
  // 適合目前 ngrok 測試環境使用
  client.setInsecure();


  // HTTPS Client Timeout 設為 10 秒
  client.setTimeout(10000);


  // 建立 HTTP Client
  HTTPClient http;


  // 設定連線 Timeout
  http.setConnectTimeout(10000);

  // 設定資料等待 Timeout
  http.setTimeout(10000);


  // 嘗試建立 HTTPS 連線
  if (!http.begin(client, url)) {

    // 無法建立連線
    return false;
  }


  // ==============================
  // HTTP Header
  // ==============================

  // 跳過 ngrok 免費版瀏覽器警告頁面
  http.addHeader(
    "ngrok-skip-browser-warning",
    "true"
  );


  // 設定 ESP32 的 User-Agent
  http.addHeader(
    "User-Agent",
    "ESP32-Longan-AI"
  );


  // ==============================
  // 發送 GET Request
  // ==============================

  int code = http.GET();


  // HTTP 200 = 請求成功
  if (code == HTTP_CODE_OK) {

    // 取得 Flask API 回傳的內容
    body = http.getString();


    // 結束 HTTP 連線
    http.end();


    return true;
  }


  // ==============================
  // HTTP 請求失敗
  // ==============================

  Serial.print("HTTP failed: ");
  Serial.println(code);


  // 關閉 HTTP 連線
  http.end();


  return false;
}


// ============================================================
// 取得 YOLO 最新辨識結果
// ============================================================

void updateDetection() {

  // 儲存 Flask API 回傳內容
  String body;


  // 呼叫 /latest API
  if (!httpsGet(LATEST_URL, body)) {

    Serial.println("latest offline");

    return;
  }


  // 建立 JSON 文件
  StaticJsonDocument<512> doc;


  // 將 Flask 回傳的 JSON 字串解析
  if (deserializeJson(doc, body)) {

    Serial.println("latest JSON error");

    return;
  }


  // ==============================
  // 取得辨識資料
  // ==============================

  // 取得 stage
  // 如果 JSON 中沒有 stage
  // 預設使用 "--"
  lastStage = doc["stage"] | "--";


  // 取得 confidence
  // 如果不存在則預設為 0
  lastConfidence = doc["confidence"] | 0.0;


  // ==============================
  // 將 Stage 第一個字母改成大寫
  //
  // 例如：
  // stage1 → Stage1
  // stage2 → Stage2
  // ==============================

  if (
    lastStage.length() > 0 &&
    lastStage != "--"
  ) {

    lastStage.setCharAt(
      0,
      toupper(lastStage.charAt(0))
    );
  }


  // ==============================
  // Serial Monitor 顯示辨識結果
  // ==============================

  Serial.print("Stage: ");

  Serial.print(lastStage);

  Serial.print(" / ");

  Serial.print(lastConfidence, 1);

  Serial.println("%");
}


// ============================================================
// 取得網站上的風扇控制狀態
// ============================================================

void updateFanControl() {

  // 儲存 Flask 回傳資料
  String body;


  // 向 /fan-status API 發送 GET Request
  if (!httpsGet(FAN_STATUS_URL, body)) {

    Serial.println("fan-status offline");

    return;
  }


  // 建立 JSON 文件
  StaticJsonDocument<128> doc;


  // 解析 JSON
  if (deserializeJson(doc, body)) {

    Serial.println("fan-status JSON error");

    return;
  }


  // ==============================
  // 取得 fan 狀態
  //
  // Flask 回傳：
  // {"fan":"on"}
  //
  // 或：
  // {"fan":"off"}
  //
  // 如果沒有取得 fan
  // 預設設定為 off
  // ==============================

  String state = doc["fan"] | "off";


  // ==============================
  // 根據網站狀態控制 Relay
  // ==============================

  if (state == "on") {

    // 更新程式中的風扇狀態
    fanOn = true;

    // Relay 開啟
    digitalWrite(
      RELAY_PIN,
      RELAY_ON
    );

  } else {

    // 更新程式中的風扇狀態
    fanOn = false;

    // Relay 關閉
    digitalWrite(
      RELAY_PIN,
      RELAY_OFF
    );
  }


  // Serial Monitor 顯示目前風扇狀態
  Serial.print("Fan: ");

  Serial.println(
    fanOn ? "ON" : "OFF"
  );
}


// ============================================================
// Setup
// ESP32 開機時只執行一次
// ============================================================

void setup() {

  // 開啟 Serial Monitor
  // Baud Rate = 115200
  Serial.begin(115200);


  // ==============================
  // Relay 初始化
  // ==============================

  // 將 Relay Pin 設定為輸出
  pinMode(RELAY_PIN, OUTPUT);


  // 安全起見
  // ESP32 開機時先關閉風扇
  digitalWrite(
    RELAY_PIN,
    RELAY_OFF
  );


  // 程式內的風扇狀態也設為 false
  fanOn = false;


  // ==============================
  // I2C 初始化
  // ==============================

  // SDA = GPIO 21
  // SCL = GPIO 22
  Wire.begin(
    SDA_PIN,
    SCL_PIN
  );


  // ==============================
  // OLED 初始化
  // ==============================

  if (!display.begin(OLED_ADDRESS, true)) {

    // 找不到 OLED
    Serial.println("OLED not found");


    // 停止程式繼續執行
    while (true) {

      delay(1000);
    }
  }


  // 清除 OLED 畫面
  display.clearDisplay();

  // 更新 OLED
  display.display();


  // ==============================
  // 連接 Wi-Fi
  // ==============================

  connectWiFi();


  // 顯示初始資訊
  updateOLED();
}


// ============================================================
// Loop
// ESP32 開機後會持續重複執行
// ============================================================

void loop() {

  // ==============================
  // 檢查 Wi-Fi
  // ==============================

  // 如果 Wi-Fi 中斷
  // 則重新執行連線
  if (WiFi.status() != WL_CONNECTED) {

    connectWiFi();
  }


  // 取得 ESP32 開機至今的時間
  // 單位：毫秒
  unsigned long now = millis();


  // ==============================
  // 每隔 1 秒更新一次
  // ==============================

  if (
    now - previousRequestTime
    >= REQUEST_INTERVAL
  ) {

    // 更新上一次執行時間
    previousRequestTime = now;


    // ------------------------------
    // 1. 從 Flask 取得 YOLO 辨識結果
    // ------------------------------
    updateDetection();


    // ------------------------------
    // 2. 從 Flask 取得網站風扇控制狀態
    // ------------------------------
    updateFanControl();


    // ------------------------------
    // 3. 將最新資料顯示至 OLED
    // ------------------------------
    updateOLED();
  }
}