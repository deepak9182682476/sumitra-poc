//var ROSLIB = require('roslib');
var request = require("request");
const env = require("../config/env");
const armContr = require("../controllers/alarm");
const mapsContr = require("../controllers/map");
const { isValidTrackId, logSkipped } = require("../utils/trackId");

var intrusion_alarm_topic_details = { 'name': '/intrusion_alarm', 'type': 'perception_msgs/AlarmMsg' }
var early_warning_topic_details = { 'name': '/early_warning_alarm', 'type': 'perception_msgs/AlarmMsg' }
var radar_track_topic_details = { 'name': '/targets', 'type': 'mass/targets' }
var health_topic_details = { 'name': '/health', 'type': 'health_node/Health_Msg' }
var ugv_track_topic_details = { 'name': '/ugv_track', 'type': 'geometry_msgs/Pose' }
var radars_topic_details = { 'name': '/radars', 'type': 'mass/radars' }
var aids_topic_details = { 'name': '/Threat', 'type': 'iio_skyfort_ros/DeviceThreat' }
var ugs_topic_details = { 'name': '/ugs_data', 'type': 'ugs_driver/UgsData' }
const sensors_triggered = require("../config/sensor_triggered.json")

var targets = []
var isNewDataReceived = false;
let radarsInfo = []
var AIDSThreats = [];


module.exports = function (ros) {
  if (ros != undefined) {
    subscribe(ros, radars_topic_details);
    subscribe(ros, radar_track_topic_details);
    subscribe(ros, intrusion_alarm_topic_details);
    subscribe(ros, early_warning_topic_details);
    subscribe(ros, health_topic_details);
    subscribe(ros, ugv_track_topic_details);
    subscribe(ros, aids_topic_details);
    subscribe(ros, ugs_topic_details);

  } else {
    console.log("no connection");
  }
}

// function subscribe(ros, topicDetails) {
//     console.log(topicDetails, ros.socket.url);
//     var topic = new ROSLIB.Topic({
//         ros: ros,
//         name: topicDetails.name,
//         messageType: topicDetails.type,
//     });
//     topic.advertise();
//     topic.messageType = topicDetails.type;
//     topic.subscribe(function (data) {
//         processAlarmInfo(data, this.messageType, this.ros.socket.url, this.ros.socket.url.split("//")[1].split(":")[0])
//     });
// }

const { Kafka } = require('kafkajs');

// Kafka consumers that are running, so they can leave their group cleanly when the server stops.
// Without a clean leave, Kafka waits for the group's session timeout (60 s) before it gives the
// partitions to the restarted server, so radar data came back only after about 40-60 s.
const kafkaConsumers = new Set();
let kafkaExitHooked = false;
function hookKafkaExit() {
  if (kafkaExitHooked) return;
  kafkaExitHooked = true;
  const leave = async (signal) => {
    const all = Array.from(kafkaConsumers);
    const t0 = Date.now();
    console.log("Stopping: " + all.length + " Kafka consumer(s) leave their group (" + signal + ")");
    // a consumer finishes its current fetch first (up to ~5 s) and then sends LeaveGroup
    const done = await Promise.race([
      Promise.all(all.map((c) => c.disconnect().catch(() => {}))).then(() => true),
      new Promise((r) => setTimeout(() => r(false), 8000)),   // never hang the stop on an unreachable broker
    ]);
    console.log(done ? "Kafka consumers left in " + (Date.now() - t0) + " ms" : "Kafka consumers did not answer in 8 s - stopping anyway");
  };
  // Stay subscribed while leaving: a second signal (nodemon can send its signal more than once) must not
  // kill the process before the consumers have left.
  let leaving = null;
  const onSignal = (signal, after) => () => {
    if (!leaving) leaving = leave(signal).then(after);
  };
  process.on('SIGINT', onSignal('SIGINT', () => process.exit(0)));
  process.on('SIGTERM', onSignal('SIGTERM', () => process.exit(0)));
  // nodemon restarts the server with SIGUSR2: leave first, then let nodemon go on
  process.on('SIGUSR2', onSignal('SIGUSR2', () => {
    process.removeAllListeners('SIGUSR2');
    process.kill(process.pid, 'SIGUSR2');
  }));
}

