// api/rate.js
// ============================================================
// Records a one-click onboarding rating from the KABi email.
// Storage: Upstash Redis via REST (env: KV_REST_API_URL / KV_REST_API_TOKEN).
//
// After recording:
//   - score "easy"      -> simple thank-you page
//   - score "neutral"   -> thank-you + follow-up question form
//   - score "difficult" -> thank-you + follow-up question form
// The follow-up form posts the comment to /api/feedback.
//
// ALSO handles the 2026 experience survey (metric = "experience_2026").
//   The client opens /2026.html?CODE-1 (public/2026.html). Opening the link alone saves nothing,
//   email security systems open every link. The answer is saved when the client presses Confirm.
//   GET  /api/rate?survey=CODE                     -> { ok } is this link valid?
//   POST /api/rate  { code, score, comment }       -> saves the confirmed answer
//   CODE is private to one client. It is created by /api/ratings (admin only).
//   scores: excellent | enhance | unsatisfied
// ============================================================

const KABI_BLUE = '#216AB1';
const KABI_TURQUOISE = '#1EAFD9';
const KABI_TOPAZ = '#0EB3AE';
const KABI_METEORITE = '#3D3185';

const VALID = { easy: 3, neutral: 2, difficult: 1 };

// ---------- 2026 experience survey ----------
const EXP_METRIC = 'experience_2026';
const EXP_VALID = { excellent: 3, enhance: 2, unsatisfied: 1 };

module.exports = async function handler(req, res) {
  if (req.method === 'POST') return saveExperience(req, res);
  if (req.query && req.query.survey) return checkSurvey(req, res);
  if (req.query && req.query.metric === EXP_METRIC) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(410).send(simplePage('This link has changed', 'Please use the buttons in our latest email.'));
  }

  const q = req.query || {};
  const client = q.client;
  const product = q.product || '';
  const metric = q.metric || 'onboarding_effort';
  const score = q.score;
  const token = q.token || '';

  if (!client || !score || !(score in VALID)) {
    res.setHeader('Content-Type', 'text/html');
    return res.status(400).send(simplePage('Invalid link', 'Please use the buttons in the email.'));
  }

  const record = {
    client: client,
    product: product,
    metric: metric,
    score: score,
    value: VALID[score],
    token: token,
    ratedAt: new Date().toISOString()
  };

  try {
    const url = process.env.KV_REST_API_URL;
    const authToken = process.env.KV_REST_API_TOKEN;
    if (url && authToken) {
      const payload = encodeURIComponent(JSON.stringify(record));
      await fetch(url + '/set/rating:' + client + ':' + metric + '/' + payload, {
        headers: { Authorization: 'Bearer ' + authToken }
      });
      await fetch(url + '/lpush/ratings:log/' + payload, {
        headers: { Authorization: 'Bearer ' + authToken }
      });
    } else {
      console.error('Upstash env vars not set');
    }
  } catch (err) {
    console.error('Redis write failed:', err.message);
  }

  res.setHeader('Content-Type', 'text/html');

  // Easy -> simple thank-you. Neutral/Difficult -> follow-up form.
  if (score === 'easy') {
    return res.status(200).send(simplePage('Thank you!', 'Your onboarding feedback has been recorded.'));
  } else {
    return res.status(200).send(followUpPage(client, product, score, token));
  }
};

// ---------- simple thank-you page ----------
function simplePage(title, body) {
  return shell(
    '<div class="tick">&#10003;</div>' +
    '<h1>' + title + '</h1>' +
    '<p>' + body + '</p>'
  );
}

// ---------- thank-you + follow-up question ----------
function followUpPage(client, product, score, token) {
  // Hidden fields carry context so the comment is saved against the right client.
  var inner =
    '<div class="tick">&#10003;</div>' +
    '<div id="ask">' +
      '<h1>Thank you!</h1>' +
      '<p>Your rating has been recorded. Could you tell us what would have made onboarding smoother?</p>' +
      '<form id="fbform" onsubmit="return submitFb(event)">' +
        '<textarea id="comment" rows="4" placeholder="Your feedback (optional)" ' +
          'style="width:100%;box-sizing:border-box;border:1.5px solid #d5dde5;border-radius:10px;padding:12px;font-size:14px;font-family:Arial,sans-serif;resize:vertical;"></textarea>' +
        '<button type="submit" class="btn" style="margin-top:14px;border:none;cursor:pointer;">Send feedback</button>' +
      '</form>' +
    '</div>' +
    '<div id="done" style="display:none;">' +
      '<h1>Thank you!</h1>' +
      '<p>Your feedback has been received.</p>' +
    '</div>' +
    '<script>' +
      'function submitFb(e){e.preventDefault();' +
        'var c=document.getElementById("comment").value;' +
        'var body={client:' + JSON.stringify(client) + ',product:' + JSON.stringify(product) +
                  ',score:' + JSON.stringify(score) + ',token:' + JSON.stringify(token) + ',comment:c};' +
        'fetch("/api/feedback",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})' +
          '.then(function(){document.getElementById("ask").style.display="none";' +
            'document.getElementById("done").style.display="block";})' +
          '.catch(function(){document.getElementById("ask").style.display="none";' +
            'document.getElementById("done").style.display="block";});' +
        'return false;}' +
    '</script>';
  return shell(inner);
}

