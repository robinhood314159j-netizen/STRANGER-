const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const zlib = require('zlib');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Built-in PNG icon generator for PWA (no image upload needed)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createIconPng(size) {
  const rowBytes = 1 + size * 4;
  const raw = Buffer.alloc(rowBytes * size);
  const cx = size / 2;
  const cy = size / 2;
  const rOuter = size * 0.30;
  const rInner = size * 0.16;

  for (let y = 0; y < size; y++) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const i = rowStart + 1 + x * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist2 = dx * dx + dy * dy;

      if (dist2 <= rOuter * rOuter && dist2 >= rInner * rInner) {
        raw[i] = 99; raw[i + 1] = 102; raw[i + 2] = 241; raw[i + 3] = 255;
      } else if (dist2 < rInner * rInner) {
        raw[i] = 238; raw[i + 1] = 240; raw[i + 2] = 246; raw[i + 3] = 255;
      } else {
        raw[i] = 26; raw[i + 1] = 29; raw[i + 2] = 39; raw[i + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const icon192 = createIconPng(192);
const icon512 = createIconPng(512);

app.get('/icon-192.png', (req, res) => {
  res.type('image/png').send(icon192);
});

app.get('/icon-512.png', (req, res) => {
  res.type('image/png').send(icon512);
});

app.use(express.static(path.join(__dirname, 'public', 'public')));

let waitingQueue = [];
const activePairs = new Map();

function broadcastOnlineCount() {
  io.emit('online_count', io.engine.clientsCount);
}

function removeFromQueue(socketId) {
  const index = waitingQueue.findIndex((item) => item.socket.id === socketId);
  if (index !== -1) {
    clearTimeout(waitingQueue[index].timeoutId);
    waitingQueue.splice(index, 1);
  }
}

function disconnectPair(socketId, notifyPartner = true) {
  const pair = activePairs.get(socketId);
  if (!pair) return;

  const { partner } = pair;
  activePairs.delete(socketId);
  activePairs.delete(partner.id);

  if (notifyPartner && partner.connected) {
    partner.emit('stranger_disconnected');
  }
}

function pairUsers(userA, userB, sharedInterests = []) {
  removeFromQueue(userA.socket.id);
  removeFromQueue(userB.socket.id);

  activePairs.set(userA.socket.id, { partner: userB.socket });
  activePairs.set(userB.socket.id, { partner: userA.socket });

  userA.socket.emit('matched', { sharedInterests });
  userB.socket.emit('matched', { sharedInterests });
}

function tryMatch(socket, interests, allowRandomFallback = false) {
  if (!socket.connected || activePairs.has(socket.id)) return;

  if (interests.length > 0) {
    for (const candidate of waitingQueue) {
      if (candidate.socket.id === socket.id) continue;
      const shared = interests.filter((tag) => candidate.interests.includes(tag));
      if (shared.length > 0) {
        pairUsers({ socket }, candidate, shared);
        return;
      }
    }
  }

  if (interests.length === 0 || allowRandomFallback) {
    const candidate = waitingQueue.find((c) => c.socket.id !== socket.id);
    if (candidate) {
      pairUsers({ socket }, candidate, []);
      return;
    }
  }

  const alreadyWaiting = waitingQueue.some((c) => c.socket.id === socket.id);
  if (!alreadyWaiting) {
    const timeoutId =
      interests.length > 0
        ? setTimeout(() => {
            const stillWaiting = waitingQueue.some((c) => c.socket.id === socket.id);
            if (stillWaiting) {
              tryMatch(socket, interests, true);
            }
          }, 5000)
        : null;

    waitingQueue.push({ socket, interests, timeoutId });
    socket.emit('searching');
  }
}

io.on('connection', (socket) => {
  broadcastOnlineCount();

  socket.on('find_stranger', (rawInterests) => {
    disconnectPair(socket.id, true);
    removeFromQueue(socket.id);

    const interests = Array.isArray(rawInterests)
      ? rawInterests
          .map((t) => String(t).trim().toLowerCase().slice(0, 25))
          .filter(Boolean)
          .slice(0, 5)
      : [];

    tryMatch(socket, interests, false);
  });

  socket.on('send_message', (rawText) => {
    const pair = activePairs.get(socket.id);
    if (!pair) return;

    const text = String(rawText || '').trim();
    if (!text || text.length > 1000) return;

    pair.partner.emit('receive_message', {
      text,
      timestamp: Date.now(),
    });
  });

  socket.on('typing', (isTyping) => {
    const pair = activePairs.get(socket.id);
    if (!pair) return;
    pair.partner.emit('stranger_typing', Boolean(isTyping));
  });

  socket.on('leave_chat', () => {
    removeFromQueue(socket.id);
    disconnectPair(socket.id, true);
  });

  socket.on('disconnect', () => {
    removeFromQueue(socket.id);
    disconnectPair(socket.id, true);
    broadcastOnlineCount();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`StrangerChat running at http://localhost:${PORT}`);
});
