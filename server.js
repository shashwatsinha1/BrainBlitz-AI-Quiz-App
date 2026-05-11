require('dotenv').config();

const express = require('express');
const path    = require('path');

const app  = express();
const PORT = process.env.PORT || 3000;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if (!GEMINI_API_KEY) {
  console.error("❌ GEMINI_API_KEY is missing in .env");
  process.exit(1);
}

app.use(express.json());
app.use(express.static(path.join(__dirname)));

// Try these models in order
const MODELS = [
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-flash-latest',
  'gemini-2.5-flash',
  'gemini-1.5-flash',
  'gemini-pro',
];

// Retry a single model up to 3 times on 503
async function tryModel(model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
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
    const response = await callGemini(prompt);

    if (!response.ok) {
      const errorText = await response.text();
      console.error('Gemini API error:', response.status, errorText);
      return res.status(response.status).json({
        message: `Gemini API error ${response.status}: ${errorText}`
      });
    }

    const data = await response.json();
    let raw = data.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!raw) {
      return res.status(500).json({ message: 'Empty response from Gemini API.' });
    }

    raw = raw.replace(/```json\s*/gi, '').replace(/```\s*/gi, '').trim();

    let questions;
    try {
      questions = JSON.parse(raw);
    } catch {
      const match = raw.match(/\[[\s\S]*\]/);
      if (match) {
        questions = JSON.parse(match[0]);
      } else {
        return res.status(500).json({ message: 'Failed to parse questions from AI response.' });
      }
    }

    if (!Array.isArray(questions) || questions.length === 0) {
      return res.status(500).json({ message: 'AI returned empty or invalid question list.' });
    }

    const validated = questions
      .filter(q =>
        q && typeof q.q === 'string' &&
        Array.isArray(q.options) && q.options.length === 4 &&
        typeof q.answer === 'number' && q.answer >= 0 && q.answer <= 3
      )
      .map(q => ({
        q:           q.q.trim(),
        options:     q.options.map(o => String(o).trim()),
        answer:      q.answer,
        explanation: typeof q.explanation === 'string' ? q.explanation.trim() : ''
      }));

    if (validated.length === 0) {
      return res.status(500).json({ message: 'No valid questions in AI response.' });
    }

    res.json({ questions: validated });

  } catch (err) {
    console.error('Server error:', err.message);
    res.status(500).json({ message: err.message });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', hasKey: !!GEMINI_API_KEY });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
  console.log('\n✅ BrainBlitz running at http://localhost:' + PORT);
  console.log('🔑  Gemini key:', GEMINI_API_KEY.slice(0, 8) + '...\n');
});

function difficultyGuide(diff) {
  const guides = {
    easy:   'use straightforward recall questions with clearly distinct options.',
    medium: 'mix recall and application; options should require some thought.',
    hard:   'use nuanced, analytical questions; options should be closely related and require deep knowledge.'
  };
  return guides[diff] || guides.medium;
}