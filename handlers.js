const { generateResponse } = require('./gemini');
const config = require('./config');
const { gatherMedia } = require('./media');

// الأسماء اللي ترد عليها لما تنكتب في الرسالة (أضف أو احذف حسب رغبتك)
const BOT_NAMES = ['سيلينا', 'سلينا', 'كات', 'كات وومن', 'كاتومن', 'catwoman', 'selina'];

console.log('handlers v4 loaded');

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

// يطابق الكلمة كاملة مع السماح ببادئة مثل "و" أو "ل" أو "ال"
function keyRegex(key) {
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])((?:[وفبلك]|لل|ال)?)${escapeRegex(key)}(?![\\p{L}\\p{N}])`,
    'ui'
  );
}

function containsKey(text, key) {
  return keyRegex(key).test(text);
}

// الإيموجي المخصص <:name:id> يتحول إلى :name: ليفهمه الموديل
function simplifyEmojis(text) {
  return text.replace(/<a?:(\w+):\d+>/g, ':$1:');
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

// يحوّل اسم العضو في رد البوت إلى منشن حقيقي (مرة واحدة لكل عضو)
function addMentions(reply, mentioned) {
  let out = reply || '';
  const ids = [];

  for (const m of mentioned) {
    if (!m?.id) continue;
    let replaced = false;

    for (const key of memberKeys(m)) {
      const re = keyRegex(key);
      if (re.test(out)) {
        out = out.replace(re, (_, before, prefix) => {
          // نحتفظ بحرف العطف أو الجر (و، ف، ب، ك، ل) ونحذف "ال" و"لل"
          const keep = ['و', 'ف', 'ب', 'ك', 'ل'].includes(prefix) ? prefix : '';
          return `${before}${keep}<@${m.id}>`;
        });
        ids.push(m.id);
        replaced = true;
        break;
      }
    }

    // إذا تكلمت عن العضو بدون كتابة اسمه المطابق، نضيف منشنه في النهاية
    if (!replaced) {
      out = `${out.trim()} <@${m.id}>`.trim();
      ids.push(m.id);
    }
  }

  return { out, ids: [...new Set(ids)] };
}

// الرسالة التي يرد عليها المتكلم (نصها + الرسالة نفسها لقراءة صورها)
async function getReplyInfo(message) {
  if (!message.reference?.messageId) return null;
  try {
    const ref = await message.fetchReference();
    const who =
      ref.author.id === message.client.user.id
        ? 'سيلينا'
        : ref.member?.displayName || ref.author.username;
    let content = simplifyEmojis(ref.content || '').trim();
    if (!content && (ref.attachments?.size || ref.stickers?.size)) content = '[صورة أو ملصق]';
    return { ref, text: content ? `${who}: ${content}`.slice(0, 400) : null };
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

    const replyInfo = await getReplyInfo(message);
    const media = await gatherMedia(message, replyInfo?.ref);

    let userMessage = simplifyEmojis(
      message.content.replace(new RegExp(`<@!?${message.client.user.id}>`, 'g'), '')
    ).trim();

    if (media.notes.length) {
      userMessage = `${userMessage} ${media.notes.join(' ')}`.trim();
    }

    if (!userMessage) {
      userMessage = media.images.length
        ? '(أرسل لكِ هذه الصورة)'
        : '(ناداكِ دون أن يكتب شيئاً)';
    }

    const { text, mentioned } = findMentioned(message, userMessage);
    const username = message.member?.displayName || message.author.username;

    const reply = await generateResponse(message.author.id, text, {
      username,
      mentioned,
      replyContext: replyInfo?.text || null,
      images: media.images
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
