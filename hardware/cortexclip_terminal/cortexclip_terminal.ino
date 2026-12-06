#include <Arduino.h>
#include <ArduinoJson.h>
#include <BLE.h>  // Built-in Arduino-ESP32 4.x BLE device and server API.
#include <U8g2lib.h>
#include <esp32-hal-rmt.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <math.h>

#define JOY_X 5
#define JOY_Y 6
#define JOY_SW 7
#define LED_PIN 10
#define NUM_LEDS 8

constexpr uint8_t MAX_BRIGHTNESS = 96;
constexpr int JOY_TRIGGER = 220;
constexpr int JOY_RELEASE = 140;
constexpr bool X_LEFT_IS_LOW = true, Y_UP_IS_LOW = true;
constexpr uint32_t HORIZONTAL_COOLDOWN_MS = 220;
constexpr uint32_t FORGET_HOLD_MS = 260;
constexpr uint32_t AXIS_DEBOUNCE_MS = 16;
constexpr uint32_t NEUTRAL_REARM_MS = 24;
constexpr char DEVICE_NAME[] = "CortexClip-Terminal";
const BLEUUID NUS("6E400001-B5A3-F393-E0A9-E50E24DCCA9E");
const BLEUUID NUS_RX("6E400002-B5A3-F393-E0A9-E50E24DCCA9E");
const BLEUUID NUS_TX("6E400003-B5A3-F393-E0A9-E50E24DCCA9E");

U8G2_SSD1309_128X64_NONAME0_F_4W_SW_SPI oled(
    U8G2_R0, /* clock */ 41, /* data */ 42, /* CS */ 4,
    /* DC */ 1, /* reset */ 2);

enum class Mode { Rec, DejaVu, Privacy, Sleep };
enum class Direction { Neutral, Left, Right, Up, Down, Between };
enum class Feedback { None, Star, Wiped };

struct Status {
  Mode mode = Mode::Rec;
  int salience = 50, memories = 0, similarity = 0, progress = 0;
  char message[22] = {};
  bool connected = false;
  bool received = false;
};

BLECharacteristic tx;
BLEAdvertising advertising;
QueueHandle_t updates;
Status current;
Feedback feedback = Feedback::None;
uint32_t feedbackAt = 0;
bool oledReady = false, bleReady = false, ledReady = false, redraw = true;
int joyCenterX = 2048, joyCenterY = 2048;
uint8_t ledBuf[NUM_LEDS][3] = {};
rmt_data_t ledSymbols[NUM_LEDS * 24] = {};

void setLed(int idx, int r, int g, int b) {
  if (idx < 0 || idx >= NUM_LEDS) return;
  const auto scale = [](int c) -> uint8_t {
    return static_cast<uint8_t>((constrain(c, 0, 255) * MAX_BRIGHTNESS) / 255);
  };
  ledBuf[idx][0] = scale(g);  // WS2812B wire order: G, R, B
  ledBuf[idx][1] = scale(r);
  ledBuf[idx][2] = scale(b);
}

void fillLeds(int r, int g, int b) {
  for (int i = 0; i < NUM_LEDS; ++i) setLed(i, r, g, b);
}

bool showLeds() {
  if (!ledReady) return false;
  size_t sym = 0;
  for (int i = 0; i < NUM_LEDS; ++i) {
    for (int ch = 0; ch < 3; ++ch) {
      const uint8_t val = ledBuf[i][ch];
      for (int bit = 7; bit >= 0; --bit) {
        if (val & (1U << bit)) {
          ledSymbols[sym].level0 = 1;
          ledSymbols[sym].duration0 = 8;
          ledSymbols[sym].level1 = 0;
          ledSymbols[sym].duration1 = 4;
        } else {
          ledSymbols[sym].level0 = 1;
          ledSymbols[sym].duration0 = 4;
          ledSymbols[sym].level1 = 0;
          ledSymbols[sym].duration1 = 8;
        }
        ++sym;
      }
    }
  }
  return rmtWrite(LED_PIN, ledSymbols, NUM_LEDS * 24, 100);
}

void calibrateJoystick() {
  long sumX = 0, sumY = 0;
  for (int i = 0; i < 16; ++i) {
    sumX += analogRead(JOY_X);
    sumY += analogRead(JOY_Y);
    delay(3);
  }
  const int avgX = static_cast<int>(sumX / 16);
  const int avgY = static_cast<int>(sumY / 16);
  joyCenterX = (avgX >= 800 && avgX <= 3300) ? avgX : 2048;
  joyCenterY = (avgY >= 800 && avgY <= 3300) ? avgY : 2048;
}

