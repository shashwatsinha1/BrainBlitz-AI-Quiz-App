require('dotenv').config();

const express = require('express');
const path    = require('path');
const admin   = require('firebase-admin');
const { apiTracker } = require('apitrace-sdk');
const { waitUntil } = require('@vercel/functions');

const app  = express();
const PORT = process.env.PORT || 3000;
const APITRACE_API_KEY = process.env.APITRACE_API_KEY?.trim();
const APITRACE_SERVER_URL = process.env.APITRACE_SERVER_URL || 'https://apitrace-api-f9lq.onrender.com';

// Monitoring is optional. The SDK collects route and timing metadata only; it does
// not read request bodies, headers, or query strings. Mask client IPs as well.
if (APITRACE_API_KEY) {
  try {
    app.use(apiTracker({
      apiKey: APITRACE_API_KEY,
      trackerUrl: APITRACE_SERVER_URL,
      maskIp: true,
      waitUntil
    }));
  } catch (err) {
    console.error('ApiTrace monitoring could not start:', err.message);
  }
} else {
  console.warn('APITRACE_API_KEY is not set. ApiTrace monitoring is disabled.');
}

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if (!GEMINI_API_KEY) {
  console.error("❌ GEMINI_API_KEY is missing in .env");
  console.warn('GEMINI_API_KEY is missing. Quiz generation is disabled until it is configured.');
}

app.use(express.json());

// Expose only the files required by the browser client.
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});
app.get('/app.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'app.js'));
});
app.get('/style.css', (req, res) => {
  res.sendFile(path.join(__dirname, 'style.css'));
});

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

const db = initFirestore();
const leaderboardRef = db ? db.collection('leaderboard') : null;

// Try these models in order
const MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-flash-latest',
];

// Retry a single model up to 3 times on 503
async function tryModel(model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                q: { type: 'STRING' },
                options: { type: 'ARRAY', items: { type: 'STRING' } },
                answer: { type: 'INTEGER' },
                explanation: { type: 'STRING' }
              },
              required: ['q', 'options', 'answer', 'explanation']
            }
          }
        }
      })
    });

    console.log(`  ${model} attempt ${attempt} → HTTP ${response.status}`);

    if (response.status === 503) {
      // wait 1s, 2s, 3s before retry
      await new Promise(r => setTimeout(r, attempt * 1000));
      continue;
    }

    return response; // return whatever we got (200, 404, 429, etc)
  }
  return null; // all retries failed with 503
}

async function callGemini(prompt) {
  for (const model of MODELS) {
    try {
      const response = await tryModel(model, prompt);
      if (!response) { console.log(`  ${model} → gave up after 3x 503`); continue; }
      if (response.status === 404) { console.log(`  ${model} → not found, skipping`); continue; }
      if (response.status === 429) { console.log(`  ${model} → quota exceeded, skipping`); continue; }
      console.log(`✅ Using model: ${model}`);
      return response;
    } catch (err) {
      console.log(`  ${model} → fetch error: ${err.message}`);
      continue;
    }
  }
  throw new Error('All Gemini models are currently unavailable. Please try again in a moment.');
}

app.post('/api/generate-quiz', async (req, res) => {
  if (!GEMINI_API_KEY) {
    return res.status(503).json({ message: 'Quiz generation is not configured.' });
  }

  const { topic, count = 10, difficulty = 'medium' } = req.body;

  if (!topic || typeof topic !== 'string' || topic.trim().length === 0) {
    return res.status(400).json({ message: 'Topic is required.' });
  }

  const safeCount = Math.min(Math.max(parseInt(count) || 10, 1), 20);
  const safeDiff  = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'medium';
  const safeTopic = topic.trim().slice(0, 200);

  const prompt = `Generate exactly ${safeCount} multiple-choice quiz questions about "${safeTopic}" at ${safeDiff} difficulty.

Rules:
- Each question must be clear, specific, and factually correct.
- Each question has exactly 4 answer options (no more, no less).
- Exactly one option is correct.
- Options should be plausible — avoid obviously wrong answers.
- Vary question types (recall, application, comparison, etc.)
- For ${safeDiff} difficulty: ${difficultyGuide(safeDiff)}

Return ONLY a valid JSON array. No markdown, no preamble, no explanation:
[
  {
    "q": "Question text here?",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "answer": 0,
    "explanation": "One clear sentence explaining why this answer is correct."
  }
]

The "answer" field is the zero-based index (0-3) of the correct option.`;

  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const response = await callGemini(prompt);

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Gemini API error:', response.status, errorText);
        return res.status(response.status).json({
          message: `Gemini API error ${response.status}: ${errorText}`
        });
      }

      try {
        const data = await response.json();
        const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (typeof raw !== 'string' || raw.length === 0) {
          throw new Error('empty model response');
        }

        const questions = JSON.parse(raw);
        if (!Array.isArray(questions) || questions.length !== safeCount) {
          throw new Error('question list did not match requested count');
        }

        const validated = questions.map(q => {
          if (
            !q || typeof q.q !== 'string' || !q.q.trim() ||
            !Array.isArray(q.options) || q.options.length !== 4 ||
            q.options.some(option => typeof option !== 'string' || !option.trim()) ||
            !Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3 ||
            typeof q.explanation !== 'string' || !q.explanation.trim()
          ) {
            throw new Error('question did not match required schema');
          }

          return {
            q: q.q.trim(),
            options: q.options.map(option => option.trim()),
            answer: q.answer,
            explanation: q.explanation.trim()
          };
        });

        return res.json({ questions: validated });
      } catch (err) {
        console.warn(`Gemini quiz output was invalid on attempt ${attempt}:`, err.message);
        if (attempt === 2) {
          return res.status(502).json({
            message: 'Quiz generation had a formatting issue. Please try again.'
          });
        }
      }
    }
  } catch (err) {
    console.error('Server error:', err.message);
    res.status(500).json({ message: 'Quiz generation is temporarily unavailable. Please try again.' });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', hasKey: !!GEMINI_API_KEY, firebase: !!db });
});

