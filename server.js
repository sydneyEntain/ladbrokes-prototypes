const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// SSE clients
let clients = [];

function loadData() {
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function broadcast(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  clients.forEach(res => res.write(msg));
}

// SSE endpoint
app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });
  res.write('\n');
  clients.push(res);
  req.on('close', () => {
    clients = clients.filter(c => c !== res);
  });
});

// Auth
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const data = loadData();
  const user = data.users[username];
  if (!user || user.password !== password) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  res.json({ username, role: user.role });
});

// Get all projects
app.get('/api/projects', (req, res) => {
  const data = loadData();
  res.json(data.projects);
});

// Add project
app.post('/api/projects', (req, res) => {
  const data = loadData();
  const project = {
    id: Date.now().toString(),
    title: req.body.title || '',
    designer: req.body.designer || '',
    lane: req.body.lane || 'now',
    status: req.body.status || 'not_started',
    priority: req.body.priority || 'none',
    eta: req.body.eta || '',
    jira: req.body.jira || '',
    remainingWork: req.body.remainingWork || '',
    subtasks: req.body.subtasks || [],
    updatedAt: new Date().toISOString()
  };
  data.projects.push(project);
  saveData(data);
  broadcast('project_added', project);
  res.json(project);
});

// Update project
app.put('/api/projects/:id', (req, res) => {
  const data = loadData();
  const idx = data.projects.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });

  const updated = { ...data.projects[idx], ...req.body, updatedAt: new Date().toISOString() };
  data.projects[idx] = updated;
  saveData(data);
  broadcast('project_updated', updated);
  res.json(updated);
});

// Delete project
app.delete('/api/projects/:id', (req, res) => {
  const data = loadData();
  data.projects = data.projects.filter(p => p.id !== req.params.id);
  saveData(data);
  broadcast('project_deleted', { id: req.params.id });
  res.json({ ok: true });
});

// Update user role (admin only)
app.put('/api/users/:username/role', (req, res) => {
  const data = loadData();
  if (!data.users[req.params.username]) return res.status(404).json({ error: 'User not found' });
  data.users[req.params.username].role = req.body.role;
  saveData(data);
  res.json({ ok: true });
});

// ===== GAME SHOW: "I Literally Just Told You" =====
const games = {}; // { roomCode: { players, state, interviewData, quizQuestions, answers, clients } }

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function gamecast(roomCode, event, data) {
  if (!games[roomCode]) return;
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  games[roomCode].clients.forEach(res => res.write(msg));
}

// Create a game room
app.post('/api/game/create', (req, res) => {
  const roomCode = generateCode();
  games[roomCode] = {
    players: [],
    state: 'lobby',
    interviewData: [],
    quizQuestions: [],
    answers: {}, // { questionIndex: { playerName: answer } }
    clients: []
  };
  res.json({ roomCode });
});

// Join a game
app.post('/api/game/join', (req, res) => {
  const { roomCode, playerName } = req.body;
  const game = games[roomCode];
  if (!game) return res.status(404).json({ error: 'Room not found' });
  if (game.state !== 'lobby') return res.status(400).json({ error: 'Game already started' });
  if (game.players.includes(playerName)) return res.status(400).json({ error: 'Name already taken' });

  game.players.push(playerName);
  gamecast(roomCode, 'player_joined', { players: game.players });
  res.json({ ok: true });
});

// SSE for game events
app.get('/api/game/events/:roomCode', (req, res) => {
  const { roomCode } = req.params;
  const game = games[roomCode];
  if (!game) return res.status(404).json({ error: 'Room not found' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });
  res.write('\n');
  game.clients.push(res);
  req.on('close', () => {
    game.clients = game.clients.filter(c => c !== res);
  });
});

// Host starts interviews
app.post('/api/game/start-interviews', (req, res) => {
  const { roomCode, interviewData } = req.body;
  const game = games[roomCode];
  if (!game) return res.status(404).json({ error: 'Room not found' });

  game.state = 'interviews';
  game.interviewData = interviewData;
  gamecast(roomCode, 'interviews_started', {});
  res.json({ ok: true });
});

// Host starts quiz
app.post('/api/game/start-quiz', (req, res) => {
  const { roomCode, quizQuestions } = req.body;
  const game = games[roomCode];
  if (!game) return res.status(404).json({ error: 'Room not found' });

  game.state = 'quiz';
  game.quizQuestions = quizQuestions;
  game.answers = {};
  res.json({ ok: true });
});

// Host sends a question to players
app.post('/api/game/send-question', (req, res) => {
  const { roomCode, questionIndex } = req.body;
  const game = games[roomCode];
  if (!game) return res.status(404).json({ error: 'Room not found' });

  const q = game.quizQuestions[questionIndex];
  game.answers[questionIndex] = {};

  gamecast(roomCode, 'question', {
    questionIndex,
    aboutPlayer: q.aboutPlayer,
    question: q.question
  });
  res.json({ ok: true });
});

// Player submits an answer
app.post('/api/game/answer', (req, res) => {
  const { roomCode, playerName, questionIndex, answer } = req.body;
  const game = games[roomCode];
  if (!game) return res.status(404).json({ error: 'Room not found' });

  if (!game.answers[questionIndex]) game.answers[questionIndex] = {};
  game.answers[questionIndex][playerName] = answer;

  // Notify host
  gamecast(roomCode, 'answer_submitted', { player: playerName, answer });
  res.json({ ok: true });
});

// Host reveals answers (called from host frontend)
app.post('/api/game/reveal', (req, res) => {
  const { roomCode, questionIndex, results, correctAnswer } = req.body;
  const game = games[roomCode];
  if (!game) return res.status(404).json({ error: 'Room not found' });

  gamecast(roomCode, 'reveal', { questionIndex, results, correctAnswer });
  res.json({ ok: true });
});

// Host ends game
app.post('/api/game/end', (req, res) => {
  const { roomCode, scores } = req.body;
  const game = games[roomCode];
  if (!game) return res.status(404).json({ error: 'Room not found' });

  game.state = 'finished';
  gamecast(roomCode, 'game_over', { scores });
  res.json({ ok: true });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Dashboard running at http://localhost:${PORT}`);
  console.log(`Game show host: http://localhost:${PORT}/game-show.html`);
  console.log(`Players join at: http://localhost:${PORT}/play.html`);
});
