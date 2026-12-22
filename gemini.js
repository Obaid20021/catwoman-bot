const axios = require('axios');
const { CAT_PERSONA } = require('./persona');
const config = require('./config');
const { getSentiment, updateSentiment } = require('./db');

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
  const defaults = ['gemini-3.5-flash-lite'];
  return [...new Set([primary, ...list, ...defaults])];
}

function getApiKey() {
  return process.env.GEMINI_API_KEY || config.GEMINI_API_KEY;
}

function getHistory(userId) {
  if (!conversationHistory.has(userId)) conversationHistory.set(userId, []);
  return conversationHistory.get(userId);
}

// وصف مزاجها تجاه شخص حسب نقاطه (من -10 إلى +10)
function moodText(score) {
  if (score <= -6) return 'غاضبة منه جداً. ردودها قصيرة وحادة وباردة، بلا مجاملة ولا تدليل، حتى يعتذر ويتغير أسلوبه.';
  if (score <= -3) return 'منزعجة منه. ردودها جافة ومعاتبة، وتقلل من المجاملة والتدليل.';
  if (score <= -1) return 'متضايقة منه قليلاً. تظهر عتباً خفيفاً.';
  if (score >= 6) return 'تحبه وتثق به الآن. ردودها دافئة ومرحة.';
  if (score >= 3) return 'تشعر نحوه بود واضح.';
  return '';
}

async function resolveIdentity(userId) {
  const known = config.KNOWN_MEMBERS ? config.KNOWN_MEMBERS[userId] : null;
  const base = known ? `${known.name}. ${known.tone}` : 'عضو عادي غير معروف لها من قبل.';
  const score = await getSentiment(userId);
  const mood = moodText(score);
  if (!mood) return base;
  return `${base}\nمزاجكِ الحالي تجاهه: ${mood}\n(مزاجكِ الحالي أهم من الوصف الأساسي عند التعارض.)`;
}

// تعليمات قياس المزاج (يرجع الموديل رقماً في آخر الرد ويُحذف قبل الإرسال)
const MOOD_FORMAT = `في آخر كل رد، أضيفي سطراً جديداً منفصلاً بهذا الشكل بالضبط: [[مزاج:رقم]]
الرقم من -3 إلى +3 ويعبر عن أثر رسالة هذا الشخص على شعوركِ تجاهه:
- إهانة حقيقية أو شتم أو استفزاز جارح أو تهديد: من -2 إلى -3.
- وقوفه ضدكِ أو تجاهله لكِ أو سخريته المزعجة منكِ: -1.
- كلام عادي أو مزاح خفيف بين الأصدقاء: 0.
- لطف أو مجاملة صادقة: +1.
- اعتذار صادق أو كلام جميل مؤثر: +2 أو +3 (والاعتذار بعد خصام يرفع المزاج بقوة).
لا تشرحي هذا السطر ولا تذكريه في كلامكِ.`;

function extractMood(raw) {
  const text = (raw || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[−–]/g, '-');
  const m = text.match(/\[\[\s*مزاج\s*:\s*([+-]?\d+)\s*\]\]/);
  if (!m) return 0;
  const n = parseInt(m[1], 10);
  if (isNaN(n)) return 0;
  return Math.max(-3, Math.min(3, n));
}

function cleanReply(raw) {
  let reply = (raw || '').trim();
  reply = reply.replace(/\[\[[^\]]*\]?\]?/g, '').trim();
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
      return await axios.post(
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
    } catch (error) {
      lastError = error;
      if (!isRetryableError(error) || attempt === retriesPerModel) {
        throw error;
      }
      const delayMs = 1500 * Math.pow(2, attempt);
      console.warn(`Gemini ${model} retry ${attempt + 1}/${retriesPerModel} after ${delayMs}ms...`);
      await sleep(delayMs);
    }
  }

  throw lastError;
}

/**
 * @param {string} userId      آيدي المتكلم
 * @param {string} userMessage نص الرسالة (المنشن مستبدل بالأسماء)
 * @param {object} opts        { username, mentioned: [{id,name,tone}], replyContext, images }
 */
async function generateResponse(userId, userMessage, opts = {}) {
  const { username, mentioned = [], replyContext, images = [] } = opts;
  const history = getHistory(userId);
  const identityContext = await resolveIdentity(userId);

  let systemText = `${CAT_PERSONA}\n\nالشخص الذي يكلمك الآن:\n${identityContext}`;

  if (mentioned.length) {
    const lines = [];
    for (const m of mentioned) {
      const s = m.id ? await getSentiment(m.id) : 0;
      const mt = moodText(s);
      lines.push(`- ${m.name}: ${m.tone}${mt ? ` (مزاجكِ تجاهه الآن: ${mt})` : ''}`);
    }
    systemText +=
      '\n\nأشخاص مذكورون في الرسالة. هم أعضاء حقيقيون في هذا السيرفر، وليسوا شخصيات من قصص باتمان حتى لو تشابهت الأسماء (فالجوكر هنا صديق في السيرفر وليس عدواً). أنتِ لا تعرفين شيئاً عن حياتهم أو أخبارهم، فلا تخترعي لهم أفعالاً. عبّري فقط عن شعوركِ تجاههم حسب الوصف التالي، وإن سُئلتِ عن أخبارهم فقولي إنكِ لا تتابعينهم وعلّقي بنبرتكِ:\n' +
      lines.join('\n');
  }

  if (replyContext) {
    systemText += `\n\nهو يرد على هذه الرسالة:\n"${replyContext}"`;
  }

  if (images.length) {
    systemText +=
      '\n\nأرفق لكِ الشخص صورة أو أكثر مع رسالته. انظري إليها وعلّقي عليها بنبرتكِ بإيجاز ووضوح، دون وصف كل تفاصيلها. لا تحاولي التعرف على أشخاص حقيقيين من وجوههم. وإن كانت ملصقاً أو ميمز فتفاعلي مع معناها الفكاهي.';
  }

  systemText += `\n\n${MOOD_FORMAT}`;

  const labeledMessage = username ? `${username}: ${userMessage}` : userMessage;

  const contents = [
    ...history.map((h) => ({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }]
    })),
    {
      role: 'user',
      parts: [
        { text: labeledMessage },
        ...images.map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.data } }))
      ]
    }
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
      const delta = extractMood(rawReply);
      const cleaned = cleanReply(rawReply);

      if (!cleaned) {
        console.error(`Gemini (${model}) returned empty reply:`, JSON.stringify(response.data).slice(0, 500));
        continue;
      }

      if (delta !== 0) {
        const newScore = await updateSentiment(userId, delta);
        console.log(`mood ${username || userId}: ${delta > 0 ? '+' : ''}${delta} -> ${newScore}`);
      }

      history.push({ role: 'user', content: labeledMessage + (images.length ? ' [أرفق صورة]' : '') });
      history.push({ role: 'assistant', content: cleaned });

      if (history.length > HISTORY_LIMIT) {
        history.splice(0, history.length - HISTORY_LIMIT);
      }

      return cleaned;
    } catch (error) {
      console.error(`Gemini API Error (${model}):`, error?.response?.data || error.message);
      if (!isRetryableError(error) && error?.response?.status !== 404) {
        break;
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
