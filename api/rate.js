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
// ALSO handles the 2026 experience survey (metric = "experience_2026"):
//   GET  /api/rate?metric=experience_2026&client=SNB&score=excellent
//        -> shows a page with that choice selected. SAVES NOTHING, because
//           email security scanners open links automatically.
//   POST /api/rate  { metric, client, product, score, comment }
//        -> saves the rating (and the comment, if any) when the client presses Send.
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
  if (req.query && req.query.metric === EXP_METRIC) return showExperience(req, res);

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

// JSON that is safe to place inside a <script> tag
function safeJson(v) {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

async function saveExperience(req, res) {
  try {
    var body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    body = body || {};
    var client = one(body.client).slice(0, 200);
    var score = one(body.score);
    if (body.metric !== EXP_METRIC || !client || !Object.prototype.hasOwnProperty.call(EXP_VALID, score)) {
      return res.status(400).json({ ok: false, error: 'invalid answer' });
    }
    var url = process.env.KV_REST_API_URL;
    var authToken = process.env.KV_REST_API_TOKEN;
    if (!url || !authToken) return res.status(500).json({ ok: false, error: 'storage not configured' });

    // Same time on both records, so /api/ratings keeps them together.
    var now = new Date().toISOString();
    var product = one(body.product).slice(0, 100);
    var comment = one(body.comment).slice(0, 2000);
    var rating = JSON.stringify({
      client: client, product: product, metric: EXP_METRIC, score: score,
      value: EXP_VALID[score], token: client, ratedAt: now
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
    var r = await fetch(url + '/multi-exec', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands)
    });
    var out = await r.json();
    if (!r.ok || !Array.isArray(out) || out.some(function (x) { return x.error; })) throw new Error('storage refused the answer');
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Experience save failed:', err.message);
    return res.status(500).json({ ok: false, error: 'not saved' });
  }
}

function showExperience(req, res) {
  var client = one(req.query.client).slice(0, 200);
  var score = one(req.query.score);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (!client) return res.status(400).send(simplePage('Invalid link', 'Please use the buttons in the email.'));
  if (!Object.prototype.hasOwnProperty.call(EXP_VALID, score)) score = '';
  return res.status(200).send(experiencePage(client, one(req.query.product).slice(0, 100), score));
}

function experiencePage(client, product, score) {
  var opts = [
    ['excellent', 'Excellent', 'ممتازة', '#216AB1', '#DCEAF7'],
    ['enhance', 'Needs enhancement', 'تحتاج إلى تحسين', '#1A6866', '#D6F1EF'],
    ['unsatisfied', 'Not satisfied', 'غير راضٍ', '#3D3185', '#E6E1F3']
  ].map(function (o) {
    return '<label class="opt" style="color:' + o[3] + ';background:' + o[4] + '">'
      + '<input type="radio" name="score" value="' + o[0] + '"' + (o[0] === score ? ' checked' : '') + '>'
      + '<span>' + o[1] + '</span><img src="/exp26_' + o[0] + '.png" alt="" width="52" height="52">'
      + '<span lang="ar" dir="rtl">' + o[2] + '</span></label>';
  }).join('');
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">'
    + '<title>KABi | 2026 experience</title><style>'
    + '*{box-sizing:border-box}body{margin:0;background:#fff;color:#000;font-family:Poppins,Tahoma,Arial,sans-serif;font-size:16px;line-height:1.6}'
    + 'main{max-width:560px;margin:0 auto;padding:16px}.hero{display:block;width:100%;height:auto;border-radius:22px}'
    + 'h1{color:#3D3185;font-size:20px;line-height:1.5;text-align:center;margin:24px 0 18px}'
    + 'fieldset{border:0;margin:0;padding:0}legend{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}'
    + '.opt{display:grid;grid-template-columns:minmax(0,1fr) 52px minmax(0,1fr);align-items:center;gap:8px;text-align:center;font-weight:bold;'
    + 'border:3px solid transparent;border-radius:42px;padding:8px 14px;margin-bottom:10px;cursor:pointer;line-height:1.35}'
    + '.opt img{display:block}.opt input{position:absolute;opacity:0}.opt:has(:checked){border-color:currentColor}.opt:has(:focus-visible){outline:3px solid #1EAFD9;outline-offset:2px}'
    + '#more{margin-top:18px}#more label{display:flex;justify-content:space-between;flex-wrap:wrap;gap:0 16px;font-weight:bold;margin-bottom:8px}'
    + 'textarea{display:block;width:100%;min-height:120px;border:2px solid #9FB4C9;border-radius:16px;padding:12px 14px;font:inherit;resize:vertical}'
    + 'button{display:block;width:100%;min-height:52px;margin-top:18px;border:0;border-radius:26px;background:#216AB1;color:#fff;font:bold 17px Poppins,Tahoma,Arial,sans-serif;cursor:pointer}'
    + 'button:disabled{opacity:.5;cursor:default}#err{color:#A3182B;text-align:center;font-weight:bold}#done{text-align:center;padding:24px 0}[hidden]{display:none!important}'
    + '</style></head><body><main><img class="hero" src="/exp26_header.jpg" alt="KABi, from 2026 to 2027">'
    + '<form id="f"><h1><span lang="ar" dir="rtl">قيّموا تجربتكم معنا في 2026</span><br>Rate your 2026 experience</h1>'
    + '<fieldset><legend>Rating</legend>' + opts + '</fieldset>'
    + '<div id="more" hidden><label for="c"><span>What should we improve?</span><span lang="ar" dir="rtl">ما الذي ينبغي أن نحسّنه؟</span></label>'
    + '<textarea id="c" dir="auto" maxlength="2000"></textarea></div>'
    + '<button id="b" type="submit">Send | إرسال</button>'
    + '<p id="err" role="alert" hidden>Your answer was not saved. Please try again.<br><span lang="ar" dir="rtl">لم يتم حفظ إجابتكم. يرجى المحاولة مرة أخرى.</span></p></form>'
    + '<div id="done" role="status" hidden><h1><span lang="ar" dir="rtl">شكرًا لكم، وصلتنا إجابتكم</span><br>Thank you, we received your answer</h1></div>'
    + '<noscript><p>Please reply to our email with your answer.</p></noscript></main><script>'
    + 'var info=' + safeJson({ client: client, product: product, metric: EXP_METRIC }) + ';'
    + 'var f=document.getElementById("f"),b=document.getElementById("b"),c=document.getElementById("c"),err=document.getElementById("err");'
    + 'function pick(){var x=f.querySelector("input:checked");return x?x.value:""}'
    + 'function show(){var p=pick();b.disabled=!p;document.getElementById("more").hidden=!p||p==="excellent"}'
    + 'f.addEventListener("change",show);show();'
    + 'f.addEventListener("submit",function(e){e.preventDefault();var p=pick();if(!p)return;b.disabled=true;err.hidden=true;'
    + 'fetch("/api/rate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({client:info.client,product:info.product,metric:info.metric,score:p,comment:p==="excellent"?"":c.value})})'
    + '.then(function(r){return r.json()}).then(function(d){if(!d.ok)throw 0;f.hidden=true;var o=document.getElementById("done");o.hidden=false;o.scrollIntoView({block:"nearest"})})'
    + '.catch(function(){err.hidden=false;b.disabled=false})});'
    + '</script></body></html>';
}