void receiveStatus(BLECharacteristic &characteristic, const BLEConnInfo &) {
  size_t length = 0;
  const uint8_t *bytes = characteristic.getValue(&length);
  if (!bytes || length == 0 || length > 180) return;

  JsonDocument doc;
  if (deserializeJson(doc, bytes, length, DeserializationOption::NestingLimit(2))) return;
  Status next;
  const char *mode = doc["m"] | "";
  if (!strcmp(mode, "DEJA_VU")) next.mode = Mode::DejaVu;
  else if (!strcmp(mode, "PRIVACY")) next.mode = Mode::Privacy;
  else if (!strcmp(mode, "SLEEP")) next.mode = Mode::Sleep;
  else if (strcmp(mode, "REC")) return;

  next.salience = constrain(doc["s"] | 50, 0, 100);
  next.memories = max(0, doc["n"] | 0);
  next.similarity = constrain(doc["sim"] | 0, 0, 100);
  next.progress = constrain(doc["p"] | 0, 0, 100);
  const char *message = doc["msg"] | "";
  size_t out = 0;
  for (size_t i = 0; message[i] && out < sizeof(next.message) - 1; ++i) {
    const uint8_t ch = message[i];
    if ((ch & 0xC0) == 0x80) continue;  // One fallback glyph per UTF-8 character.
    next.message[out++] = ch >= 32 && ch < 127 ? ch : '?';
  }
  next.connected = next.received = true;
  xQueueOverwrite(updates, &next);
}

bool startBle() {
  BTStatus result = BLE.begin(DEVICE_NAME);
  if (!result) {
    Serial.printf("BLE begin failed: %s\n", result.toString());
    return false;
  }
  BLE.setMTU(247);
  BLEServer server = BLE.createServer();
  if (!server) return false;
  BLEService service = server.createService(NUS);
  if (!service) return false;
  BLECharacteristic rx = service.createCharacteristic(
      NUS_RX, BLEProperty::Write | BLEProperty::WriteNR, BLEPermission::WriteOpen);
  tx = service.createCharacteristic(NUS_TX, BLEProperty::Notify, BLEPermission::None);
  if (!rx || !tx) return false;
  rx.onWrite(receiveStatus);
  server.onConnect([](BLEServer &, const BLEConnInfo &) {
    Status fresh;
    fresh.connected = true;
    xQueueOverwrite(updates, &fresh);
    Serial.println("BLE connected");
  });
  server.onDisconnect([](BLEServer &, const BLEConnInfo &, uint8_t reason) {
    Status offline;
    xQueueOverwrite(updates, &offline);
    Serial.printf("BLE disconnected reason=%u\n", reason);
  });
  server.advertiseOnDisconnect(true);
  result = server.start();
  if (!result) {
    Serial.printf("NUS start failed: %s\n", result.toString());
    return false;
  }

  // A full 128-bit UUID and the full name cannot share a 31-byte advertisement.
  BLEAdvertisementData primary, response;
  primary.setFlags(BLEAdvFlag::GeneralDisc | BLEAdvFlag::BrEdrNotSupported);
  primary.setName(DEVICE_NAME);
  response.addServiceUUID(NUS);
  advertising = BLE.getAdvertising();
  advertising.setScanResponse(true);
  advertising.setAdvertisementData(primary);
  advertising.setScanResponseData(response);
  result = advertising.start();
  if (!result) Serial.printf("BLE advertise failed: %s\n", result.toString());
  return static_cast<bool>(result);
}

void action(const char *line, Feedback effect, uint32_t now) {
  if (effect != Feedback::None) {
    // A new star must not shorten the three-second wipe screen.
    if (feedback != Feedback::Wiped || effect == Feedback::Wiped) {
      feedback = effect;
      feedbackAt = now;
      redraw = true;
    }
  }
  if (!bleReady || !current.connected || tx.getSubscribedCount() == 0) {
    Serial.printf("Joystick local only: %s", line);
    return;
  }
  BTStatus result = tx.notify(reinterpret_cast<const uint8_t *>(line), strlen(line));
  Serial.printf("TX %s: %s", result.toString(), line);
}

Direction direction(int rawX, int rawY) {
  const int dx = X_LEFT_IS_LOW ? (rawX - joyCenterX) : (joyCenterX - rawX);
  const int dy = Y_UP_IS_LOW ? (rawY - joyCenterY) : (joyCenterY - rawY);
  const int ax = abs(dx);
  const int ay = abs(dy);
  if (ax <= JOY_RELEASE && ay <= JOY_RELEASE) return Direction::Neutral;
  if (ax < JOY_TRIGGER && ay < JOY_TRIGGER) return Direction::Between;
  if (ax >= ay) return dx < 0 ? Direction::Left : Direction::Right;
  return dy < 0 ? Direction::Up : Direction::Down;
}

