const axios = require('axios');
const { CAT_PERSONA } = require('./persona');
const config = require('./config');
const { getSentiment } = require('./db');

const conversationHistory = new Map();
const HISTORY_LIMIT = 20;

function getModel() {
  return (process.env.GROQ_MODEL || config.GROQ_MODEL || 'llama-3.3-70b-versatile').trim();
}

function getHistory(userId) {
  if (!conversationHistory.has(userId)) conversationHistory.set(userId, []);
  return conversationHistory.get(userId);
}

// وصف الشخص اللي يكلمها الآن (الاسم + الوصف + حالة العلاقة)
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

  // حد أمان فقط، الطول الأساسي يتحدد من البرومبت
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
 * @param {object} opts
 *   username     اسم المتكلم للعرض
 *   mentioned    [{name, tone}] أعضاء معروفون مذكورون في الرسالة
 *   replyContext نص الرسالة التي يرد عليها المتكلم (إن وجدت)
 */
async function generateResponse(userId, userMessage, opts = {}) {
  const { username, mentioned = [], replyContext } = opts;
  const history = getHistory(userId);
  const identityContext = await resolveIdentity(userId);

  let systemContent = `${CAT_PERSONA}\n\nالشخص الذي يكلمك الآن:\n${identityContext}`;

  if (mentioned.length) {
    systemContent +=
      '\n\nأشخاص مذكورون في الرسالة. هم أعضاء حقيقيون في هذا السيرفر، وليسوا شخصيات من قصص باتمان حتى لو تشابهت الأسماء (فالجوكر هنا صديق في السيرفر وليس عدواً). أنتِ لا تعرفين شيئاً عن حياتهم أو أخبارهم، فلا تخترعي لهم أفعالاً. عبّري فقط عن شعوركِ تجاههم حسب الوصف التالي، وإن سُئلتِ عن أخبارهم فقولي إنكِ لا تتابعينهم وعلّقي بنبرتكِ:\n' +
      mentioned.map((m) => `- ${m.name}: ${m.tone}`).join('\n');
  }

  if (replyContext) {
    systemContent += `\n\nهو يرد على هذه الرسالة:\n"${replyContext}"`;
  }

  const labeledMessage = username ? `${username}: ${userMessage}` : userMessage;

  const messages = [
    { role: 'system', content: systemContent },
    ...history,
    { role: 'user', content: labeledMessage }
  ];

  try {
    const response = await axios.post(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        model: getModel(),
        messages,
        temperature: 0.8,
        max_tokens: 250
      },
      {
        headers: {
          Authorization: `Bearer ${config.GROQ_API_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const rawReply = response.data.choices[0].message.content;
    const cleaned = cleanReply(rawReply);

    history.push({ role: 'user', content: labeledMessage });
    history.push({ role: 'assistant', content: cleaned });

    if (history.length > HISTORY_LIMIT) {
      history.splice(0, history.length - HISTORY_LIMIT);
    }

    return cleaned;
  } catch (error) {
    console.error('Groq API Error:', error?.response?.data || error.message);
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
