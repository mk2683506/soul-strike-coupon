const fs = require('fs');
const FormData = require('form-data');
const formidable = require('formidable');
const sharp = require('sharp');

module.exports.config = {
  api: {
    bodyParser: false
  }
};

function parseForm(req) {
  const form = formidable({ multiples: false, keepExtensions: true, maxFileSize: 15 * 1024 * 1024 });
  return new Promise((resolve, reject) => {
    form.parse(req, (err, fields, files) => {
      if (err) return reject(err);
      resolve({ fields, files });
    });
  });
}

function getField(fields, key) {
  const value = fields[key];
  if (Array.isArray(value)) return value[0];
  return value;
}

function formatMMDD(dateString) {
  const d = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dateString;
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}/${dd}`;
}

function detectTheme(text = '') {
  const t = String(text).toLowerCase();
  if (/(graffiti|spray|street|urban|paint|punk|tag)/.test(t)) return 'urban';
  if (/(aviator|pilot|airship|plane|sky|cloud|wing|goggle|telescope|flight)/.test(t)) return 'aviator';
  if (/(magic|mage|wizard|fairy|dragon|elf|fantasy|spell|ethereal)/.test(t)) return 'fantasy';
  if (/(cyber|mech|robot|android|neon|tech|future|sci|space|laser)/.test(t)) return 'scifi';
  if (/(chibi|cute|kawaii|bunny|cat|soft|pastel|toy|plush)/.test(t)) return 'cute';
  return 'general';
}

function themeBackground(theme) {
  return {
    urban: 'urban street-art background with graffiti textures, paint energy, neon accent splashes, edgy gaming vibe',
    aviator: 'bright sky-and-cloud adventure background with subtle air trails, horizon glow, whimsical aviation mood',
    fantasy: 'magical fantasy background with ethereal light, sparkles, arcane atmosphere, premium RPG feeling',
    scifi: 'futuristic sci-fi background with neon tech panels, digital glow, sleek cyber energy, premium game promo style',
    cute: 'bright playful background with cheerful pastel color balance, soft clouds, cute shapes, polished game event feel',
    general: 'dynamic premium gaming background with vibrant gradients, atmospheric glow, polished promotional composition'
  }[theme] || 'dynamic premium gaming background with vibrant gradients and polished promotional composition';
}

function getPacificExpiry(dateString) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  if (!year || !month || !day) {
    return { mmdd: formatMMDD(dateString), time: '07:59', zone: 'PDT' };
  }

  // 23:59 KST corresponds to 14:59 UTC on the same nominal date.
  const utcDate = new Date(Date.UTC(year, month - 1, day, 14, 59, 0));
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short'
  });
  const values = Object.fromEntries(
    formatter
      .formatToParts(utcDate)
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, part.value])
  );

  return {
    mmdd: `${values.month}/${values.day}`,
    time: `${values.hour}:${values.minute}`,
    zone: values.timeZoneName
  };
}

function buildPrompt({ language, mmdd, code, theme, pacificExpiry }) {
  const common = `Create a premium Soul Strike coupon promotional image. Output must be exactly 1080x1350 pixels, 4:5 composition. Use the provided character image as the main focal point and preserve the character exactly as shown with strong identity consistency. Use ${themeBackground(theme)}. Keep the layout clean, modern, vibrant, mobile-optimized, with strong text readability and professional game-event quality.`;

  if (language === 'kr') {
    return `${common} Korean text only. Main title: "커뮤니티 주간쿠폰". Subtitle: "매주 만나는 새로운 보상". Coupon code must appear prominently: "${code}". Expiration text: "유효기간 ${mmdd} 23:59 (KST)". Ensure the character is dominant, the typography is crisp, and the background matches the character theme.`;
  }

  return `${common} English text only. Main title: "WEEKLY COUPON". Subtitle: "New Rewards Every Week". Coupon code must appear prominently: "${code}". Expiration text: "Valid Until ${pacificExpiry.mmdd} ${pacificExpiry.time} (${pacificExpiry.zone})". Ensure the character is dominant, the typography is crisp, and the background matches the character theme.`;
}

async function toBufferFromUrl(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Character image URL could not be downloaded. Use upload if the source blocks remote access.');
  }
  const arr = await response.arrayBuffer();
  return Buffer.from(arr);
}

async function normalizeImage(buffer) {
  return sharp(buffer).png().toBuffer();
}

async function ensure1080x1350(buffer) {
  return sharp(buffer)
    .resize(1080, 1350, { fit: 'cover', position: 'center' })
    .png()
    .toBuffer();
}

async function generateWithOpenAI({ prompt, imageBuffer }) {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is missing in Vercel environment variables.');
  }

  const form = new FormData();
  form.append('model', process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2');
  form.append('prompt', prompt);
  form.append('size', '1536x1024');
  form.append('quality', 'high');
  form.append('image', imageBuffer, { filename: 'character.png', contentType: 'image/png' });

  const response = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      ...form.getHeaders()
    },
    body: form
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error?.message || 'OpenAI image generation failed.');
  }

  const b64 = data?.data?.[0]?.b64_json;
  const url = data?.data?.[0]?.url;

  if (b64) return Buffer.from(b64, 'base64');
  if (url) {
    const imageResponse = await fetch(url);
    const arr = await imageResponse.arrayBuffer();
    return Buffer.from(arr);
  }

  throw new Error('No image payload returned from the image model.');
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { fields, files } = await parseForm(req);
    const couponCode = String(getField(fields, 'couponCode') || '').trim().toUpperCase();
    const expirationDate = String(getField(fields, 'expirationDate') || '').trim();
    const characterImageUrl = String(getField(fields, 'characterImageUrl') || '').trim();

    if (!couponCode || !expirationDate) {
      return res.status(400).json({ error: 'couponCode and expirationDate are required.' });
    }

    const rawFile = files.characterFile;
    const fileEntry = Array.isArray(rawFile) ? rawFile[0] : rawFile;

    let inputBuffer;
    let sourceName = '';

    if (fileEntry && fileEntry.filepath) {
      inputBuffer = await fs.promises.readFile(fileEntry.filepath);
      sourceName = fileEntry.originalFilename || 'uploaded_character';
    } else if (characterImageUrl) {
      inputBuffer = await toBufferFromUrl(characterImageUrl);
      sourceName = characterImageUrl.split('/').pop() || 'url_character';
    } else {
      return res.status(400).json({ error: 'Character image upload or URL is required.' });
    }

    const mmdd = formatMMDD(expirationDate);
    const pacificExpiry = getPacificExpiry(expirationDate);
    const theme = detectTheme(`${characterImageUrl} ${sourceName}`);
    const preparedImage = await normalizeImage(inputBuffer);

    const krPrompt = buildPrompt({ language: 'kr', mmdd, code: couponCode, theme, pacificExpiry });
    const enPrompt = buildPrompt({ language: 'en', mmdd, code: couponCode, theme, pacificExpiry });

    const [krRaw, enRaw] = await Promise.all([
      generateWithOpenAI({ prompt: krPrompt, imageBuffer: preparedImage }),
      generateWithOpenAI({ prompt: enPrompt, imageBuffer: preparedImage })
    ]);

    const [krFinal, enFinal] = await Promise.all([
      ensure1080x1350(krRaw),
      ensure1080x1350(enRaw)
    ]);

    return res.status(200).json({
      success: true,
      model: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2',
      theme,
      korean: {
        filename: `weekly-coupon-kr-${couponCode}.png`,
        mimeType: 'image/png',
        base64: krFinal.toString('base64'),
        expirationPreview: `유효기간 ${mmdd} 23:59 (KST)`
      },
      english: {
        filename: `weekly-coupon-en-${couponCode}.png`,
        mimeType: 'image/png',
        base64: enFinal.toString('base64'),
        expirationPreview: `Valid Until ${pacificExpiry.mmdd} ${pacificExpiry.time} (${pacificExpiry.zone})`
      }
    });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Unknown generation error.' });
  }
};