// ---------- shared page shell ----------
function shell(innerHtml) {
  return '<!DOCTYPE html>'
    + '<html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>KABi</title><style>'
    + 'body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#f4f6f8;'
    + 'display:flex;align-items:center;justify-content:center;min-height:100vh;}'
    + '.card{background:#fff;max-width:460px;width:90%;border-radius:14px;overflow:hidden;'
    + 'box-shadow:0 6px 24px rgba(0,0,0,.08);}'
    + '.head{background:#ffffff;padding:26px 24px;text-align:center;border-bottom:2px solid ' + KABI_TURQUOISE + ';}'
    + '.body{padding:30px 28px;text-align:center;}'
    + '.tick{width:60px;height:60px;border-radius:50%;background:' + KABI_TOPAZ + ';'
    + 'margin:0 auto 16px;display:flex;align-items:center;justify-content:center;'
    + 'color:#fff;font-size:32px;}'
    + 'h1{color:' + KABI_BLUE + ';font-size:22px;margin:0 0 8px;}'
    + 'p{color:#333;font-size:15px;line-height:1.6;margin:0 0 18px;}'
    + '.foot{background:' + KABI_METEORITE + ';color:#fff;font-size:12px;text-align:center;padding:14px;}'
    + '.btn{display:inline-block;background:' + KABI_TURQUOISE + ';color:#fff;text-decoration:none;'
    + 'font-weight:bold;padding:12px 26px;border-radius:8px;font-size:14px;}'
    + '</style></head><body>'
    + '<div class="card"><div class="head"><img src="https://feedback-sessions.vercel.app/KABi_Logo.png" alt="KABi" width="120" style="width:120px;height:auto;display:block;margin:0 auto;"></div>'
    + '<div class="body">' + innerHtml + '</div>'
    + '<div class="foot">KABi &bull; Continuously improving your experience</div>'
    + '</div></body></html>';
}

// ============================================================
// 2026 experience survey
// ============================================================
function one(v) { return String((Array.isArray(v) ? v[0] : v) || '').trim(); }

async function redis(path, commands) {
  var url = process.env.KV_REST_API_URL;
  var authToken = process.env.KV_REST_API_TOKEN;
  if (!url || !authToken) throw new Error('storage not configured');
  var r = await fetch(url + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands)
  });
  var out = await r.json();
  if (!r.ok || !Array.isArray(out) || out.some(function (x) { return x.error; })) throw new Error('storage error');
  return out;
}

// Which client does this private code belong to? ('' = unknown code)
async function clientForCode(code) {
  code = one(code).toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(code)) return '';
  var out = await redis('/pipeline', [['HGET', 'exp26:codes', code]]);
  return out[0].result || '';
}

async function checkSurvey(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    return res.status(200).json({ ok: !!(await clientForCode(req.query.survey)) });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'try again' });
  }
}

async function saveExperience(req, res) {
  try {
    var body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    body = body || {};
    var score = one(body.score);
    if (!Object.prototype.hasOwnProperty.call(EXP_VALID, score)) {
      return res.status(400).json({ ok: false, error: 'invalid answer' });
    }
    // Only an answer that a person confirmed is saved. A written reason also counts as confirmed.
    if (body.confirmed !== true && !one(body.comment)) return res.status(409).json({ ok: false, error: 'not confirmed' });
    var client = await clientForCode(body.code);
    if (!client) return res.status(403).json({ ok: false, error: 'invalid link' });

    // Opening the same link again must not hide a reason the client already wrote.
    if (!one(body.comment)) {
      var before = (await redis('/pipeline', [['GET', 'rating:' + client + ':' + EXP_METRIC]]))[0].result;
      try { before = JSON.parse(before); } catch (e) { before = null; }
      if (before && before.score === score && before.confirmed && !before.editedAt) return res.status(200).json({ ok: true });
    }

    // Same time on both records, so /api/ratings keeps them together.
    var now = new Date().toISOString();
    var product = '';
    var comment = one(body.comment).slice(0, 2000);
    var rating = JSON.stringify({
      client: client, product: product, metric: EXP_METRIC, score: score,
      value: EXP_VALID[score], token: client, ratedAt: now, confirmed: true
    });
    var commands = [
      ['SET', 'rating:' + client + ':' + EXP_METRIC, rating],
      ['LPUSH', 'ratings:log', rating]
    ];
    if (comment) {
      var note = JSON.stringify({
        client: client, product: product, metric: EXP_METRIC, score: score,
        token: client, comment: comment, at: now
      });
      commands.push(['SET', 'comment:' + client + ':' + EXP_METRIC, note]);
      commands.push(['LPUSH', 'comments:log', note]);
    }
    await redis('/multi-exec', commands);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Experience save failed:', err.message);
    return res.status(500).json({ ok: false, error: 'not saved' });
  }
}
