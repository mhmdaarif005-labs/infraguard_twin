#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <SPI.h>
#include <LoRa.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <math.h>

// ---- CHANGE THESE ----
const char* ssid      = "Redmi9A";
const char* password  = "sneha1234";
const char* renderUrl = "https://infraguard-twin.onrender.com/api/ingest/esp32";
const char* BRIDGE_ID = "BRG-GODAVARI-01";

// ---- UNIT SETTINGS (confirm with the LoRa sender) ----
// Set to true ONLY if the sender transmits acceleration in g (gravity included).
// If the sender already sends m/s2, keep this false.
const bool  SENDER_SENDS_G = false;
const float G_TO_MS2       = 9.81f;
// Set to true to report vibration relative to the first packet (removes static offset).
const bool  USE_BASELINE   = false;

// ---- LORA PINS ----
#define SCK_PIN   18
#define MISO_PIN  19
#define MOSI_PIN  23
#define SS_PIN     5
#define RST_PIN   14
#define DIO0_PIN  26

LiquidCrystal_I2C lcd(0x27, 16, 2);
WiFiClientSecure secureClient;
HTTPClient http;

// ---- ALARM LIMITS ----
const float TEMP_HIGH = 35.0;
const float HUM_HIGH  = 80.0;
const float RAIN_LOW  = 500.0;

// Latest values (last valid packet)
float temp = 0, hum = 0, rain = 0;
float ax = 0, ay = 0, az = 0;
float loadValue = 0, dispValue = 0, tiltValue = 0;
float accelMagnitude = 0;

// Which optional fields the sender actually included in its latest packet
bool hasLoad = false, hasDisp = false, hasTilt = false;
bool hasAccel = false;

bool baseSet = false;
float baseX = 0, baseY = 0, baseZ = 0;

bool alarmState = false, blinkState = false;
bool hasData = false, newData = false;
int lcdPage = 0;
unsigned long previousBlink = 0, lastLCD = 0, lastUpload = 0;

const unsigned long LCD_INTERVAL    = 2000;
const unsigned long UPLOAD_INTERVAL = 5000;

void connectWiFi()
{
  WiFi.begin(ssid, password);
  Serial.print("Connecting WiFi");
  while (WiFi.status() != WL_CONNECTED)
  {
    delay(500);
    Serial.print(".");
  }
  Serial.println("\nWiFi Connected!");
}

// Returns true and sets *out only if the key is present in the packet.
bool getField(const String& data, const String& key, float* out)
{
  int start = data.indexOf(key);
  if (start == -1) return false;
  start += key.length();
  int end = data.indexOf(',', start);
  if (end == -1) end = data.length();
  *out = data.substring(start, end).toFloat();
  return true;
}

void displayLCD()
{
  lcd.clear();
  String line1, line2;
  switch (lcdPage)
  {
    case 0:
      line1 = "TEMP:" + String(temp, 1) + " C";
      line2 = "HUM:" + String(hum, 1) + "%";
      break;
    case 1:
      line1 = "RAIN:" + String(rain, 0);
      line2 = "LOAD:" + String(loadValue, 1);
      break;
    case 2:
      line1 = "AX:" + String(ax, 2);
      line2 = "AY:" + String(ay, 2);
      break;
    default:
      line1 = "AZ:" + String(az, 2);
      line2 = "MAG:" + String(accelMagnitude, 2);
      break;
  }
  lcd.setCursor(0, 0);
  lcd.print(line1);
  lcd.setCursor(0, 1);
  lcd.print(line2);
}

