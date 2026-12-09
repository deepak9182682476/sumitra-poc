require("dotenv").config();

const env = {
  server_host: process.env.HOST,

  server_port: process.env.PORT,
  base_url: 'http://' + process.env.HOST + ':' + process.env.PORT + '/api',
  ros_web_url: process.env.ROS_WEB_URL,
  web_ros_url: process.env.WEB_ROS_URL,
  ros_simulator_url: process.env.ROS_SIMULATOR_URL,
  videos_url: process.env.VIDEOS_URL,
  wsPort1: 8082,
  db_config: {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    dialect: "postgres",
    pool: {
      max: 5,
      min: 0,
      acquire: 30000,
      idle: 10000
    }
  },
  jwt_secret_key: process.env.JWT_SECRET_KEY,
  tcp_host: process.env.TCP_SOCKET_HOST,
  // Other PC: camera/UAV APIs, recording, UAV TCP. Change here, or set PEER_HOST in .env.
  // peer_host: process.env.PEER_HOST || '172.16.8.237',   // earlier IP of the other PC
  // peer_host: process.env.PEER_HOST || '192.168.3.197',   // earlier
  // Integrator PC (review M1): ONE setting, INTEGRATOR_HOST in .env, gives the Kafka broker and the other-PC address.
  // The UI uses the same address from INTEGRATOR_HOST in ui/src/config/config.ts. PEER_HOST / KAFKA_BROKERS still override it.
  integrator_host: process.env.INTEGRATOR_HOST || '192.168.144.150',
  peer_host: process.env.PEER_HOST || process.env.INTEGRATOR_HOST || '192.168.144.150',
  // Kafka broker(s) the radar consumer reads 'radar_processed' from (comma-separated)
  // kafka_brokers: (process.env.KAFKA_BROKERS || '172.16.8.237:9092').split(',').map(b => b.trim()),   // earlier
  // kafka_brokers: (process.env.KAFKA_BROKERS || '192.168.3.197:9092').split(',').map(b => b.trim()),   // earlier
  kafka_brokers: (process.env.KAFKA_BROKERS || ((process.env.INTEGRATOR_HOST || '192.168.144.150') + ':9092')).split(',').map(b => b.trim()),
  // Old calls to the other PC that nothing serves any more (review S4): port 5000 (/rtl, /takeoff, /command,
  // /start|stop/record), TCP 3250 / 3251 and the direct SDE UDP route (/api/uav, binds UDP 3250 / 3257).
  // Off by default; set LEGACY_PEER_CALLS=on in .env to switch them back on. The code is kept.
  legacy_peer_calls: (process.env.LEGACY_PEER_CALLS || 'off') === 'on',
  // Also read the drone position from Kafka topic 'drone_telemetry' (spec v2). Optional - the UI also polls :7999/telemetry.
  // Set DRONE_TELEMETRY_KAFKA=off in .env to switch it off.
  drone_telemetry_kafka: (process.env.DRONE_TELEMETRY_KAFKA || 'on') !== 'off',
  // Ship position (radar / camera / UAV dock are on a ship) from Kafka topic 'platform_status', 1 message/second.
  // Map only - nothing is written to the sensors table. Set PLATFORM_STATUS_KAFKA=off in .env to switch it off.
  platform_status_kafka: (process.env.PLATFORM_STATUS_KAFKA || 'on') !== 'off',
  tcp_port: process.env.TCP_SOCKET_PORT,
  tcp_port_send_command: process.env.TCP_SOCKET_PORT_SEND_CMD,
  iffThreshold: 70,
  uavThresholdHeight: 100,
  earlyAlarmThreshold: 400, // in meters
  evidence_path: process.env.EVIDENCE_PATH,
  boundaryPoints: [[76.53903185, 14.3916548],
  [76.53903185, 14.3916548],
  [76.5387277, 14.3911429],
  [76.5387277, 14.3911429],
  [76.5384398, 14.3906028],
  [76.5384398, 14.3906028],
  [76.5381328, 14.3900634],
  [76.5381328, 14.3900634],
  [76.5377999, 14.3895747],
  [76.5377999, 14.3895747],
  [76.53753578, 14.38914377],
  [76.53753578, 14.38914377],
  [76.5372318, 14.3885863],
  [76.5372318, 14.3885863],
  [76.5368359, 14.3878931],
  [76.5368359, 14.3878931],
  [76.5365205, 14.3873329],
  [76.5365205, 14.3873329],
  [76.5361981, 14.3867832],
  [76.5361981, 14.3867832],
  [76.5358942, 14.3862775],
  [76.5358942, 14.3862775],
  [76.5356306, 14.3857366],
  [76.5356306, 14.3857366],
  [76.5353086, 14.3852102],
  [76.5353086, 14.3852102],
  [76.5350008, 14.3847133],
  [76.5350008, 14.3847133],
  [76.534703, 14.384235],
  [76.534703, 14.384235],
  [76.53433608, 14.3836192],
  [76.53433608, 14.3836192],
  [76.5340375, 14.3811045],
  [76.5340375, 14.3811045],
  [76.5345985, 14.3829754],
  [76.5345985, 14.3829754],
  [76.535168, 14.38298702],
  [76.535168, 14.38298702],
  [76.5358029, 14.3829711],
  [76.5358029, 14.3829711],
  [76.53643752, 14.3829486],
  [76.53643752, 14.3829486],
  [76.5370372, 14.3829223],
  [76.5370372, 14.3829223],
  [76.53766068, 14.38289342],
  [76.53766068, 14.38289342],
  [76.5383134, 14.38286533],
  [76.5383134, 14.38286533],
  [76.538924, 14.3828554],
  [76.538924, 14.3828554],
  [76.53949733, 14.38283733],
  [76.53949733, 14.38283733],
  [76.5401411, 14.38283177],
  [76.5401411, 14.38283177],
  [76.54084343, 14.38282837],
  [76.54084343, 14.38282837],
  [76.541462, 14.38282828],
  [76.541462, 14.38282828],
  [76.5421299, 14.3828206],
  [76.5421299, 14.3828206],
  [76.5427682, 14.3828234],
  [76.5427682, 14.3828234],
  [76.5434111, 14.38281812],
  [76.5434111, 14.38281812],
  [76.5440164, 14.3828229],
  [76.5440164, 14.3828229]]
};

module.exports = env;