function callingRadarKafka() {
  hookKafkaExit();

  const kafka = new Kafka({
    clientId: 'radar-app',
    //brokers: ['127.0.0.1:9092'],
    //brokers: ['192.168.31.1:9092']
    // Radar data is published on the other PC's Kafka (172.16.8.237). Change in env.js (kafka_brokers) or KAFKA_BROKERS in .env.
    brokers: env.kafka_brokers
  });

  // (earlier: one consumer, and run().catch(console.error) - if Kafka was not reachable when the server
  //  started, the radar consumer gave up after ~7 s and never tried again)
  // Now: a new consumer for each try, retried every 30 s like drone_telemetry, also after a crash.
  const newRadarConsumer = () => kafka.consumer({
    // Own consumer group: if the other PC also reads radar_processed with 'radar-group', Kafka would split the
    // messages between the two apps (one partition = only one of them gets data). A separate group gets every message.
    groupId: 'radar-group-sumitra-' + require('os').hostname(),
    //sessionTimeout: 500000,      // 5 minutes
    heartbeatInterval: 10000,    // 10 sec
    sessionTimeout: 60000,
    rebalanceTimeout: 120000,
  });
  let consumer = null;
  let radarFailed = false;
  let radarRetryTimer = null;
  const RADAR_RETRY_MS = 30000;
  const retryRadar = async (err) => {
    if (radarRetryTimer) return;
    const why = err && err.message ? err.message : String(err);
    console.log("radar_processed: Kafka not reachable (" + why + ") - retrying in 30 s (" + env.kafka_brokers.join(",") + ")");
    radarFailed = true;
    const old = consumer;
    consumer = null;
    if (old) { kafkaConsumers.delete(old); try { await old.disconnect(); } catch (e) {} }
    radarRetryTimer = setTimeout(() => { radarRetryTimer = null; start(); }, RADAR_RETRY_MS);
  };
  const run = async () => {
    consumer = newRadarConsumer();
    const mine = consumer;
    // a running consumer that crashes for good (kafkajs does not restart it) is retried the same way
    mine.on(mine.events.CRASH, (e) => {
      if (e && e.payload && e.payload.restart === false && consumer === mine) retryRadar(e.payload.error);
    });
    kafkaConsumers.add(mine);
    await mine.connect();
    console.log('Connected to Kafka');
    if (radarFailed) { console.log("radar_processed: Kafka reachable again - radar data resumes"); radarFailed = false; }

    await mine.subscribe({
      topic: 'radar_processed',
      fromBeginning: false, // live tracks only - don't replay the other PC's whole radar history as new alarms
    });

    await mine.run({
      eachMessage: async ({ message }) => {
        try {
          const kafkaData = JSON.parse(message.value.toString());
          // Track ID 0 / empty = not a real target: no alarm, no track on the map, nothing saved
          if (!kafkaData || !kafkaData.track || !isValidTrackId(kafkaData.track.id)) {
            logSkipped("kafka radar_processed", kafkaData && kafkaData.track ? kafkaData.track.id : undefined);
            return;
          }
          console.log("Received Kafka message:");

          // 🔹 Transform Kafka radar data into AlarmMsg structure
          const transformedData = {
            alarm_location: [
              kafkaData.track.longitude,
              kafkaData.track.latitude
            ],
            event_id: kafkaData.track.id,
            alarm_type: 1,               // hardcoded (primary)
            record_flag: 0,              // hardcoded
            cam_id: "RADAR_1",
            sensors_triggered: 0,      // hardcoded index
            raw_data: kafkaData
          };

          const ip = "127.0.0.1"; // or actual radar IP

          await processAlarmInfo(
            transformedData,
            "mass/targets",
            "",
            ip
          );

        } catch (err) {
          console.error("Kafka parse error:", err);
        }
      },
    });
  };

  // run().catch(console.error);   (earlier: no retry)
  const start = () => run().catch(retryRadar);
  start();
  callingDroneTelemetryKafka(kafka);
  callingPlatformStatusKafka(kafka);
}