void pollAxes(uint32_t now) {
  static Direction candidate = Direction::Between;
  static uint32_t since = 0;
  static uint32_t lastHorizontal = 0 - HORIZONTAL_COOLDOWN_MS;
  static bool armed = false;
  const Direction next = direction(analogRead(JOY_X), analogRead(JOY_Y));
  if (next != candidate) {
    since = now;
    candidate = next;
  }
  const uint32_t held = now - since;
  if (next == Direction::Neutral) {
    if (held >= NEUTRAL_REARM_MS) armed = true;
    return;
  }
  if (!armed || held < AXIS_DEBOUNCE_MS || next == Direction::Between) return;

  switch (next) {
    case Direction::Up:
      action("STAR\n", Feedback::Star, now);
      break;
    case Direction::Down:
      if (held < FORGET_HOLD_MS) return;
      action("FORGET_5M\n", Feedback::Wiped, now);
      break;
    case Direction::Left:
    case Direction::Right:
      if (now - lastHorizontal >= HORIZONTAL_COOLDOWN_MS) {
        action(next == Direction::Left ? "DECAY:-1\n" : "DECAY:+1\n", Feedback::None, now);
        lastHorizontal = now;
      }
      break;
    default:
      return;
  }
  armed = false;  // A sustained deflection fires once, including after reconnects.
}

void pollSwitch(uint32_t now) {
  static bool raw = false, debounced = false;
  static uint32_t changed = 0, pressedAt = 0;
  const bool down = digitalRead(JOY_SW) == LOW;
  if (down != raw) {
    raw = down;
    changed = now;
  }
  if (down == debounced || now - changed < 18) return;
  debounced = down;
  if (down) pressedAt = now;
  else if (now - pressedAt <= 500) action("SLEEP\n", Feedback::None, now);
}

void center(uint8_t baseline, const char *label) {
  oled.drawStr((128 - oled.getStrWidth(label)) / 2, baseline, label);
}

void wave(uint32_t now) {
  const float phase = (now % 1400) * (2 * PI / 1400);
  const int amplitude = 4 + current.salience * 12 / 100;
  int previous = 33 + lroundf(amplitude * sinf(-phase));
  for (int x = 1; x < 128; ++x) {
    const int y = 33 + lroundf(amplitude * sinf(0.18f * x - phase));
    oled.drawLine(x - 1, previous, x, y);
    previous = y;
  }
}

void renderOled(uint32_t now) {
  oled.clearBuffer();
  oled.setDrawColor(1);
  oled.setFont(u8g2_font_6x10_tf);
  char label[24];
  if (feedback == Feedback::Wiped) {
    oled.drawBox(0, 0, 128, 64);
    oled.setDrawColor(0);
    center(35, "!! WIPED LAST 5m !!");
  } else if (feedback == Feedback::Star) {
    center(36, "STARRED!");
  } else {
    switch (current.mode) {
      case Mode::Rec:
        oled.drawStr(0, 10, "CortexClip");
        if (current.connected) oled.drawStr(98, 10, "[REC]");
        wave(now);
        if (current.received) {
          snprintf(label, sizeof(label), "MEM: %d", current.memories);
          oled.drawStr(0, 62, label);
        }
        break;
      case Mode::DejaVu:
        if (now % 480 < 240) {
          oled.drawBox(0, 0, 128, 20);
          oled.setDrawColor(0);
        }
        center(14, "!! DEJA VU !!");
        oled.setDrawColor(1);
        snprintf(label, sizeof(label), "SIMILARITY: %d%%", current.similarity);
        oled.drawStr(0, 37, label);
        oled.drawStr(0, 55, current.message);
        break;
      case Mode::Privacy:
        center(23, "[PRIVACY SHIELD]");
        center(45, "FORGOT LAST 5m");
        break;
      case Mode::Sleep:
        center(15, "ZZZ CONSOLIDATING");
        oled.drawFrame(4, 29, 120, 12);
        if (current.progress) oled.drawBox(6, 31, current.progress * 116 / 100, 8);
        snprintf(label, sizeof(label), "%d%%", current.progress);
        center(58, label);
        break;
    }
  }
  if (!current.connected) oled.drawStr(92, 10, "BLE...");
  oled.setDrawColor(1);
  oled.sendBuffer();
}