app.get('/api/leaderboard', async (req, res) => {
  if (!leaderboardRef) {
    return res.status(503).json({ message: 'Firebase is not configured.' });
  }

  const tab = req.query.tab === 'today' ? 'today' : 'all';
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 100);

  try {
    const snapshot = await leaderboardRef.orderBy('score', 'desc').limit(500).get();
    let entries = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    if (tab === 'today') {
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      entries = entries.filter(entry => Number(entry.ts) >= midnight.getTime());
    }

    entries.sort((a, b) => Number(b.score || 0) - Number(a.score || 0));

    res.json({
      entries: entries.slice(0, limit),
      total: snapshot.size
    });
  } catch (err) {
    console.error('Firebase leaderboard read error:', err.message);
    res.status(500).json({ message: 'Failed to load leaderboard.' });
  }
});

app.post('/api/leaderboard', async (req, res) => {
  if (!leaderboardRef) {
    return res.status(503).json({ message: 'Firebase is not configured.' });
  }

  const entry = normalizeScoreEntry(req.body);
  if (!entry) {
    return res.status(400).json({ message: 'Invalid leaderboard entry.' });
  }

  try {
    const doc = await leaderboardRef.add(entry);
    res.status(201).json({ id: doc.id, ...entry });
  } catch (err) {
    console.error('Firebase leaderboard write error:', err.message);
    res.status(500).json({ message: 'Failed to save leaderboard entry.' });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
  console.log('\n✅ BrainBlitz running at http://localhost:' + PORT);
});

function difficultyGuide(diff) {
  const guides = {
    easy:   'use straightforward recall questions with clearly distinct options.',
    medium: 'mix recall and application; options should require some thought.',
    hard:   'use nuanced, analytical questions; options should be closely related and require deep knowledge.'
  };
  return guides[diff] || guides.medium;
}

function initFirestore() {
  try {
    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
    const projectId = process.env.FIREBASE_PROJECT_ID;
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');

    if (serviceAccountJson) {
      admin.initializeApp({
        credential: admin.credential.cert(JSON.parse(serviceAccountJson))
      });
      console.log('Firebase connected with FIREBASE_SERVICE_ACCOUNT.');
      return admin.firestore();
    }

    if (projectId && clientEmail && privateKey) {
      admin.initializeApp({
        credential: admin.credential.cert({ projectId, clientEmail, privateKey })
      });
      console.log('Firebase connected with service account environment variables.');
      return admin.firestore();
    }

    console.warn('Firebase is not configured. Leaderboard will use browser localStorage fallback.');
    return null;
  } catch (err) {
    console.error('Firebase initialization failed:', err.message);
    return null;
  }
}

function normalizeScoreEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;

  const score = Number(entry.score);
  const total = Number(entry.total);
  const pct = Number(entry.pct);

  if (!Number.isFinite(score) || score < 0) return null;
  if (!Number.isFinite(total) || total < 1 || total > 20) return null;
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;

  return {
    name: String(entry.name || 'Anonymous Champion').trim().slice(0, 60),
    score,
    total,
    pct,
    topic: String(entry.topic || 'General').trim().slice(0, 120),
    diff: ['easy', 'medium', 'hard'].includes(entry.diff) ? entry.diff : 'medium',
    ts: Date.now()
  };
}
