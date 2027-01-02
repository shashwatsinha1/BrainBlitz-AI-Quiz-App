# BrainBlitz — AI-Powered Quiz Application

A full-stack web application that generates dynamic multiple-choice quizzes on any topic using the Gemini AI API.

**🔗 Live Demo:** [brain-blitz-ai-quiz-app.vercel.app](https://brain-blitz-ai-quiz-app.vercel.app)

## Features

- **AI-generated questions** — Enter any topic and get fresh MCQs instantly
- **Difficulty levels** — Easy, Medium, Hard with tailored prompt engineering
- **Live timer** — Per-question countdown (15s / 30s / 60s / none)
- **Score tracking** — Points, streaks, and average response time
- **Answer explanations** — Learn why each answer is correct
- **Result review** — Full breakdown of every question after the quiz
- **Leaderboard** — Persistent local leaderboard with All Time / Today tabs

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Node.js, Express |
| Frontend | HTML, CSS, Vanilla JavaScript |
| AI | Google Gemini API |
| Storage | localStorage (leaderboard) |

## Project Structure

```
Online_Quiz_System/
├── server.js       # Express backend, Gemini API integration
├── app.js          # Frontend quiz logic (timer, scoring, UI)
├── index.html      # Main HTML page
├── style.css       # All styles
├── .env   
└── package.json
```

## Setup & Run

```bash
# 1. Install dependencies
npm install

# 2. Add your Gemini API key to .env
echo "GEMINI_API_KEY=your_key_here" > .env

# 3. Start the server
npm start

# 4. Open in browser
# http://localhost:3000
```

## How It Works

1. User enters a topic, question count, difficulty, and timer setting
2. Frontend sends a POST request to `/api/generate-quiz`
3. Server builds a structured prompt and calls the Gemini API
4. Response is parsed, validated, and returned as JSON
5. Frontend renders the quiz with timer, options, and scoring

## API Endpoint

```
POST /api/generate-quiz
Body: { topic, count, difficulty }
Response: { questions: [{ q, options, answer, explanation }] }
```

## Key Implementation Details

- **Prompt engineering** — Structured prompt with difficulty-specific instructions ensures consistent JSON output
- **Response validation** — Every question is validated (4 options, valid answer index) before being sent to client
- **Error handling** — Graceful fallback for malformed AI responses using regex JSON extraction
- **Rate limiting** — Server-side input sanitization and length limits

---

*Developed by Shashwat Sinha*
