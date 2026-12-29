// api/ratings.js
// ============================================================
// Reads ratings + comments from Upstash, deduped per client+metric.
// Splits by metric so the dashboard can show onboarding AND NPS.
//
// GET /api/ratings ->
//   {
//     ok, 
//     ratings:   [...],                      // onboarding only (back-compat)
//     comments:  { client: {...} },          // onboarding comments (back-compat)
//     nps:       [...],                       // NPS ratings
//     npsComments: { client: {...} },         // NPS comments
//     experience: [...],                      // 2026 experience survey
//     experienceComments: { client: {...} },
//     all:       [...]                        // every rating, any metric
//   }
//
// *** ADMIN-ONLY: every request must carry the admin password. ***
// ============================================================

var auth = require('./_auth');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-admin-password');
  if (req.method === 'OPTIONS') return res.status(200).end();

  // --- admin gate: nothing below runs without the correct password ---
  if (!auth.check(req, res)) return;

  const url = process.env.KV_REST_API_URL;
  const authToken = process.env.KV_REST_API_TOKEN;
  if (!url || !authToken) return res.status(500).json({ ok: false, error: 'KV env vars not set' });

  // ---- 2026 experience survey (admin only) ----
  // POST { action: 'survey_link',   client }                 -> { ok, code }. One client keeps one code.
  // POST { action: 'survey_edit',   client, score, comment } -> corrects that client's answer
  // POST { action: 'survey_delete', client }                 -> deletes that client's answer
  // Edit and delete only touch metric "experience_2026", never onboarding or NPS.
  if (req.method === 'POST') {
    try {
      var body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
      body = body || {};
      var who = String(body.client || '').trim().slice(0, 200);
      var action = body.action;
      if (['survey_link', 'survey_edit', 'survey_delete'].indexOf(action) < 0 || !who) return res.status(400).json({ ok: false, error: 'missing client' });
      var send = async function (commands, together) {
        var r = await fetch(url + (together ? '/multi-exec' : '/pipeline'), {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + authToken, 'Content-Type': 'application/json' },
          body: JSON.stringify(commands)
        });
        var out = await r.json();
        if (!r.ok || !Array.isArray(out) || out.some(function (x) { return x.error; })) throw new Error('storage error');
        return out;
      };

      if (action !== 'survey_link') {
        var METRIC = 'experience_2026';
        var values = { excellent: 3, enhance: 2, unsatisfied: 1 };
        if (action === 'survey_edit' && !Object.prototype.hasOwnProperty.call(values, body.score)) {
          return res.status(400).json({ ok: false, error: 'invalid rating' });
        }
        var logs = await send([['LRANGE', 'ratings:log', 0, -1], ['LRANGE', 'comments:log', 0, -1]]);
        var mine = function (raw) {
          try { var x = JSON.parse(raw); return x.client === who && x.metric === METRIC; } catch (e) { return false; }
        };
        var oldRatings = logs[0].result.filter(mine);
        var oldComments = logs[1].result.filter(mine);
        if (!oldRatings.length) return res.status(404).json({ ok: false, error: 'answer not found' });

        var changes = [];
        // Delete removes everything. Edit only replaces an earlier correction, so the client's own answers stay in the history.
        oldRatings.forEach(function (raw) {
          if (action === 'survey_delete' || JSON.parse(raw).editedAt) changes.push(['LREM', 'ratings:log', 0, raw]);
        });
        if (action === 'survey_delete') oldComments.forEach(function (raw) { changes.push(['LREM', 'comments:log', 0, raw]); });
        var ratingKey = 'rating:' + who + ':' + METRIC;
        var commentKey = 'comment:' + who + ':' + METRIC;
        if (action === 'survey_delete') changes.push(['DEL', ratingKey], ['DEL', commentKey]);

        if (action === 'survey_edit') {
          // Newest answer that a person gave. Without one, this is a first answer entered by the team.
          var written = {};
          oldComments.forEach(function (raw) { written[JSON.parse(raw).at] = true; });
          var real = oldRatings.map(function (raw) { return JSON.parse(raw); })
            .filter(function (x) { return x.confirmed || x.editedAt || written[x.ratedAt]; })[0];
          var record = real || JSON.parse(oldRatings[0]);
          if (!real) { record.originalScore = ''; record.enteredByTeam = true; record.ratedAt = new Date().toISOString(); }
          // Keep what the client really chose, so a correction is never mistaken for their own answer.
          if (!record.originalScore && !record.enteredByTeam) record.originalScore = record.score;
          record.score = body.score;
          record.value = values[body.score];
          record.editedAt = new Date().toISOString();
          record.comment = String(body.comment || '').trim().slice(0, 2000);
          var newRating = JSON.stringify(record);
          changes.push(['SET', ratingKey, newRating], ['LPUSH', 'ratings:log', newRating]);
        }
        await send(changes, true); // all of it, or none of it
        return res.status(200).json({ ok: true });
      }

      var letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      var fresh = '';
      while (fresh.length < 10) fresh += letters[require('crypto').randomInt(letters.length)];
      // Keeps the existing code if this client already has one.
      var code = (await send([['HSETNX', 'exp26:clients', who, fresh], ['HGET', 'exp26:clients', who]]))[1].result;
      await send([['HSET', 'exp26:codes', code, who]]);
      return res.status(200).json({ ok: true, code: code });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  }

  try {
    // ---- ratings log ----
    const rResp = await fetch(url + '/lrange/ratings:log/0/-1', { headers: { Authorization: 'Bearer ' + authToken } });
    const rData = await rResp.json();
    const rRaw = (rData && rData.result) ? rData.result : [];

    const parsed = [];
    for (var i = 0; i < rRaw.length; i++) { try { parsed.push(JSON.parse(rRaw[i])); } catch (e) {} }

    // dedupe per client+metric (newest first)
    const seen = {};
    const dedupAll = [];
    for (var j = 0; j < parsed.length; j++) {
      var rt = parsed[j];
      var m = rt.metric || 'onboarding_effort';
      var key = (rt.client || '') + '|' + m;
      if (seen[key]) continue;
      seen[key] = true;
      dedupAll.push(rt);
    }

    var onboarding = dedupAll.filter(function (x) { return (x.metric || 'onboarding_effort') === 'onboarding_effort'; });
    var nps = dedupAll.filter(function (x) { return x.metric === 'nps'; });
    var experience = dedupAll.filter(function (x) { return x.metric === 'experience_2026'; });

    // Build a lookup of each client's latest rating time per metric,
    // so a comment only counts if it belongs to that current rating (not an old one).
    var latestRatingAt = {}; // key: client|metric -> ISO time of newest rating
    for (var d = 0; d < dedupAll.length; d++) {
      var dr = dedupAll[d];
      var dk = (dr.client || '') + '|' + (dr.metric || 'onboarding_effort');
      if (!latestRatingAt[dk]) latestRatingAt[dk] = dr.ratedAt || '';
    }

    // ---- comments log ----
    const cResp = await fetch(url + '/lrange/comments:log/0/-1', { headers: { Authorization: 'Bearer ' + authToken } });
    const cData = await cResp.json();
    const cRaw = (cData && cData.result) ? cData.result : [];
    var comments = {};      // onboarding
    var npsComments = {};   // nps
    var experienceComments = {};   // 2026 experience survey
    for (var k = 0; k < cRaw.length; k++) {
      try {
        var cm = JSON.parse(cRaw[k]);
        var mm = cm.metric || 'onboarding_effort';
        if (!cm.client) continue;

        // Skip comments older than the client's current rating for this metric.
        // (A newer rating supersedes old feedback, so it shouldn't resurface.)
        var rk = cm.client + '|' + mm;
        var ratingTime = latestRatingAt[rk] || '';
        var commentTime = cm.at || '';
        if (ratingTime && commentTime && commentTime < ratingTime) continue;

        if (mm === 'nps') {
          if (!npsComments[cm.client]) npsComments[cm.client] = { comment: cm.comment || '', score: cm.score || '', at: cm.at || '' };
        } else if (mm === 'experience_2026') {
          if (!experienceComments[cm.client]) experienceComments[cm.client] = { comment: cm.comment || '', score: cm.score || '', at: cm.at || '' };
        } else {
          if (!comments[cm.client]) comments[cm.client] = { comment: cm.comment || '', score: cm.score || '', at: cm.at || '' };
        }
      } catch (e) {}
    }

    // ---- 2026 survey ----
    // Until 29 Dec 2026 an answer was saved as soon as its link opened. Email security systems
    // open every link, so those records are not answers. An answer counts only if the client
    // pressed Confirm, wrote a reason, or the team entered it. The rest are listed separately.
    var notes = {};
    cRaw.forEach(function (raw) {
      try { var c = JSON.parse(raw); if (c.metric === 'experience_2026') notes[c.client + '|' + c.at] = c.comment || ''; } catch (e) {}
    });
    var votes = parsed.filter(function (x) { return x.metric === 'experience_2026' && x.client; }); // newest first
    var counts = function (x) { return !!(x.confirmed || x.editedAt || notes[x.client + '|' + x.ratedAt]); };
    var found = {};
    experience = votes.filter(function (x) {
      if (found[x.client] || !counts(x)) return false;
      return (found[x.client] = true);
    });

    // Every answer the client gave, oldest first. Listed only if they changed it.
    var experienceHistory = {};
    votes.slice().reverse().forEach(function (v) {
      if (v.editedAt || !counts(v)) return;
      var steps = experienceHistory[v.client] = experienceHistory[v.client] || [];
      var last = steps[steps.length - 1];
      var why = notes[v.client + '|' + v.ratedAt] || '';
      if (last && last.score === v.score) { if (why) last.comment = why; }
      else steps.push({ score: v.score, at: v.ratedAt, comment: why });
    });

    experienceComments = {};
    experience.forEach(function (x) {
      var steps = experienceHistory[x.client] || [];
      var text = x.editedAt
        ? (typeof x.comment === 'string' ? x.comment : notes[x.client + '|' + x.ratedAt] || '')
        : (steps.length ? steps[steps.length - 1].comment : '');
      if (text) experienceComments[x.client] = { comment: text, score: x.score, at: x.ratedAt };
    });
    Object.keys(experienceHistory).forEach(function (k) { if (experienceHistory[k].length < 2) delete experienceHistory[k]; });

    // Links that were opened without a confirmed answer.
    var experienceUnconfirmed = [];
    var listed = {};
    votes.forEach(function (x) {
      if (found[x.client]) return;
      if (!listed[x.client]) experienceUnconfirmed.push(listed[x.client] = { client: x.client, score: x.score, at: x.ratedAt, opens: [] });
      listed[x.client].opens.unshift({ score: x.score, at: x.ratedAt });
    });

    return res.status(200).json({
      ok: true,
      count: onboarding.length,
      ratings: onboarding,
      comments: comments,
      nps: nps,
      npsComments: npsComments,
      experience: experience,
      experienceComments: experienceComments,
      experienceHistory: experienceHistory,
      experienceUnconfirmed: experienceUnconfirmed,
      all: dedupAll
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