// Drone position from Kafka topic 'drone_telemetry' (spec v2, 1 message/second):
// {drone_id, drone_key, latitude, longitude, altitude_m, heading_deg, battery_voltage, stale, age_s, received_at}
// (the UI uses altitude_m / heading_deg; older altitude / heading only as a fallback)
// Separate consumer so a missing topic never stops the radar consumer. Forwarded to the UI over the WebSocket.
function callingDroneTelemetryKafka(kafka) {
  if (!env.drone_telemetry_kafka) return;
  let warned = false;
  let consumer = null;
  const run = async () => {
    consumer = kafka.consumer({ groupId: 'drone-telemetry-sumitra-' + require('os').hostname() });
    kafkaConsumers.add(consumer);   // leaves its group cleanly on stop
    await consumer.connect();
    await consumer.subscribe({ topic: 'drone_telemetry', fromBeginning: false });
    console.log('Listening to Kafka topic drone_telemetry');
    await consumer.run({
      eachMessage: async ({ message }) => {
        try {
          const d = JSON.parse(message.value.toString());
          if (d.latitude === undefined || d.longitude === undefined) return;
          request({
            url: env.base_url + "/communication/to-ui",
            method: "POST",
            json: true,
            body: { category: "drone_telemetry", data: d },
          }, () => {});
        } catch (err) {
          console.error("drone_telemetry parse error:", err.message);
        }
      },
    });
  };
  const start = () => run().catch(async (err) => {
    if (!warned) { console.log("drone_telemetry not available yet (" + err.message + ") - retrying every 30 s. UI still polls /telemetry."); warned = true; }
    try { if (consumer) { kafkaConsumers.delete(consumer); await consumer.disconnect(); } } catch (e) {}
    setTimeout(start, 30000);
  });
  start();
}

// Ship position from Kafka topic 'platform_status' (integrator guide v3.9, item 28 / section 6.3), 1 message/second
// while radar tracks arrive:
// {category:"platform_status", valid, radar:{latitude,longitude}, camera:{latitude,longitude}, heading_deg, age_s, samples, spread_m, time}
// Built like drone_telemetry: own consumer group, retry every 30 s, leaves its group cleanly on stop.
// Only forwarded to the map over the WebSocket - the sensors table is NOT updated (map only).
function callingPlatformStatusKafka(kafka) {
  if (!env.platform_status_kafka) return;
  let warned = false;
  let consumer = null;
  const isPos = (p) => p && isFinite(Number(p.latitude)) && isFinite(Number(p.longitude));
  const run = async () => {
    consumer = kafka.consumer({ groupId: 'platform-status-sumitra-' + require('os').hostname() });
    kafkaConsumers.add(consumer);
    await consumer.connect();
    await consumer.subscribe({ topic: 'platform_status', fromBeginning: false });
    console.log('Listening to Kafka topic platform_status');
    warned = false;
    await consumer.run({
      eachMessage: async ({ message }) => {
        try {
          const d = JSON.parse(message.value.toString());
          // "valid": false messages are forwarded too (the map greys the icons); a message without a radar position is ignored
          if (!d || !isPos(d.radar)) return;
          request({
            url: env.base_url + "/communication/to-ui",
            method: "POST",
            json: true,
            body: { category: "platform_status", data: d },
          }, () => {});
        } catch (err) {
          console.error("platform_status parse error:", err.message);
        }
      },
    });
  };
  const start = () => run().catch(async (err) => {
    if (!warned) { console.log("platform_status not available yet (" + err.message + ") - retrying every 30 s. Sensor icons stay at their sensors-table position."); warned = true; }
    try { if (consumer) { kafkaConsumers.delete(consumer); await consumer.disconnect(); } } catch (e) {}
    setTimeout(start, 30000);
  });
  start();
}

var track = [];

async function processAlarmInfo(data, type, url, ip) {
  // Track ID 0 / empty is never accepted (no alarm, no recording, nothing saved)
  if (type == "perception_msgs/AlarmMsg" && !isValidTrackId(data && data.event_id)) {
    logSkipped("alarm message", data && data.event_id);
    return;
  }
  //  console.log("processAlarmInfo data",data, type, url, ip);
  if (type == "perception_msgs/AlarmMsg") {
    //console.log('kkl',data, type, url, ip)
    var loc = data.alarm_location;
    var eventId = data.event_id;

    var options = { json: true }
    options.url = "http://localhost:3058/api/sensor/get-sensor-config";
    options.body = { "ip": "195.67.6.3" }
    options.method = "POST"
    request(options, (err, response, body) => {
      // console.log("---res kkl---", response.body);
      if (!err) {
        let loc = response.body.data.sensor_location.coordinates;
        if (data.alarm_type == 1 && data.record_flag == 0) { // recording the video
          sendRequest(data.cam_id.replace(/_/g, '.'), eventId, "start");
        }
        else if (data.alarm_type == 1 && data.record_flag == 1) { // stop the recording the video
          sendRequest(data.cam_id.replace(/_/g, '.'), eventId, "stop");
        }

        if (data.alarm_type == 1 || data.alarm_type == 2) {
          sendAlarmDataToMapService(loc[1], loc[0], eventId, data.alarm_type);
        }
        sendAlarmDataToAlarmService(loc[1], loc[0], eventId, data.alarm_type,
          sensors_triggered[data.sensors_triggered], data.record_flag); //***Herer
      }
    });
  } else if (type == 'mass/radars') {
    let radars = data.radars
    for (let index = 0; index < radars.length; index++) {
      const radar = radars[index];
      let radarInfo = { "ip": radar.ip, "uid": radar.uid, "location": radar.location }
      radarsInfo.push(radarInfo)
    }
  }
  else if (type == 'mass/targets') {
    const target = data.raw_data;
    if (target && target.track) {
      const radar_target = {
        id: target.track.id,
        radarId: 223,
        ip: "195.67.6.3",
        tail: [[target.track.longitude, target.track.latitude]],
        range: target.track.range,
        // Track History: keep the full radar fields (azimuth, speed, heading, ...) and where it came from
        source: "kafka",
        raw: target.track
      };
      sendRadarTrackDataToMapService([radar_target]);
    }
  }
}

