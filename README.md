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

Not modelled: RGBW2 white mode (four channels), multi-channel devices (Shelly 2.5), Gen2+ (RPC over MQTT).
