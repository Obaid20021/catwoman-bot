const axios = require('axios');
const { CAT_PERSONA } = require('./persona');
const config = require('./config');
const { getSentiment } = require('./db');

const conversationHistory = new Map();
const HISTORY_LIMIT = 20;

function getModel() {
  return (process.env.GEMINI_MODEL || config.GEMINI_MODEL || 'gemini-3.8-flash').trim();
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || config.GEMINI_API_KEY;
}

function getHistory(userId) {
  if (!conversationHistory.has(userId)) conversationHistory.set(userId, []);
  return conversationHistory.get(userId);
}

async function resolveIdentity(userId) {
  const known = config.KNOWN_MEMBERS ? config.KNOWN_MEMBERS[userId] : null;
  if (!known) return 'عضو عادي غير معروف لها من قبل.';

  const sentiment = await getSentiment(userId);
  let mood = '';
  if (sentiment > 0) mood = 'علاقتكما دافئة الآن.';
  else if (sentiment < 0) mood = 'علاقتكما باردة الآن.';

  return `${known.name}. ${known.tone} ${mood}`.trim();
}

function cleanReply(raw) {
  let reply = (raw || '').trim();
  reply = reply.replace(/^\[[^\]]+\]\s*:\s*/gm, '').trim();
  reply = reply.replace(/^(\*|catwoman|سيلينا)\s*:\s*/i, '').trim();
  reply = reply.replace(/[一-鿿぀-ヿ가-힯]/g, '');
  reply = reply.replace(/[\u{1F300}-\u{1Faff}\u{2700}-\u{27BF}\u{2600}-\u{26FF}\u{2300}-\u{23FF}\u{FE0F}]/gu, '');

  if (reply.length > 600) {
    const cut = reply.slice(0, 600);
    const lastDot = Math.max(
      cut.lastIndexOf('.'),
      cut.lastIndexOf('!'),
      cut.lastIndexOf('?'),
      cut.lastIndexOf('؟')
    );
    reply = lastDot > 200 ? cut.slice(0, lastDot + 1) : cut + '...';
  }
  return reply.trim();
}

/**
 * @param {string} userId      آيدي المتكلم
 * @param {string} userMessage نص الرسالة (المنشن مستبدل بالأسماء)
 * @param {object} opts        { username, mentioned: [{name,tone}], replyContext }
 */
async function generateResponse(userId, userMessage, opts = {}) {
  const { username, mentioned = [], replyContext } = opts;
  const history = getHistory(userId);
  const identityContext = await resolveIdentity(userId);

  let systemText = `${CAT_PERSONA}\n\nالشخص الذي يكلمك الآن:\n${identityContext}`;

  if (mentioned.length) {
    systemText +=
      '\n\nأشخاص مذكورون في الرسالة. هم أعضاء حقيقيون في هذا السيرفر، وليسوا شخصيات من قصص باتمان حتى لو تشابهت الأسماء (فالجوكر هنا صديق في السيرفر وليس عدواً). أنتِ لا تعرفين شيئاً عن حياتهم أو أخبارهم، فلا تخترعي لهم أفعالاً. عبّري فقط عن شعوركِ تجاههم حسب الوصف التالي، وإن سُئلتِ عن أخبارهم فقولي إنكِ لا تتابعينهم وعلّقي بنبرتكِ:\n' +
      mentioned.map((m) => `- ${m.name}: ${m.tone}`).join('\n');
  }

  if (replyContext) {
    systemText += `\n\nهو يرد على هذه الرسالة:\n"${replyContext}"`;
  }

  const labeledMessage = username ? `${username}: ${userMessage}` : userMessage;

  // Gemini يستخدم الأدوار user و model
  const contents = [
    ...history.map((h) => ({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }]
    })),
    { role: 'user', parts: [{ text: labeledMessage }] }
  ];

  try {
    const response = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/${getModel()}:generateContent`,
      {
        systemInstruction: { parts: [{ text: systemText }] },
        contents,
        generationConfig: {
          temperature: 0.8,
          maxOutputTokens: 800
        }
      },
      {
        headers: {
          'x-goog-api-key': getApiKey(),
          'Content-Type': 'application/json'
        },
        timeout: 30000
      }
    );

    const parts = response.data?.candidates?.[0]?.content?.parts || [];
    const rawReply = parts.map((p) => p.text || '').join('');
    const cleaned = cleanReply(rawReply);

    if (!cleaned) {
      console.error('Gemini returned empty reply:', JSON.stringify(response.data).slice(0, 500));
      return 'لا أجد ما أقوله الآن. اسألني بطريقة أخرى.';
    }

    history.push({ role: 'user', content: labeledMessage });
    history.push({ role: 'assistant', content: cleaned });

    if (history.length > HISTORY_LIMIT) {
      history.splice(0, history.length - HISTORY_LIMIT);
    }

    return cleaned;
  } catch (error) {
    console.error('Gemini API Error:', error?.response?.data || error.message);
    return 'يبدو أن ظلال غوثام تعطل الاتصال حالياً... سنلتقي لاحقاً.';
  }
}

module.exports = {
  generateResponse,
  getHistory,
  cleanReply,
  resolveIdentity,
  getModel
};