// function processAlarmInfo(data, type, url, ip) {
//     if (type == "perception_msgs/AlarmMsg") {
//         console.log(data, type, url, ip)
//         var loc = data.alarm_location;
//         var eventId = data.event_id;

//         var options = { json: true }
//         options.url = "http://localhost:3058/api/sensor/get-sensor-config";
//         options.body = { "ip": ip }
//         options.method = "POST"
//         request(options, (err, response, body) => {
//             // console.log("---res---", response.body);
//             if (!err) {
//                 let loc = response.body.data.sensor_location.coordinates;
//                 if (data.alarm_type == 1 && data.record_flag == 0) { // recording the video
//                     sendRequest(data.cam_id.replace(/_/g, '.'), eventId, "start");
//                 }
//                 else if (data.alarm_type == 1 && data.record_flag == 1) { // stop the recording the video
//                     sendRequest(data.cam_id.replace(/_/g, '.'), eventId, "stop");
//                 }

//                 if (data.alarm_type == 1 || data.alarm_type == 2) {
//                     sendAlarmDataToMapService(loc[1], loc[0], eventId, data.alarm_type);
//                 }
//                 sendAlarmDataToAlarmService(loc[1], loc[0], eventId, data.alarm_type,
//                     sensors_triggered[data.sensors_triggered], data.record_flag); //***Herer
//             }
//         });
//     } else if (type == 'mass/targets') {
//         targets = data.targets
//         isNewDataReceived = true;
//     } else if (type == 'geometry_msgs/Pose') {
//         sendUGVTrackDataToMapService(data.position.x, data.position.y);
//     } else if (type == 'health_node/Health_Msg') {
//         sendHealthDataToResponseService(data)
//     } else if (type == 'mass/radars') {
//         let radars = data.radars
//         for (let index = 0; index < radars.length; index++) {
//             const radar = radars[index];
//             let radarInfo = { "ip": radar.ip, "uid": radar.uid, "location": radar.location }
//             radarsInfo.push(radarInfo)
//         }
//     } else if (type == 'iio_skyfort_ros/DeviceThreat') {
//         // sendHealthDataToResponseService(data) gps home pilot
//         const threats = data.threats
//         console.log(threats)
//         AIDSThreats = threats
//         for (let index = 0; index < threats.length; index++) {
//             const threat = threats[index];
//             sendAlarmDataToAlarmService(threat.gps.lat, threat.gps.lon, threat.threat_id, 1, ["AIDS"], false);
//         }

//     } else if (type == 'ugs_driver/UgsData') {
//         // sendAlarmDataToAlarmService(loc[1], loc[0],eventId, data.alarm_type, st, data.record_flag);
//         console.log(data)
//     }
// }


function sendRequest(ip, alarm_id, event) {
  // Review S4: video recording on the other PC (port 5000 /start|stop/record) is not served there any more
  if (!env.legacy_peer_calls) return;
  request({
    method: 'get',
    url: 'http://' + env.peer_host + ':5000/' + event + '/record?ip=' + ip + '&name=' + alarm_id,
    json: true,
  }, function (error, response, body) {
    if (!error && response.statusCode == 200) {
      console.log("---response---", body);
    }
  })
}

// setInterval(function () {

