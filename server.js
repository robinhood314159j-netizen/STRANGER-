const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname,'public', 'public')));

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
