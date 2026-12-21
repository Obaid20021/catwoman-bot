const axios = require('axios');
const { CAT_PERSONA } = require('./persona');
const config = require('./config');
const { getSentiment } = require('./db');

const conversationHistory = new Map();
const HISTORY_LIMIT = 20;

function getModel() {
  return (process.env.GEMINI_MODEL || config.GEMINI_MODEL || 'gemini-3.8-flash').trim();
}

function getFallbackModels() {
  const raw = process.env.GEMINI_FALLBACK_MODELS || config.GEMINI_FALLBACK_MODELS || '';
  const list = raw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  const primary = getModel();
  // أضف بدائل افتراضية إذا لم تُحدّد يدوياً
  const defaults = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  const merged = [...new Set([primary, ...list, ...defaults])];
  return merged;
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(error) {
  const status = error?.response?.status;
  const apiStatus = error?.response?.data?.error?.status;
  const code = error?.code;

  return (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    apiStatus === 'UNAVAILABLE' ||
    apiStatus === 'RESOURCE_EXHAUSTED' ||
    code === 'ECONNABORTED' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET'
  );
}

async function callGeminiWithRetry(model, payload, apiKey, retriesPerModel = 2) {
  let lastError;

  for (let attempt = 0; attempt <= retriesPerModel; attempt++) {
    try {
      const response = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        payload,
        {
          headers: {
            'x-goog-api-key': apiKey,
            'Content-Type': 'application/json'
          },
          timeout: 30000
        }
      );
      return response;
    } catch (error) {
      lastError = error;
      if (!isRetryableError(error) || attempt === retriesPerModel) {
        throw error;
      }
      const delayMs = 1500 * Math.pow(2, attempt); // 1.5s, 3s
      console.warn(`Gemini ${model} retry ${attempt + 1}/${retriesPerModel} after ${delayMs}ms...`);
      await sleep(delayMs);
    }
  }

  throw lastError;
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

  const contents = [
    ...history.map((h) => ({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }]
    })),
    { role: 'user', parts: [{ text: labeledMessage }] }
  ];

  const payload = {
    systemInstruction: { parts: [{ text: systemText }] },
    contents,
    generationConfig: {
      temperature: 0.8,
      maxOutputTokens: 800
    }
  };

  const apiKey = getApiKey();
  const models = getFallbackModels();

  for (const model of models) {
    try {
      const response = await callGeminiWithRetry(model, payload, apiKey, 2);
      const parts = response.data?.candidates?.[0]?.content?.parts || [];
      const rawReply = parts.map((p) => p.text || '').join('');
      const cleaned = cleanReply(rawReply);

      if (!cleaned) {
        console.error(`Gemini (${model}) returned empty reply:`, JSON.stringify(response.data).slice(0, 500));
        continue;
      }

      history.push({ role: 'user', content: labeledMessage });
      history.push({ role: 'assistant', content: cleaned });

      if (history.length > HISTORY_LIMIT) {
        history.splice(0, history.length - HISTORY_LIMIT);
      }

      return cleaned;
    } catch (error) {
      console.error(`Gemini API Error (${model}):`, error?.response?.data || error.message);
      if (!isRetryableError(error)) {
        break; // أخطاء مثل 400/401/403 لا تستفيد من تبديل الموديل
      }
    }
  }

  return 'يبدو أن ظلال غوثام تعطل الاتصال حالياً... سنلتقي لاحقاً.';
}

module.exports = {
  generateResponse,
  getHistory,
  cleanReply,
  resolveIdentity,
  getModel,
  getFallbackModels
};