void sendToRender()
{
  String json = "{\"bridge_id\":\"";
  json += BRIDGE_ID;
  json += "\",\"useAi\":false";

  // Always send the fields we received, including zeros.
  json += ",\"RAIN\":" + String(rain, 0);
  json += ",\"TEMP\":" + String(temp, 1);
  json += ",\"HUM\":"  + String(hum, 1);

  if (hasAccel)
  {
    float x = ax, y = ay, z = az;
    if (SENDER_SENDS_G)
    {
      x *= G_TO_MS2; y *= G_TO_MS2; z *= G_TO_MS2;
    }
    if (USE_BASELINE)
    {
      if (!baseSet) { baseX = x; baseY = y; baseZ = z; baseSet = true; }
      x -= baseX; y -= baseY; z -= baseZ;
    }
    json += ",\"AX\":" + String(x, 3);
    json += ",\"AY\":" + String(y, 3);
    json += ",\"AZ\":" + String(z, 3);
  }

  // Optional sensors: only sent when the sender provided them, so the server
  // keeps its last good value instead of being overwritten with 0.
  if (hasLoad) json += ",\"LOAD\":" + String(loadValue, 1);
  if (hasDisp) json += ",\"DISP\":" + String(dispValue, 2);
  if (hasTilt) json += ",\"TILT\":" + String(tiltValue, 3);

  json += "}";

  if (!http.begin(secureClient, renderUrl))
  {
    Serial.println("Invalid Render URL");
    return;
  }

  http.addHeader("Content-Type", "application/json");
  int code = http.POST(json);          // fixed: was a malformed expression

  Serial.print("Render response: ");
  Serial.println(code);
  if (code > 0 && code != 200)
    Serial.println(http.getString());

  http.end();
}

void setup()
{
  Serial.begin(115200);
  delay(1000);

  Wire.begin(21, 22);
  lcd.begin();
  lcd.backlight();
  lcd.print("INFRA GUARD");

  SPI.begin(SCK_PIN, MISO_PIN, MOSI_PIN, SS_PIN);
  LoRa.setPins(SS_PIN, RST_PIN, DIO0_PIN);

  if (!LoRa.begin(433E6))
  {
    lcd.clear();
    lcd.print("LoRa Failed!");
    Serial.println("LoRa Failed!");
    while (1) delay(1000);
  }
  Serial.println("LoRa Connected!");

  connectWiFi();

  secureClient.setInsecure();   // certificate is not verified
  http.setReuse(true);
  http.setTimeout(15000);

  lcd.clear();
  lcd.print("Waiting Data...");
}

void loop()
{
  if (WiFi.status() != WL_CONNECTED)
    connectWiFi();

  int packetSize = LoRa.parsePacket();
  if (packetSize)
  {
    String data = "";
    while (LoRa.available())
      data += (char)LoRa.read();

    Serial.println("\nReceived: " + data);

    // Ignore damaged or unrelated packets
    if (data.startsWith("TEMP:"))
    {
      float v;
      if (getField(data, "TEMP:", &v)) temp = v;
      if (getField(data, "HUM:",  &v)) hum  = v;
      if (getField(data, "RAIN:", &v)) rain = v;

      hasAccel = getField(data, "AX:", &ax) | getField(data, "AY:", &ay) | getField(data, "AZ:", &az);
      accelMagnitude = sqrt(ax * ax + ay * ay + az * az);

      hasLoad = getField(data, "LOAD:", &loadValue);
      hasDisp = getField(data, "DISP:", &dispValue);
      hasTilt = getField(data, "TILT:", &tiltValue);

      alarmState = temp >= TEMP_HIGH || hum >= HUM_HIGH || rain < RAIN_LOW;

      if (!hasData)
      {
        displayLCD();
        lastLCD = millis();
      }
      hasData = true;
      newData = true;
    }
  }

  if (newData && millis() - lastUpload >= UPLOAD_INTERVAL)
  {
    lastUpload = millis();
    newData = false;
    sendToRender();
  }

  if (hasData && millis() - lastLCD >= LCD_INTERVAL)
  {
    lastLCD = millis();
    lcdPage = (lcdPage + 1) % 4;
    displayLCD();
  }

  if (alarmState)
  {
    if (millis() - previousBlink >= 300)
    {
      previousBlink = millis();
      blinkState = !blinkState;
      if (blinkState) lcd.backlight();
      else lcd.noBacklight();
    }
  }
  else
  {
    lcd.backlight();
    blinkState = false;
  }
}
