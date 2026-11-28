const socket = io();

const onlineCountEl = document.getElementById('onlineCount');
const lobbyView = document.getElementById('lobbyView');
const chatView = document.getElementById('chatView');
const interestsInput = document.getElementById('interestsInput');
const startBtn = document.getElementById('startBtn');

const statusBar = document.getElementById('statusBar');
const messagesEl = document.getElementById('messages');
const typingIndicator = document.getElementById('typingIndicator');
const chatForm = document.getElementById('chatForm');
const messageInput = document.getElementById('messageInput');
const sendBtn = document.getElementById('sendBtn');
const nextBtn = document.getElementById('nextBtn');

let state = 'lobby';
let confirmStop = false;
let typingTimeout = null;
let isTyping = false;

function getParsedInterests() {
  return interestsInput.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function appendMessage(text, type) {
  const div = document.createElement('div');
  div.className = `msg msg-${type}`;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function setChatInputsEnabled(enabled) {
  messageInput.disabled = !enabled;
  sendBtn.disabled = !enabled;
  if (enabled) messageInput.focus();
}

function updateNextButton() {
  nextBtn.classList.remove('btn-danger');
  if (state === 'searching') {
    nextBtn.textContent = 'Cancel';
  } else if (state === 'chatting') {
    if (confirmStop) {
      nextBtn.textContent = 'Really?';
      nextBtn.classList.add('btn-danger');
    } else {
      nextBtn.textContent = 'Skip';
    }
  } else {
    nextBtn.textContent = 'New Chat';
  }
}

function startSearch() {
  lobbyView.classList.add('hidden');
  chatView.classList.remove('hidden');
  messagesEl.innerHTML = '';
  typingIndicator.classList.add('hidden');
  confirmStop = false;
  state = 'searching';
  setChatInputsEnabled(false);
  updateNextButton();

  statusBar.textContent = 'Looking for a stranger you can chat with...';
  socket.emit('find_stranger', getParsedInterests());
}

startBtn.addEventListener('click', startSearch);

interestsInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') startSearch();
});

function handleNextAction() {
  if (state === 'searching') {
    socket.emit('leave_chat');
    chatView.classList.add('hidden');
    lobbyView.classList.remove('hidden');
    state = 'lobby';
    return;
  }

  if (state === 'chatting') {
    if (!confirmStop) {
      confirmStop = true;
      updateNextButton();
      setTimeout(() => {
        if (confirmStop && state === 'chatting') {
          confirmStop = false;
          updateNextButton();
        }
      }, 3000);
      return;
    }

    socket.emit('leave_chat');
    state = 'ended';
    confirmStop = false;
    setChatInputsEnabled(false);
    typingIndicator.classList.add('hidden');
    appendMessage('You disconnected.', 'system');
    statusBar.textContent = 'Chat ended.';
    updateNextButton();
    return;
  }

  if (state === 'ended') {
    startSearch();
  }
}

nextBtn.addEventListener('click', handleNextAction);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state !== 'lobby') {
    handleNextAction();
  }
});

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (state !== 'chatting') return;

  const text = messageInput.value.trim();
  if (!text) return;

  socket.emit('send_message', text);
  appendMessage(text, 'you');
  messageInput.value = '';

  if (isTyping) {
    isTyping = false;
    socket.emit('typing', false);
  }
});

messageInput.addEventListener('input', () => {
  if (state !== 'chatting') return;

  if (!isTyping) {
    isTyping = true;
    socket.emit('typing', true);
  }

  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => {
    isTyping = false;
    socket.emit('typing', false);
  }, 1200);
});

socket.on('online_count', (count) => {
  onlineCountEl.textContent = count;
});

socket.on('searching', () => {
  state = 'searching';
  statusBar.textContent = 'Searching for someone...';
  updateNextButton();
});

socket.on('matched', ({ sharedInterests }) => {
  state = 'chatting';
  confirmStop = false;
  setChatInputsEnabled(true);
  updateNextButton();

  statusBar.textContent = 'Connected to a random stranger';
  appendMessage("You're now chatting with a random stranger. Say hi!", 'system');

  if (sharedInterests && sharedInterests.length > 0) {
    appendMessage(`You both like: ${sharedInterests.join(', ')}`, 'system');
  }
});

socket.on('receive_message', ({ text }) => {
  typingIndicator.classList.add('hidden');
  appendMessage(text, 'stranger');
});

socket.on('stranger_typing', (typing) => {
  if (state !== 'chatting') return;
  typingIndicator.classList.toggle('hidden', !typing);
});

socket.on('stranger_disconnected', () => {
  state = 'ended';
  confirmStop = false;
  setChatInputsEnabled(false);
  typingIndicator.classList.add('hidden');
  statusBar.textContent = 'Stranger disconnected.';
  appendMessage('Stranger has disconnected.', 'system');
  updateNextButton();
});
