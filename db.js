const { DatabaseSync } = require('node:sqlite');
const path = require('path');

const dbPath = path.resolve(__dirname, 'catwoman.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS sentiments (
    user_id TEXT PRIMARY KEY,
    score INTEGER DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

const MAX_SCORE = 10;
const HOURS_PER_POINT_NEGATIVE = 3;  // الغضب يهدأ نقطة كل 3 ساعات
const HOURS_PER_POINT_POSITIVE = 24; // الودّ ينقص ببطء، نقطة كل يوم

// يرجّع النقاط تدريجياً نحو الصفر مع مرور الوقت
function decayed(score, updatedAt) {
  if (!score || !updatedAt) return score || 0;
  const t = Date.parse(String(updatedAt).replace(' ', 'T') + 'Z');
  if (isNaN(t)) return score;
  const hours = (Date.now() - t) / 3600000;
  if (score < 0) {
    const steps = Math.floor(hours / HOURS_PER_POINT_NEGATIVE);
    return Math.min(0, score + steps);
  }
  const steps = Math.floor(hours / HOURS_PER_POINT_POSITIVE);
  return Math.max(0, score - steps);
}

async function getSentiment(userId) {
  try {
    const row = db.prepare('SELECT score, updated_at FROM sentiments WHERE user_id = ?').get(userId);
    if (!row) return 0;
    return decayed(row.score, row.updated_at);
  } catch (err) {
    console.error('getSentiment error:', err.message);
    return 0;
  }
}

async function updateSentiment(userId, delta) {
  try {
    const current = await getSentiment(userId);
    const newScore = Math.max(-MAX_SCORE, Math.min(MAX_SCORE, current + delta));
    db.prepare(
      `INSERT INTO sentiments (user_id, score, updated_at)
       VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET score = ?, updated_at = CURRENT_TIMESTAMP`
    ).run(userId, newScore, newScore);
    return newScore;
  } catch (err) {
    console.error('updateSentiment error:', err.message);
    return 0;
  }
}

module.exports = {
  getSentiment,
  updateSentiment
};