void renderLeds(uint32_t now) {
  if (feedback == Feedback::Wiped) {
    fillLeds(255, 0, 0);
  } else if (feedback == Feedback::Star) {
    const int pulse = (now - feedbackAt) % 200 < 130 ? 255 : 80;
    fillLeds(pulse, pulse * 3 / 5, 0);
  } else {
    switch (current.mode) {
      case Mode::Rec: {
        const float phase = (now % 1800) * (2 * PI / 1800);
        for (int i = 0; i < NUM_LEDS; ++i) {
          const int level = 30 + lroundf(110 * (1 + sinf(phase - i * 2 * PI / NUM_LEDS)));
          setLed(i, 0, level, level / 2);
        }
        break;
      }
      case Mode::DejaVu: {
        const int beat = now % 740;
        const bool first = beat < 90, second = beat >= 190 && beat < 310;
        fillLeds(first ? 240 : second ? 210 : 9, 0, first ? 210 : second ? 85 : 10);
        break;
      }
      case Mode::Privacy:
        fillLeds(255, 0, 0);
        break;
      case Mode::Sleep: {
        const int blue = 22 + lroundf(85 * (1 - cosf((now % 4400) * (2 * PI / 4400))));
        fillLeds(0, blue / 12, blue);
        break;
      }
    }
  }
  showLeds();
}

void setup() {
  Serial.begin(115200);  // UART0 via the DevKit's USB/UART bridge.
  analogReadResolution(12);
  pinMode(JOY_SW, INPUT_PULLUP);
  calibrateJoystick();
  ledReady = rmtInit(LED_PIN, RMT_TX_MODE, RMT_MEM_NUM_BLOCKS_2, 10000000);
  bool bootWrite = false;
  if (ledReady) {
    rmtSetEOT(LED_PIN, 0);
    fillLeds(0, 220, 140);
    bootWrite = showLeds();
  }
  Serial.printf("Pins OLED(CLK=41,DAT=42,CS=4,DC=1,RES=2) JOY(%d,%d,SW=%d) LED=%d (8x RMT) joyCenter=(%d,%d)\n",
                JOY_X, JOY_Y, JOY_SW, LED_PIN, joyCenterX, joyCenterY);
  Serial.printf("LED RMT init pin=%d: %s write=%s\n", LED_PIN, ledReady ? "OK" : "FAILED",
                bootWrite ? "OK" : "FAILED");
  oledReady = oled.begin();
  Serial.printf("OLED SSD1309 init sequence %s\n", oledReady ? "OK" : "FAILED");
  if (oledReady) renderOled(millis());

  updates = xQueueCreate(1, sizeof(Status));
  bleReady = updates && startBle();
  Serial.printf("BLE NUS advertising %s: %s\n", bleReady ? "started" : "FAILED", DEVICE_NAME);
}

void loop() {
  static uint32_t lastFrame = 0, lastPoll = 0, lastLog = 0;
  const uint32_t now = millis();
  Status next;
  if (updates && xQueueReceive(updates, &next, 0) == pdTRUE) {
    if (next.received && (!current.received || next.mode != current.mode)) {
      static const char *const names[] = {"REC", "DEJA_VU", "PRIVACY", "SLEEP"};
      Serial.printf("RX mode=%s salience=%d memories=%d similarity=%d progress=%d\n",
                    names[static_cast<unsigned>(next.mode)], next.salience, next.memories,
                    next.similarity, next.progress);
    }
    current = next;
    redraw = true;
  }
  const uint32_t duration = feedback == Feedback::Wiped ? 3000 : 800;
  if (feedback != Feedback::None && now - feedbackAt >= duration) {
    feedback = Feedback::None;
    redraw = true;
  }
  if (now - lastPoll >= 8) {
    lastPoll = now;
    pollAxes(now);
    pollSwitch(now);
  }
  if (redraw || now - lastFrame >= 32) {
    redraw = false;
    lastFrame = now;
    if (oledReady) renderOled(now);
    renderLeds(now);
  }
  if (now - lastLog >= 500) {
    lastLog = now;
    const char *link = current.connected ? "connected" :
        (bleReady && advertising.isAdvertising() ? "advertising" : "idle");
    Serial.printf("uptime=%lu ms OLED=%s LED=%s BLE=%s sync=%u joy=(%d,%d)\n", (unsigned long)now,
                  oledReady ? "init-ok" : "failed", ledReady ? "rmt-ok" : "failed", link, current.received,
                  analogRead(JOY_X), analogRead(JOY_Y));
  }
  delay(1);
}
