const express = require('express');
const path = require('path');
const cors = require('cors');
const { MongoClient, ObjectId } = require('mongodb');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/player-journeys';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// MongoDB connection
let db;
async function connectDB() {
  const client = new MongoClient(MONGO_URI);
  await client.connect();
  db = client.db();
  console.log('Connected to MongoDB');

  // Seed default users if none exist
  const usersCount = await db.collection('users').countDocuments();
  if (usersCount === 0) {
    await db.collection('users').insertMany([
      { username: 'sydney', role: 'admin', password: 'admin123' },
      { username: 'rohith', role: 'editor', password: 'rohith123' },
      { username: 'sai', role: 'editor', password: 'sai123' },
      { username: 'nitin', role: 'editor', password: 'nitin123' },
      { username: 'admin', role: 'admin', password: 'PJteam2026' }
    ]);
    console.log('Seeded default users');
  }
}

// SSE clients
let clients = [];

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
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  const user = await db.collection('users').findOne({ username });
  if (!user || user.password !== password) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  res.json({ username: user.username, role: user.role });
});

// Get all projects
app.get('/api/projects', async (req, res) => {
  const projects = await db.collection('projects').find().toArray();
  // Map _id to id for frontend compatibility
  const mapped = projects.map(p => ({ ...p, id: p._id.toString() }));
  res.json(mapped);
});

// Add project
app.post('/api/projects', async (req, res) => {
  const project = {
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
  const result = await db.collection('projects').insertOne(project);
  const created = { ...project, id: result.insertedId.toString() };
  broadcast('project_added', created);
  res.json(created);
});

// Update project
app.put('/api/projects/:id', async (req, res) => {
  const { id } = req.params;
  let objectId;
  try { objectId = new ObjectId(id); } catch (e) {
    return res.status(400).json({ error: 'Invalid ID' });
  }

  const updates = { ...req.body, updatedAt: new Date().toISOString() };
  delete updates.id;
  delete updates._id;

  await db.collection('projects').updateOne({ _id: objectId }, { $set: updates });
  const updated = await db.collection('projects').findOne({ _id: objectId });
  const mapped = { ...updated, id: updated._id.toString() };
  broadcast('project_updated', mapped);
  res.json(mapped);
});

// Delete project
app.delete('/api/projects/:id', async (req, res) => {
  const { id } = req.params;
  let objectId;
  try { objectId = new ObjectId(id); } catch (e) {
    return res.status(400).json({ error: 'Invalid ID' });
  }
  await db.collection('projects').deleteOne({ _id: objectId });
  broadcast('project_deleted', { id });
  res.json({ ok: true });
});

// Update user role (admin only)
app.put('/api/users/:username/role', async (req, res) => {
  const { username } = req.params;
  const result = await db.collection('users').updateOne(
    { username },
    { $set: { role: req.body.role } }
  );
  if (result.matchedCount === 0) return res.status(404).json({ error: 'User not found' });
  res.json({ ok: true });
});

// Seed projects from data.json (one-time migration endpoint)
app.post('/api/seed', async (req, res) => {
  const fs = require('fs');
  const dataPath = path.join(__dirname, 'data.json');
  if (!fs.existsSync(dataPath)) return res.status(404).json({ error: 'No data.json found' });

  const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const existing = await db.collection('projects').countDocuments();
  if (existing > 0) return res.json({ message: 'Projects already exist, skipping seed', count: existing });

  if (data.projects && data.projects.length > 0) {
    // Remove old id field, let MongoDB generate _id
    const projects = data.projects.map(p => {
      const { id, ...rest } = p;
      return rest;
    });
    await db.collection('projects').insertMany(projects);
  }
  res.json({ message: 'Seeded', count: data.projects.length });
});

// Start
connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`Dashboard running at http://localhost:${PORT}`);
  });
}).catch(err => {
  console.error('Failed to connect to MongoDB:', err);
  process.exit(1);
});