//     if (targets.length > 0 && isNewDataReceived) {
//         console.log(targets)
//         var radar_targets = [];
//         for (let i = 0; i < targets.length; i++) {
//             let target = targets[i];
//             let radar_target = {}
//             radar_target.id = target.uid;
//             if (target.srcUid[0] != undefined) {
//                 radar_target.radarId = target.srcUid[0]
//                 for (let index = 0; index < radarsInfo.length; index++) {
//                     const radarInfo = radarsInfo[index];
//                     if (radarInfo.uid == target.srcUid[0]) {
//                         radar_target.ip = radarInfo.ip;
//                         break;
//                     }
//                 }
//             }
//             radar_target.tail = [];

//             for (let index = 0; index < target.tail.length; index++) {
//                 const point = target.tail[index];
//                 radar_target.tail.push([point.longitude, point.latitude]);
//             }
//             let isPresent = false;
//             for (let index = 0; index < radar_targets.length; index++) {
//                 const tar = radar_targets[index];
//                 if (tar.id == radar_target.id) {
//                     isPresent = true;
//                     tar.tail = radar_target.tail;
//                     break;
//                 }
//             }

//             if (!isPresent) {
//                 radar_targets.push(radar_target);
//             }
//         }
//         sendRadarTrackDataToMapService(radar_targets)
//         isNewDataReceived = false;
//     }
// }, 100);




var options = {
  json: true,
}
function sendHealthDataToResponseService(data) {
  var options = { json: true }
  options.url = "http://localhost:3001/api/sensor/sensor_health";
  options.body = data
  options.method = "POST"
  request(options, (err, response, body) => {
    failedResponse(response, err);
  });
}

function sendAlarmDataToMapService(lat, lon, id, type) {
  var options = { json: true }
  options.url = "http://localhost:3058/api/map/post-alarm";
  options.body = { "lat": lat, "lng": lon, "id": id, "type": type, "category": "alarm" }
  options.method = "POST"
  request(options, (err, response, body) => {
    failedResponse(response, err);
  });
}

function sendUGVTrackDataToMapService(x, y) {
  var options = { json: true }
  options.url = "http://localhost:3001/api/map/ugv/pose";
  options.body = { "x": x, "y": y, "category": "map", "type": "ugv-pose", "ip": "10.66.40.61" }
  options.method = "POST"
  request(options, (err, response, body) => {
    failedResponse(response, err);
  });
}


function sendRadarTrackDataToMapService(track) {
  // var options = { json: true }
  // options.url = "http://localhost:3001/api/map/radar/track";
  // options.body = { "category": "map", "type": "radar_track", "track": track }
  // options.method = "POST"
  // request(options, (err, response, body) => {
  //     failedResponse(response, err);
  // });

  console.log("sending the alarm to alarm service (sendRadarTrackDataToMapService)");

  const fakeReq = {
    body: {
      category: 'map',
      type: "radar_track",
      track: track
    }
  };


  const fakeRes = {
    status: function (code) {
      this.statusCode = code;
      return this;
    },
    send: function (data) {
      console.log("Alarm service response:", data);
    }
  };

  //armContr.createUpdateAlarms(fakeReq, fakeRes);
  mapsContr.track(fakeReq, fakeRes);
}



function sendAlarmDataToAlarmService(lat, lon, id, type, st, record_flag) {
  try {
    console.log("sending the alarm to alarm service (sendAlarmDataToAlarmService)");

    const fakeReq = {
      body: {
        location: [lon, lat],
        alarm_id: id,
        event_id: id,
        camera_id: id,
        alarm_type: type,
        sensors_triggered: st,
        record_flag: record_flag
      }
    };

    const fakeRes = {
      status: function (code) {
        this.statusCode = code;
        return this;
      },
      send: function (data) {
        console.log("Alarm service response:", data);
      }
    };

    console.log("Prepared fakeReq for Alarm Service: kkl", fakeReq);
    armContr.createUpdateAlarms(fakeReq, fakeRes);

  } catch (err) {
    console.log(err);
  }
}
//       function sendAlarmDataToAlarmService(lat, lon, id, type, st, record_flag) {
//         try{
//             createUpdateAlarms();

// //     console.log("sending the alarm  to alarm service")
//     options.url = "http://localhost:3058/api/alarm/create-update";
//     options.body = { location: [lon, lat], alarm_id: id, event_id: id, camera_id: id, alarm_type: type, sensors_triggered: st, record_flag: record_flag }
//     options.method = "POST"
//     options.json = true;
//     console.log("sending the alarm  to alarm service")
//     request(options, (err, response, body) => {
//         failedResponse(response, err);
//     });
//  } catch (err) {
//      console.log(err);
//  }}

function failedResponse(response, err) {
  if (err) {
    console.log(err.code);
  }
}
module.exports = {
  callingRadarKafka
}