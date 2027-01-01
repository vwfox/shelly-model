# shelly-model

Shelly devices (Gen1 MQTT API) as an Ecore model, plus a runtime that follows them on the
MQTT broker and registers them with DDSR (eclipse-fennec/emf.services). Same scheme as
`../zigbee-model`.

- `model/shelly.ecore`: capabilities (`Switch`, `Input`, `PowerMeter`, `ColorLight`) as abstract
  interfaces, device classes (`Shelly1`, `Shelly1PM`, `ShellyRGBW2Color`) combine them through
  eSuperTypes. The MQTT binding is declared with `shelly.mqtt` annotations (topic, field, scale,
  payload template); the device class names the announced model and the output channel in
  `shelly.device`. New device types need only a new class.
- `src/runtime/binding.ts`: generic, reads the annotations. Devices are created from
  `shellies/announce`; the runtime sends `shellies/command announce` at start.
- `src/runtime/ddsr.ts`: contracts `shelly.<Capability>` 1.0.0, one implementation per device
  (`shelly:<deviceId>`), REST flavor `DDSR_ADVERTISE` + `/devices/<deviceId>`.

HTTP API: `GET /devices`, `GET /devices/<id|name>`, `POST /devices/<id|name>/<operation>`
(JSON body = arguments, e.g. `setColor {"red":255}`; missing arguments keep the current value).

Test: `npm test`

## Pi 3

Container `shelly-runtime` from the Zigbee2MQTT image (Node 24, `mqtt` package in
`/app/node_modules`), code in `/opt/shelly-model`, port 8091:

    docker run -d --name shelly-runtime --restart unless-stopped -p 8091:8091 \
      -v /opt/shelly-model:/opt/shelly-model -w /opt/shelly-model -e TZ=Europe/Berlin \
      -e MQTT_URL=mqtt://192.168.50.10:1883 \
      -e DDSR_BROKER=http://192.168.50.10:8887/ddsr/rest -e DDSR_ADVERTISE=http://192.168.50.10:8091 \
      --entrypoint node koenkk/zigbee2mqtt:latest --experimental-strip-types --no-warnings src/runtime/main.ts

## MQTT broker: sign-in and topic prefix

`mqtt-access.ts` (the same file in victron-model, shelly-model and ddsr-tasmota-bridge) reads how
the bridge reaches its broker. Without any of these settings it connects as before: anonymous,
without TLS, on the device's own topics.

| Variable | Meaning |
|---|---|
| `MQTT_URL` | broker; `mqtts://` for TLS |
| `MQTT_CLIENT_ID` | client id (default: the bridge's own with host name and pid) |
| `MQTT_USERNAME`, `MQTT_PASSWORD_FILE` (or `MQTT_PASSWORD`) | user name and password |
| `MQTT_CA_FILE` | CA the broker's certificate is checked against |
| `MQTT_CERT_FILE`, `MQTT_KEY_FILE` | client certificate and key (PEM), together |
| `MQTT_TOPIC_PREFIX` | put before every topic on the broker, e.g. `mqtt-proxy/zuhause/` |

The broker's certificate and host name are always checked; TLS files with an `mqtt://` address
are refused instead of sending in the clear. The code keeps working on the device's own topics:
the prefix is added when publishing and subscribing and taken off incoming topics, which outside
the prefix are ignored.

Meant for the portal's shared Mosquitto behind an MQTT proxy (a system that forwards the topics
of an external broker below a prefix of its own): there the portal hands over the certificate as
`/run/secrets/mqtt/mqtt-certificate`, `mqtt-key` and `mqtt-authority`, the address as `${mqtt.url}`.

Not modelled: RGBW2 white mode (four channels), multi-channel devices (Shelly 2.5), Gen2+ (RPC over MQTT).
