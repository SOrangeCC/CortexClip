#include <Arduino.h>
#include <U8g2lib.h>
#include <math.h>

U8G2_SSD1309_128X64_NONAME0_F_4W_SW_SPI oled(
    U8G2_R0, /* clock */ 12, /* data */ 11, /* CS */ 10,
    /* DC */ 14, /* reset */ 13);

void setup() {
  Serial.begin(115200);
  oled.begin();
  oled.setFont(u8g2_font_6x10_tf);
  Serial.println("CortexClip OLED smoke test started");
}

void loop() {
  static uint32_t lastHeartbeat = 0;
  const uint32_t now = millis();
  const float phase = (now % 1000) * (2.0f * PI / 1000.0f);

  oled.clearBuffer();
  oled.drawStr(0, 10, "CortexClip [REC]");
  int previousY = 32 + lroundf(12.0f * sinf(-phase));
  for (int x = 1; x < 128; ++x) {
    const int y = 32 + lroundf(12.0f * sinf(x * 0.19f - phase));
    oled.drawLine(x - 1, previousY, x, y);
    previousY = y;
  }
  oled.drawStr(0, 63, "MEM: 91%   DEJA VU");
  oled.sendBuffer();

  if (now - lastHeartbeat >= 500) {
    lastHeartbeat = now;
    Serial.printf("OLED smoke OK uptime=%lu ms\n", static_cast<unsigned long>(now));
  }
  delay(25);
}
