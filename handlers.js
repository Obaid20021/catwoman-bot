const { generateResponse } = require('./gemini');
const config = require('./config');

// الأسماء اللي ترد عليها لما تنكتب في الرسالة (أضف أو احذف حسب رغبتك)
const BOT_NAMES = ['سيلينا', 'سلينا', 'كات', 'كات وومن', 'كاتومن', 'catwoman', 'selina'];

console.log('handlers v2 loaded');

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// الكلمات اللي تدل على العضو: الاسم الكامل + آخر كلمة + aliases (اختياري في config)
function memberKeys(m) {
  const keys = new Set([m.name]);
  const last = m.name.split(' ').pop();
  if (last && last.length >= 3) keys.add(last);
  (m.aliases || []).forEach((a) => keys.add(a));
  return [...keys]
    .map((k) => k.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
}

// يطابق الكلمة كاملة مع السماح ببادئة حرف واحد مثل "و" أو "ل" أو "ال"
function containsKey(text, key) {
  const re = new RegExp(
    `(^|[^\\p{L}\\p{N}])(?:[وفبلك]|لل|ال)?${escapeRegex(key)}(?![\\p{L}\\p{N}])`,
    'ui'
  );
  return re.test(text);
}

// يستبدل المنشن بالأسماء، ويكتشف الأعضاء المعروفين المذكورين
function findMentioned(message, text) {
  const found = new Map();
  const authorId = message.author.id;

  for (const [id, user] of message.mentions.users) {
    if (id === message.client.user.id) continue;
    const m = config.KNOWN_MEMBERS?.[id];
    const name = m?.name || user.displayName || user.username;
    text = text.replaceAll(`<@${id}>`, name).replaceAll(`<@!${id}>`, name);
    if (m && id !== authorId) found.set(id, { id, ...m });
  }

  for (const [id, m] of Object.entries(config.KNOWN_MEMBERS || {})) {
    if (id === authorId || found.has(id)) continue;
    if (memberKeys(m).some((k) => containsKey(text, k))) {
      found.set(id, { id, ...m });
    }
  }

  return { text, mentioned: [...found.values()] };
}

// يحوّل اسم العضو في رد البوت إلى منشن حقيقي (مرة واحدة لكل عضو، مع مراعاة الـ و/ال)
function addMentions(reply, mentioned) {
  let out = reply || '';
  const ids = [];

  for (const m of mentioned) {
    if (!m?.id) continue;
    let replaced = false;

    for (const key of memberKeys(m)) {
      const re = new RegExp(
        `(^|[^\\p{L}\\p{N}])(?:[وفبلك]|لل|ال)?${escapeRegex(key)}(?![\\p{L}\\p{N}])`,
        'ui'
      );
      if (re.test(out)) {
        out = out.replace(re, (_, prefix) => `${prefix}<@${m.id}>`);
        ids.push(m.id);
        replaced = true;
        break;
      }
    }

    // إذا تكلم البوت عن العضو بدون كتابة اسمه المطابق، أضف منشنه في النهاية
    if (!replaced) {
      out = `${out.trim()} <@${m.id}>`.trim();
      ids.push(m.id);
    }
  }

  return { out, ids: [...new Set(ids)] };
}

async function getReplyContext(message) {
  if (!message.reference?.messageId) return null;
  try {
    const ref = await message.fetchReference();
    const who =
      ref.author.id === message.client.user.id
        ? 'سيلينا'
        : ref.member?.displayName || ref.author.username;
    const content = ref.content?.trim();
    return content ? `${who}: ${content}`.slice(0, 400) : null;
  } catch {
    return null;
  }
}

async function handleMessage(message) {
  if (message.author.bot) return;

  const isMentioned = message.mentions.has(message.client.user);
  const isDM = !message.guild;
  const calledByName = BOT_NAMES.some((n) => containsKey(message.content, n));

  if (!isMentioned && !isDM && !calledByName) return;

  try {
    await message.channel.sendTyping();

    let userMessage = message.content
      .replace(new RegExp(`<@!?${message.client.user.id}>`, 'g'), '')
      .trim();

    if (!userMessage) {
      userMessage = '(ناداكِ دون أن يكتب شيئاً)';
    }

    const { text, mentioned } = findMentioned(message, userMessage);
    const replyContext = await getReplyContext(message);
    const username = message.member?.displayName || message.author.username;

    const reply = await generateResponse(message.author.id, text, {
      username,
      mentioned,
      replyContext
    });

    const { out, ids } = addMentions(reply || '...', mentioned);

    await message.reply({
      content: ('\u200F' + out).slice(0, 1990),
      allowedMentions: { users: ids, repliedUser: false }
    });
  } catch (error) {
    console.error('Error handling message:', error);
  }
}

module.exports = {
  handleMessage
};
