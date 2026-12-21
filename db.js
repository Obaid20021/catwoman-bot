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

async function getSentiment(userId) {
  try {
    const row = db.prepare('SELECT score FROM sentiments WHERE user_id = ?').get(userId);
    return row ? row.score : 0;
  } catch (err) {
    console.error('getSentiment error:', err.message);
    return 0;
  }
}

async function updateSentiment(userId, delta) {
  try {
    const current = await getSentiment(userId);
    const newScore = current + delta;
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
