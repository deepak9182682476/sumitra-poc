const router = require("express").Router();
const env = require("../config/env");
const WebSocket = require('ws');
//const wss = new WebSocket.Server({ host: env.server_host,port: env.wsPort1 });
//const wss = new WebSocket.Server({ port: env.wsPort1 });
// const wss = new WebSocket.Server({ host: '0.0.0.0', port: env.wsPort1 });

// var wsocket = [];
// let saveToken = null;
// wss.on('connection', function connection(ws) {
//     console.log("websocket connected")
//     wsocket.push(ws);
//     console.log("wsocket",wsocket);
// });


const PORT = 8082;

const wss = new WebSocket.Server({ port: PORT }, () => {
    console.log(`WebSocket server is listening on port ${PORT}`);
});

// Live-link heartbeat (Dec 2026): every 5 s each browser gets {category: "link_heartbeat"}. The UI treats
// 15 s without any message as LINK LOST and reconnects - that also catches a silent network cut (Wi-Fi /
// cable), where the browser's socket stays "open" but nothing arrives. Ping/pong drops dead browsers here.
const HEARTBEAT_MS = 5000;
setInterval(() => {
    const beat = JSON.stringify({ category: "link_heartbeat", ts: Date.now() });
    wss.clients.forEach((client) => {
        if (client.isAlive === false) return client.terminate();   // no pong since the last beat
        client.isAlive = false;
        try { client.ping(); } catch (e) {}
        if (client.readyState === WebSocket.OPEN) client.send(beat);
    });
}, HEARTBEAT_MS);

wss.on('connection', function (ws) {
    console.log('websocket connected');
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (msg) => {
        console.log('message received:', msg.toString());
    });

    ws.send(JSON.stringify({ msg: 'Hello from server' }));
});

/** Handling websocket */
async function toUiHandler(req, res) {
    // Make sure body exists
    if (req.body) {
        // Loop through all connected clients
        wss.clients.forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                console.log("to-ui back end",req.body);
//
                client.send(JSON.stringify(req.body));
            }
        });
    }

    res.send("data received");
}
router.get('/to-ui', toUiHandler);
// POST version so the browser (Manual Input panel) can push data too - browsers can't send a body with GET
router.post('/to-ui', toUiHandler);


// /** Handling websocket  */
// router.get('/to-ui', async function (req, res) {
//     //console.log(JSON.stringify(req.body), '-------Communication');
//     if (wsocket.length > 0 && req.body) {
//         wsocket.forEach(ws => {
//             console.log("o-ui' back end");
//             ws.send(JSON.stringify(req.body));
//         });
//     }
//     res.send("data received");
// });

function sendToUIHandler (body) {
    if (wsocket.length > 0 && body) {
      wsocket.forEach(ws => {
        console.log("o-ui' back end");
        ws.send(JSON.stringify(body));
      });
    }
  }
  
// Get Token
// router.get('/get-token', async function (req, res) {
//     if (req.query && req.query.token) {
//         saveToken = req.query.token;
//         res.send({ message: 'Token saved successfully', error: false, status: true });
//     } else {
//         res.send({ message: 'Token is required', error: true, status: false });
//     }
// });

// app.use('/communication/', router);

module.exports = router
