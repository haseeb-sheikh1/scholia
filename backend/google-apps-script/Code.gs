/**
 * ============================================================================
 * Scholia — Hardened Free Email Reminder & Subscription Backend
 * Platform: Google Apps Script + Google Sheets + Gmail (MailApp)
 * Cost: $0 · Zero credit card · No custom domain required
 * ============================================================================
 *
 * SECURITY CONTROLS BUILT IN:
 * - LockService concurrency lock (prevents race conditions & duplicate sends)
 * - Strict payload size cap, field length caps, and newline/control-char stripping
 * - Spreadsheet Formula Injection neutralization (escapes =, +, -, @, tab, CR)
 * - Strict ALLOWED_SITE_ORIGINS check on essayUrl (blocks phishing link injection)
 * - Canonical email rate limiting (blocks Gmail +alias/dot-trick spam bombing)
 * - 24h resend cooldown + global hourly/daily verification caps (protects Gmail quota)
 * - Strict UUID v4 token validation & one-time state-machine transitions
 * - Clickjacking protection (XFrameOptionsMode.DEFAULT)
 *
 * IMPORTANT: After updating Code.gs in Apps Script, always deploy a NEW VERSION:
 * Deploy -> Manage deployments -> Edit (pencil) -> Version: "New version" -> Deploy.
 */

var REMINDERS_SHEET = 'Reminders';
var SUBSCRIBERS_SHEET = 'Subscribers';
var PUBLICATION_NAME = 'Scholia';
var PRIMARY_SITE_URL = 'https://scholia.unsent-letters.workers.dev';

// Only URLs starting with one of these active site origins are accepted in reminder emails.
// Update this list if you switch to a new domain later.
var ALLOWED_SITE_ORIGINS = [
  'https://scholia.unsent-letters.workers.dev',
];

var MAX_PAYLOAD_BYTES = 4096;
var MAX_ACTIVE_REMINDERS_PER_EMAIL = 5;
var MAX_VERIFY_PER_EMAIL_PER_DAY = 3;
var MAX_GLOBAL_VERIFY_PER_HOUR = 15;
var MAX_GLOBAL_VERIFY_PER_DAY = 50;
var PENDING_TTL_DAYS = 7;
var MAX_REMIND_DAYS_AHEAD = 366;
var MIN_QUOTA_RESERVE = 5;

var REMINDER_HEADERS = [
  'token',
  'email',
  'essay_title',
  'essay_url',
  'note',
  'remind_at',
  'status',
  'created_at',
  'verified_at',
  'sent_at',
];

var SUBSCRIBER_HEADERS = [
  'token',
  'email',
  'status',
  'created_at',
  'verified_at',
  'unsubscribed_at',
];

/**
 * Run this once manually inside the Apps Script editor to initialize
 * the `Reminders` and `Subscribers` sheet tabs and header rows.
 */
function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheetWithHeaders_(ss, REMINDERS_SHEET, REMINDER_HEADERS);
  ensureSheetWithHeaders_(ss, SUBSCRIBERS_SHEET, SUBSCRIBER_HEADERS);
}

function ensureSheetWithHeaders_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * Handles POST requests from the Astro site's ReminderWidget.
 * Uses text/plain;charset=utf-8 from the browser to avoid CORS OPTIONS preflight.
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonResponse_({
      ok: false,
      error: 'We are processing another request. Please try again in a moment.',
    });
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'Your request was empty. Please try again.' });
    }

    var rawBody = String(e.postData.contents);
    // Literary submissions have a separate, larger text allowance.
    if (rawBody.length <= 130000) {
      var submissionPayload;
      try { submissionPayload = JSON.parse(rawBody); } catch (ignore) {}
      if (submissionPayload && submissionPayload.action === 'submit_work') {
        if (submissionPayload.website_url && String(submissionPayload.website_url).trim() !== '') {
          return jsonResponse_({ ok: true });
        }
        return saveLiterarySubmission_(submissionPayload);
      }
    }
    if (rawBody.length > MAX_PAYLOAD_BYTES) {
      return jsonResponse_({ ok: false, error: 'Your request could not be processed. Please try again.' });
    }

    var payload = JSON.parse(rawBody);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse_({ ok: false, error: 'Your request could not be processed. Please try again.' });
    }

    // Honeypot check: silently pretend success to deter dumb bots
    if (payload.website_url && String(payload.website_url).trim() !== '') {
      return jsonResponse_({ ok: true, message: 'Request received.' });
    }

    var action = String(payload.action || '').toLowerCase().trim();
    if (action === 'confirm') {
      var confirmOp = String(payload.op || '').toLowerCase().trim();
      var confirmToken = String(payload.token || '').trim();
      var outcome = executeConfirmationAction_(confirmOp, confirmToken);
      if (!outcome.ok) {
        return jsonResponse_({ ok: false, error: outcome.message });
      }
      return jsonResponse_({
        ok: true,
        heading: outcome.heading,
        message: outcome.message,
      });
    }

    if (action !== 'remind' && action !== 'subscribe') {
      return jsonResponse_({ ok: false, error: 'We could not identify that request. Please try again.' });
    }

    var email = normalizeEmail_(payload.email);
    if (!isValidEmail_(email)) {
      return jsonResponse_({ ok: false, error: 'Please enter a valid email address.' });
    }

    if (MailApp.getRemainingDailyQuota() <= MIN_QUOTA_RESERVE) {
      return jsonResponse_({
        ok: false,
        error: 'Email requests are temporarily unavailable. Please try again tomorrow.',
      });
    }

    // Enforce global hourly/daily anti-abuse caps before sending any verification mail
    var rateCheck = checkGlobalAndEmailRateLimit_(email);
    if (!rateCheck.allowed) {
      return jsonResponse_({ ok: false, error: rateCheck.reason });
    }

    var result;
    if (action === 'subscribe') {
      result = handleSubscribePost_(email);
    } else {
      result = handleReminderPost_(email, payload);
    }

    return result;
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'We could not complete your request just now. Please try again later.',
    });
  } finally {
    lock.releaseLock();
  }
}

/** Store work for editorial review in a separate sheet. */
function saveLiterarySubmission_(payload) {
  var name = sanitizeSingleLine_(payload.name, 120);
  var email = normalizeEmail_(payload.email);
  var title = sanitizeSingleLine_(payload.title, 180);
  var genre = String(payload.genre || '');
  var writing = String(payload.writing || '').trim();
  var bio = String(payload.bio || '').trim();
  if (!name || !isValidEmail_(email) || !title ||
      ['Essay', 'Poem', 'Letter', 'Other'].indexOf(genre) < 0 ||
      !writing || writing.length > 20000 || bio.length > 500 || payload.consent !== true) {
    return jsonResponse_({ ok: false, error: 'Please check the submission fields.' });
  }
  var submissionRate = checkSubmissionRateLimit_(email);
  if (!submissionRate.allowed) {
    return jsonResponse_({ ok: false, error: submissionRate.reason });
  }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ensureSheetWithHeaders_(ss, 'Literary Submissions',
    ['received_at', 'status', 'name', 'email', 'title', 'genre', 'writing', 'bio']);
  sheet.appendRow([new Date(), 'Pending', sanitizeSheetCell_(name), sanitizeSheetCell_(email),
    sanitizeSheetCell_(title), genre, sanitizeSheetCell_(writing), sanitizeSheetCell_(bio)]);
  recordSubmission_(email);
  return jsonResponse_({ ok: true });
}

function handleReminderPost_(email, payload) {
  var remindAtStr = String(payload.remindAt || '').trim();
  var remindDate = parseDateOnly_(remindAtStr);
  if (!remindDate) {
    return jsonResponse_({ ok: false, error: 'Please choose a valid reminder date.' });
  }

  var todayStart = startOfToday_();
  var maxFuture = new Date(todayStart.getTime());
  maxFuture.setDate(maxFuture.getDate() + MAX_REMIND_DAYS_AHEAD);

  if (remindDate.getTime() < todayStart.getTime()) {
    return jsonResponse_({ ok: false, error: 'Please choose today or a future date for your reminder.' });
  }
  if (remindDate.getTime() > maxFuture.getTime()) {
    return jsonResponse_({
      ok: false,
      error: 'Please choose a reminder date within the next 12 months.',
    });
  }

  // Strictly validate essayUrl against ALLOWED_SITE_ORIGINS to block phishing links
  var rawEssayUrl = String(payload.essayUrl || '').trim();
  var essayUrl = sanitizeAllowedSiteUrl_(rawEssayUrl);
  if (!essayUrl) {
    return jsonResponse_({
      ok: false,
      error: 'We could not verify this page. Please refresh it and try again.',
    });
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ensureSheetWithHeaders_(ss, REMINDERS_SHEET, REMINDER_HEADERS);
  var rows = sheet.getDataRange().getValues();
  var canonicalEmail = canonicalEmailForRateLimit_(email);
  var now = new Date();
  var dayAgoMs = now.getTime() - 24 * 60 * 60 * 1000;

  var activeCount = 0;
  var recentPendingForSameUrl = false;
  var dateStr = formatDateOnly_(remindDate);

  for (var i = 1; i < rows.length; i++) {
    var rowCanon = canonicalEmailForRateLimit_(
      normalizeEmail_(String(rows[i][1] || '').replace(/^'/, '')),
    );
    var rowStatus = String(rows[i][6] || '');
    if (
      rowCanon === canonicalEmail &&
      (rowStatus === 'PENDING_VERIFY' || rowStatus === 'SCHEDULED')
    ) {
      activeCount++;
      if (rowStatus === 'PENDING_VERIFY') {
        var createdMs = Date.parse(String(rows[i][7] || ''));
        var rowUrl = String(rows[i][3] || '').replace(/^'/, '');
        var rowDate =
          rows[i][5] instanceof Date
            ? formatDateOnly_(rows[i][5])
            : String(rows[i][5] || '').trim();
        if (
          !isNaN(createdMs) &&
          createdMs >= dayAgoMs &&
          rowUrl === essayUrl &&
          rowDate === dateStr
        ) {
          recentPendingForSameUrl = true;
        }
      }
    }
  }

  if (recentPendingForSameUrl) {
    return jsonResponse_({
      ok: true,
      message:
        'If a confirmation is needed, check your inbox for a message from Scholia at ' +
        email +
        '. It may take a few minutes to arrive; please also check your spam folder.',
    });
  }

  if (activeCount >= MAX_ACTIVE_REMINDERS_PER_EMAIL) {
    return jsonResponse_({
      ok: false,
      error:
        'You have reached the limit of ' +
        MAX_ACTIVE_REMINDERS_PER_EMAIL +
        ' active reading reminders. Please confirm or cancel one before creating another.',
    });
  }

  var token = Utilities.getUuid();
  var essayTitle = sanitizeSingleLine_(
    String(payload.essayTitle || 'Selected Essay').replace(/https?:\/\/\S+/gi, ''),
    120,
  ) || 'Selected Essay';
  var note = sanitizeSingleLine_(payload.note || '', 280);
  var nowIso = now.toISOString();

  sheet.appendRow([
    token,
    sanitizeSheetCell_(email),
    sanitizeSheetCell_(essayTitle),
    sanitizeSheetCell_(essayUrl),
    sanitizeSheetCell_(note),
    dateStr,
    'PENDING_VERIFY',
    nowIso,
    '',
    '',
  ]);

  recordVerificationSent_(email);

  var verifyUrl = buildConfirmUrl_('verify', token);
  var cancelUrl = buildConfirmUrl_('cancel', token);

  var subject = PUBLICATION_NAME + ': please confirm your reading reminder';
  var plainBody =
    'Reading reminder confirmation\n\n' +
    'You asked us to remind you on ' +
    dateStr +
    ' to revisit:\n' +
    essayTitle +
    '\n\n' +
    (note ? 'Your note to yourself:\n' + note + '\n\n' : '') +
    'Confirm your reminder:\n' +
    verifyUrl +
    '\n\n' +
    'If you did not request this, you can safely ignore this email or cancel the request:\n' +
    cancelUrl +
    '\n\n' +
    'Scholia - Notes, Essays & Poetry';

  var htmlBody = emailLayoutHtml_(
    'Reading reminder',
    '<h1 style="margin:0 0 14px;font-family:Georgia,serif;font-size:26px;font-weight:600;line-height:1.25;color:#1d2731;">Confirm your reminder</h1>' +
      '<p style="margin:0 0 16px;">We received a request to remind you on <strong>' +
      escapeHtml_(dateStr) +
      '</strong> to revisit <strong>' +
      escapeHtml_(essayTitle) +
      '</strong>.</p>' +
      (note
        ? '<div style="margin:20px 0;padding:14px 16px;background:#f8fafa;border-left:3px solid #b8860b;"><p style="margin:0 0 6px;font-family:Arial,sans-serif;font-size:11px;font-weight:bold;letter-spacing:0.08em;text-transform:uppercase;color:#4a5562;">Your note</p><p style="margin:0;font-style:italic;">' +
          escapeHtml_(note) +
          '</p></div>'
        : '') +
      emailButtonHtml_(verifyUrl, 'Confirm reminder') +
      '<p style="margin:20px 0 0;font-family:Arial,sans-serif;font-size:13px;color:#4a5562;">If you did not request this reminder, you can ignore this email or <a href="' +
      escapeHtml_(cancelUrl) +
      '" style="color:#0b3c5d;">cancel the request</a>.</p>',
  );

  MailApp.sendEmail({
    to: email,
    name: PUBLICATION_NAME,
    subject: subject,
    body: plainBody,
    htmlBody: htmlBody,
  });

  return jsonResponse_({
    ok: true,
    message:
      'If a confirmation is needed, check your inbox for a message from Scholia at ' +
      email +
      '. It may take a few minutes to arrive; please also check your spam folder.',
  });
}

function handleSubscribePost_(email) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ensureSheetWithHeaders_(ss, SUBSCRIBERS_SHEET, SUBSCRIBER_HEADERS);
  var rows = sheet.getDataRange().getValues();
  var canonicalEmail = canonicalEmailForRateLimit_(email);
  var now = new Date();
  var dayAgoMs = now.getTime() - 24 * 60 * 60 * 1000;
  var genericSubMessage =
    'If a confirmation is needed, check your inbox for a message from Scholia at ' +
    email +
    '. It may take a few minutes to arrive; please also check your spam folder.';

  for (var i = 1; i < rows.length; i++) {
    var rowCanon = canonicalEmailForRateLimit_(
      normalizeEmail_(String(rows[i][1] || '').replace(/^'/, '')),
    );
    var rowStatus = String(rows[i][2] || '');
    if (rowCanon !== canonicalEmail) continue;

    if (rowStatus === 'VERIFIED') {
      return jsonResponse_({
        ok: true,
        message: genericSubMessage,
      });
    }

    if (rowStatus === 'PENDING_VERIFY') {
      var createdMs = Date.parse(String(rows[i][3] || ''));
      if (!isNaN(createdMs) && createdMs >= dayAgoMs) {
        return jsonResponse_({
          ok: true,
          message: genericSubMessage,
        });
      }
    }
  }

  var token = Utilities.getUuid();
  var nowIso = now.toISOString();
  sheet.appendRow([
    token,
    sanitizeSheetCell_(email),
    'PENDING_VERIFY',
    nowIso,
    '',
    '',
  ]);

  recordVerificationSent_(email);

  var verifyUrl = buildConfirmUrl_('verify_sub', token);
  var unsubUrl = buildConfirmUrl_('unsubscribe', token);

  var subject = PUBLICATION_NAME + ': please confirm your email updates';
  var plainBody =
    'Confirm your email updates\n\n' +
    'Thank you for your interest in ' +
    PUBLICATION_NAME +
    '. Confirm your email address below to receive occasional updates when new essays, notes, or poems are published.\n\n' +
    'Confirm email updates:\n' +
    verifyUrl +
    '\n\n' +
    'If you did not request these updates, you can safely ignore this message or cancel the request:\n' +
    unsubUrl +
    '\n\n— ' +
    PUBLICATION_NAME;

  var htmlBody = emailLayoutHtml_(
    'Email updates',
    '<h1 style="margin:0 0 14px;font-family:Georgia,serif;font-size:26px;font-weight:600;line-height:1.25;color:#1d2731;">Confirm your email address</h1>' +
      '<p style="margin:0 0 16px;">Thank you for your interest in ' +
      escapeHtml_(PUBLICATION_NAME) +
      '. Confirm your address to receive occasional updates when new essays, notes, and poems are published.</p>' +
      emailButtonHtml_(verifyUrl, 'Confirm email updates') +
      '<p style="margin:20px 0 0;font-family:Arial,sans-serif;font-size:13px;color:#4a5562;">If you did not request these updates, you can ignore this email or <a href="' +
      escapeHtml_(unsubUrl) +
      '" style="color:#0b3c5d;">cancel the request</a>. You will not be subscribed unless you confirm.</p>',
  );

  MailApp.sendEmail({
    to: email,
    name: PUBLICATION_NAME,
    subject: subject,
    body: plainBody,
    htmlBody: htmlBody,
  });

  return jsonResponse_({
    ok: true,
    message: genericSubMessage,
  });
}

/**
 * Handles GET clicks from verification, cancel, snooze, and unsubscribe links.
 * Enforces UUID format, scanner-safe two-step confirmation (`confirm=1`),
 * and strict one-time state transitions.
 */
function doGet(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return htmlStatusPage_(
      'One moment, please',
      'We are processing another request. Please try this link again shortly.',
    );
  }

  try {
    var params = (e && e.parameter) || {};
    var action = String(params.action || '').toLowerCase().trim();
    var token = String(params.token || '').trim();
    var confirmed = String(params.confirm || '') === '1';

    if (!action || !token) {
      return htmlStatusPage_(
        'Reminder Service Active',
        'This service handles reading reminders and post notifications for ' +
          PUBLICATION_NAME +
          '.',
      );
    }

    if (!isValidUuid_(token)) {
      return htmlStatusPage_('Invalid Link', 'This link is malformed or invalid.');
    }

    var supportedActions = {
      verify: 'Confirm & Schedule Reminder',
      cancel: 'Cancel This Reminder',
      snooze: 'Snooze Reminder 7 Days',
      verify_sub: 'Confirm Subscription',
      unsubscribe: 'Unsubscribe From Alerts',
    };

    if (!supportedActions[action]) {
      return htmlStatusPage_('Unknown Action', 'Unsupported request action.');
    }

    // Scanner-safe confirmation gate: prevents automated email security crawlers
    // from mutating state via single-hop GET prefetching.
    if (!confirmed) {
      var confirmUrl =
        getPublicWebAppUrl_() +
        '?action=' +
        encodeURIComponent(action) +
        '&token=' +
        encodeURIComponent(token) +
        '&confirm=1';
      return htmlConfirmActionPage_(
        supportedActions[action],
        'Click the button below to complete this action for ' + PUBLICATION_NAME + '.',
        confirmUrl,
        supportedActions[action],
      );
    }

    var outcome = executeConfirmationAction_(action, token);
    return htmlStatusPage_(outcome.heading, outcome.message);
  } finally {
    lock.releaseLock();
  }
}

function executeConfirmationAction_(action, token) {
  if (!isValidUuid_(token)) {
    return {
      ok: false,
      heading: 'Invalid Link',
      message: 'This link is malformed or invalid.',
    };
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var now = new Date();
  var ttlCutoffMs = now.getTime() - PENDING_TTL_DAYS * 24 * 60 * 60 * 1000;

  if (action === 'verify' || action === 'cancel' || action === 'snooze') {
    var remSheet = ensureSheetWithHeaders_(ss, REMINDERS_SHEET, REMINDER_HEADERS);
    var remRows = remSheet.getDataRange().getValues();
    for (var i = 1; i < remRows.length; i++) {
      if (String(remRows[i][0]) !== token) continue;

      var rowIndex = i + 1;
      var currentStatus = String(remRows[i][6] || '');
      var title = String(remRows[i][2] || 'your piece').replace(/^'/, '');

      if (action === 'verify') {
        if (currentStatus === 'SCHEDULED') {
          return {
            ok: true,
            heading: 'Already Confirmed',
            message: 'Your reminder for "' + title + '" is already scheduled.',
          };
        }
        if (currentStatus !== 'PENDING_VERIFY') {
          return {
            ok: false,
            heading: 'Link Expired',
            message: 'This confirmation link is no longer active. Please submit a new request on Scholia.',
          };
        }
        var createdMs = Date.parse(String(remRows[i][7] || ''));
        if (!isNaN(createdMs) && createdMs < ttlCutoffMs) {
          remSheet.getRange(rowIndex, 7).setValue('EXPIRED');
          return {
            ok: false,
            heading: 'Link Expired',
            message:
              'This reminder link has expired. Please create a new reminder on ' +
              PUBLICATION_NAME +
              '.',
          };
        }

        remSheet.getRange(rowIndex, 7).setValue('SCHEDULED');
        remSheet.getRange(rowIndex, 9).setValue(now.toISOString());
        return {
          ok: true,
          heading: 'Reminder Scheduled',
          message:
            'Your reminder for "' +
            title +
            '" is scheduled for ' +
            String(remRows[i][5]) +
            '.',
        };
      }

      if (action === 'cancel') {
        if (currentStatus === 'PENDING_VERIFY' || currentStatus === 'SCHEDULED') {
          remSheet.getRange(rowIndex, 7).setValue('CANCELLED');
          return {
            ok: true,
            heading: 'Reminder Cancelled',
            message: 'The reading reminder for "' + title + '" has been cancelled.',
          };
        }
        return {
          ok: true,
          heading: 'Already Updated',
          message: 'This reminder has already been updated. No further action is needed.',
        };
      }

      if (action === 'snooze') {
        if (currentStatus !== 'SCHEDULED' && currentStatus !== 'SENT') {
          return {
            ok: false,
            heading: 'Cannot Snooze',
            message: 'You can snooze a reminder after it has been confirmed.',
          };
        }
        var sentMs = Date.parse(String(remRows[i][9] || ''));
        if (
          currentStatus === 'SENT' &&
          !isNaN(sentMs) &&
          now.getTime() - sentMs > 30 * 24 * 60 * 60 * 1000
        ) {
          return {
            ok: false,
            heading: 'Snooze Window Expired',
            message:
              'This reminder was sent more than 30 days ago. Please create a new one on ' +
              PUBLICATION_NAME +
              '.',
          };
        }
        var snoozeDate = new Date();
        snoozeDate.setDate(snoozeDate.getDate() + 7);
        var snoozeStr = formatDateOnly_(snoozeDate);
        remSheet.getRange(rowIndex, 6).setValue(snoozeStr);
        remSheet.getRange(rowIndex, 7).setValue('SCHEDULED');
        return {
          ok: true,
          heading: 'Reminder Snoozed 7 Days',
          message: 'Your reminder for "' + title + '" is now scheduled for ' + snoozeStr + '.',
        };
      }
    }
    return {
      ok: false,
      heading: 'Link Not Found',
      message: 'We could not find this reminder. Its link may have expired or already been used.',
    };
  }

  if (action === 'verify_sub' || action === 'unsubscribe') {
    var subSheet = ensureSheetWithHeaders_(ss, SUBSCRIBERS_SHEET, SUBSCRIBER_HEADERS);
    var subRows = subSheet.getDataRange().getValues();
    for (var j = 1; j < subRows.length; j++) {
      if (String(subRows[j][0]) !== token) continue;

      var subRowIndex = j + 1;
      var subStatus = String(subRows[j][2] || '');

      if (action === 'verify_sub') {
        if (subStatus === 'VERIFIED') {
          return {
            ok: true,
            heading: 'Already Subscribed',
            message: 'Your email is already subscribed to ' + PUBLICATION_NAME + ' updates.',
          };
        }
        if (subStatus !== 'PENDING_VERIFY') {
          return {
            ok: false,
            heading: 'Link Expired',
            message: 'This confirmation link is no longer active. Please submit a new request on Scholia.',
          };
        }
        var subCreatedMs = Date.parse(String(subRows[j][3] || ''));
        if (!isNaN(subCreatedMs) && subCreatedMs < ttlCutoffMs) {
          subSheet.getRange(subRowIndex, 3).setValue('EXPIRED');
          return {
            ok: false,
            heading: 'Link Expired',
            message:
              'This subscription link has expired. Please subscribe again on ' +
              PUBLICATION_NAME +
              '.',
          };
        }

        subSheet.getRange(subRowIndex, 3).setValue('VERIFIED');
        subSheet.getRange(subRowIndex, 5).setValue(now.toISOString());
        return {
          ok: true,
          heading: 'Subscription Confirmed',
          message:
            'Thank you. You are now subscribed to occasional updates from ' +
            PUBLICATION_NAME +
            '.',
        };
      }

      if (action === 'unsubscribe') {
        subSheet.getRange(subRowIndex, 3).setValue('UNSUBSCRIBED');
        subSheet.getRange(subRowIndex, 6).setValue(now.toISOString());
        return {
          ok: true,
          heading: 'Unsubscribed',
          message: 'You have been unsubscribed from ' + PUBLICATION_NAME + ' updates.',
        };
      }
    }
    return {
      ok: false,
      heading: 'Link Not Found',
      message: 'We could not find this subscription request. Its link may have expired or already been used.',
    };
  }

  return {
    ok: false,
    heading: 'Unknown Action',
    message: 'We could not identify that request. Please try again.',
  };
}

function getPublicWebAppUrl_() {
  return String(ScriptApp.getService().getUrl() || '').replace(/\/dev$/, '/exec');
}

function buildConfirmUrl_(op, token) {
  return (
    PRIMARY_SITE_URL +
    '/confirm/?op=' +
    encodeURIComponent(op) +
    '&token=' +
    encodeURIComponent(token)
  );
}

/**
 * Time-driven trigger (run hourly): expires stale unverified rows,
 * scans SCHEDULED reminders due today or earlier, and sends reminder emails.
 */
function processDueReminders() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    Logger.log('Skipped processDueReminders because another run holds the lock.');
    return;
  }

  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    purgeExpiredLiterarySubmissions_(ss, new Date());
    var sheet = ensureSheetWithHeaders_(ss, REMINDERS_SHEET, REMINDER_HEADERS);
    var rows = sheet.getDataRange().getValues();
    var now = new Date();
    var todayStr = formatDateOnly_(now);
    var ttlCutoffMs = now.getTime() - PENDING_TTL_DAYS * 24 * 60 * 60 * 1000;

    for (var i = 1; i < rows.length; i++) {
      var rowIndex = i + 1;
      var status = String(rows[i][6] || '');

      // Clean up expired unverified rows
      if (status === 'PENDING_VERIFY') {
        var createdMs = Date.parse(String(rows[i][7] || ''));
        if (!isNaN(createdMs) && createdMs < ttlCutoffMs) {
          sheet.getRange(rowIndex, 7).setValue('EXPIRED');
        }
        continue;
      }

      if (status !== 'SCHEDULED') continue;

      if (MailApp.getRemainingDailyQuota() <= MIN_QUOTA_RESERVE) {
        Logger.log('Stopping reminder batch early to preserve daily Gmail quota.');
        break;
      }

      var remindAtRaw = rows[i][5];
      var remindDateStr =
        remindAtRaw instanceof Date
          ? formatDateOnly_(remindAtRaw)
          : String(remindAtRaw || '').trim();

      if (!remindDateStr || remindDateStr > todayStr) continue;

      var token = String(rows[i][0]);
      var email = normalizeEmail_(String(rows[i][1]).replace(/^'/, ''));
      var essayTitle = String(rows[i][2] || 'Reading Reminder').replace(/^'/, '');
      var essayUrl = sanitizeAllowedSiteUrl_(
        String(rows[i][3] || '').replace(/^'/, ''),
      );
      var note = String(rows[i][4] || '').replace(/^'/, '');

      var snoozeUrl = buildConfirmUrl_('snooze', token);
      var cancelUrl = buildConfirmUrl_('cancel', token);

      var subject = PUBLICATION_NAME + ' reading reminder: ' + essayTitle;
      var plainBody =
        'Your reading reminder\n\n' +
        'You asked us to revisit this piece:\n' +
        essayTitle +
        (essayUrl ? '\n\nRead the piece: ' + essayUrl : '') +
        (note ? '\n\nYour note to yourself:\n' + note : '') +
        '\n\nSnooze this reminder for 7 days: ' +
        snoozeUrl +
        '\nCancel this reminder: ' +
        cancelUrl +
        '\n\n— ' +
        PUBLICATION_NAME;

      var htmlBody = emailLayoutHtml_(
        'Reading reminder',
        '<h1 style="margin:0 0 14px;font-family:Georgia,serif;font-size:26px;font-weight:600;line-height:1.25;color:#1d2731;">A moment to return to your reading</h1>' +
          '<p style="margin:0 0 18px;">You asked us to remind you about this piece:</p>' +
          '<p style="margin:0 0 16px;font-size:20px;font-weight:bold;">' +
          escapeHtml_(essayTitle) +
          '</p>' +
          (note
            ? '<div style="margin:20px 0;padding:14px 16px;background:#f8fafa;border-left:3px solid #b8860b;"><p style="margin:0 0 6px;font-family:Arial,sans-serif;font-size:11px;font-weight:bold;letter-spacing:0.08em;text-transform:uppercase;color:#4a5562;">Your note</p><p style="margin:0;font-style:italic;">' +
              escapeHtml_(note) +
              '</p></div>'
            : '') +
          (essayUrl ? emailButtonHtml_(essayUrl, 'Read the piece') : '') +
          '<p style="margin:20px 0 0;font-family:Arial,sans-serif;font-size:13px;color:#4a5562;"><a href="' +
          escapeHtml_(snoozeUrl) +
          '" style="color:#0b3c5d;">Snooze for 7 days</a><span style="padding:0 8px;color:#c9d1d1;">|</span><a href="' +
          escapeHtml_(cancelUrl) +
          '" style="color:#0b3c5d;">Cancel reminder</a></p>',
      );

      MailApp.sendEmail({
        to: email,
        name: PUBLICATION_NAME,
        subject: subject,
        body: plainBody,
        htmlBody: htmlBody,
      });

      sheet.getRange(rowIndex, 7).setValue('SENT');
      sheet.getRange(rowIndex, 10).setValue(new Date().toISOString());
    }
  } finally {
    lock.releaseLock();
  }
}

/** Remove non-published literary submissions after the stated 12-month period. */
function purgeExpiredLiterarySubmissions_(ss, now) {
  var sheet = ss.getSheetByName('Literary Submissions');
  if (!sheet || sheet.getLastRow() < 2) return;
  var cutoff = new Date(now.getTime());
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  var ranges = [];
  var startRow = 0;
  var rowCount = 0;
  for (var i = 0; i < rows.length; i++) {
    var receivedAt = rows[i][0] instanceof Date ? rows[i][0] : new Date(rows[i][0]);
    var status = String(rows[i][1] || '').trim().toLowerCase();
    var expired = !isNaN(receivedAt.getTime()) && receivedAt < cutoff && status !== 'published';
    var actualRow = i + 2;
    if (expired) {
      if (rowCount === 0) startRow = actualRow;
      rowCount++;
    } else if (rowCount > 0) {
      ranges.push({ start: startRow, count: rowCount });
      rowCount = 0;
    }
  }
  if (rowCount > 0) ranges.push({ start: startRow, count: rowCount });
  for (var j = ranges.length - 1; j >= 0; j--) {
    sheet.deleteRows(ranges[j].start, ranges[j].count);
  }
}

/**
 * Optional manual broadcast helper: run from the Apps Script editor
 * to notify all VERIFIED subscribers when a new piece is published.
 * Respects Gmail's 100 recipients/day free limit.
 */
function sendNewEssayBroadcast(title, url, summary) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    Logger.log('Skipped broadcast because another operation holds the lock.');
    return;
  }

  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ensureSheetWithHeaders_(ss, SUBSCRIBERS_SHEET, SUBSCRIBER_HEADERS);
    var rows = sheet.getDataRange().getValues();
    var safeUrl = sanitizeAllowedSiteUrl_(url || '');
    var cleanTitle = sanitizeSingleLine_(title || 'New Writing', 180);
    var cleanSummary = sanitizeSingleLine_(summary || '', 320);
    var sent = 0;

    for (var i = 1; i < rows.length; i++) {
      if (MailApp.getRemainingDailyQuota() <= MIN_QUOTA_RESERVE) {
        Logger.log('Broadcast paused to preserve daily quota. Sent: ' + sent);
        break;
      }

      if (String(rows[i][2]) !== 'VERIFIED') continue;

      var token = String(rows[i][0]);
      var email = normalizeEmail_(String(rows[i][1]).replace(/^'/, ''));
      if (!isValidEmail_(email)) continue;

      var unsubUrl = buildConfirmUrl_('unsubscribe', token);

      var subject = PUBLICATION_NAME + ': new writing - ' + cleanTitle;
      var plainBody =
        'New writing from ' +
        PUBLICATION_NAME +
        ':\n\n' +
        cleanTitle +
        '\n' +
        (cleanSummary ? '\n' + cleanSummary + '\n\n' : '\n') +
        (safeUrl ? 'Read the piece: ' + safeUrl + '\n\n' : '') +
        'Manage email preferences / unsubscribe: ' +
        unsubUrl;

      var htmlBody = emailLayoutHtml_(
        'New writing',
        '<h1 style="margin:0 0 14px;font-family:Georgia,serif;font-size:26px;font-weight:600;line-height:1.25;color:#1d2731;">' +
          escapeHtml_(cleanTitle) +
          '</h1>' +
          (cleanSummary
            ? '<p style="margin:0 0 18px;color:#4a5562;">' +
              escapeHtml_(cleanSummary) +
              '</p>'
            : '') +
          (safeUrl ? emailButtonHtml_(safeUrl, 'Read the piece') : '') +
          '<p style="margin:20px 0 0;font-family:Arial,sans-serif;font-size:13px;color:#68737f;">You are receiving these occasional updates because you subscribed to ' +
          escapeHtml_(PUBLICATION_NAME) +
          '. <a href="' +
          escapeHtml_(unsubUrl) +
          '" style="color:#0b3c5d;">Unsubscribe</a>.</p>',
      );

      MailApp.sendEmail({
        to: email,
        name: PUBLICATION_NAME,
        subject: subject,
        body: plainBody,
        htmlBody: htmlBody,
      });
      sent++;
    }

    Logger.log('Broadcast complete. Emails sent: ' + sent);
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * Rate Limiting, Sanitization & Validation Utilities
 * ============================================================================ */

function checkGlobalAndEmailRateLimit_(email) {
  var props = PropertiesService.getScriptProperties();
  var now = new Date();
  var dayKey = formatDateOnly_(now);
  var hourKey = dayKey + '-' + String(now.getHours()).padStart(2, '0');

  var stateRaw = props.getProperty('RATE_STATE');
  var state = {
    dayKey: dayKey,
    dayCount: 0,
    hourKey: hourKey,
    hourCount: 0,
    perEmail: {},
  };

  if (stateRaw) {
    try {
      var parsed = JSON.parse(stateRaw);
      if (parsed && parsed.dayKey === dayKey) {
        state.dayCount = Number(parsed.dayCount || 0);
        state.perEmail = parsed.perEmail || {};
      }
      if (parsed && parsed.hourKey === hourKey) {
        state.hourCount = Number(parsed.hourCount || 0);
      }
    } catch (ignore) {}
  }

  if (state.hourCount >= MAX_GLOBAL_VERIFY_PER_HOUR || state.dayCount >= MAX_GLOBAL_VERIFY_PER_DAY) {
    return {
      allowed: false,
      reason: 'You have made several requests recently. Please wait a little while and try again.',
    };
  }

  var emailKey = hashEmailKey_(canonicalEmailForRateLimit_(email));
  var emailCount = Number(state.perEmail[emailKey] || 0);
  if (emailCount >= MAX_VERIFY_PER_EMAIL_PER_DAY) {
    return {
      allowed: false,
      reason: 'We have reached the daily limit for confirmation emails. Please try again tomorrow.',
    };
  }

  return { allowed: true };
}

function readSubmissionRateState_(dayKey) {
  var raw = PropertiesService.getScriptProperties().getProperty('SUBMISSION_RATE_STATE');
  if (raw) {
    try {
      var parsed = JSON.parse(raw);
      if (parsed && parsed.dayKey === dayKey) {
        return { dayKey: dayKey, count: Number(parsed.count || 0), perEmail: parsed.perEmail || {} };
      }
    } catch (ignore) {}
  }
  return { dayKey: dayKey, count: 0, perEmail: {} };
}

function checkSubmissionRateLimit_(email) {
  var state = readSubmissionRateState_(formatDateOnly_(new Date()));
  var emailKey = hashEmailKey_(canonicalEmailForRateLimit_(email));
  if (state.count >= 30) {
    return { allowed: false, reason: 'The submission inbox is busy today. Please try again tomorrow.' };
  }
  if (Number(state.perEmail[emailKey] || 0) >= 2) {
    return { allowed: false, reason: 'You have reached today’s submission limit. Please try again tomorrow.' };
  }
  return { allowed: true };
}

function recordSubmission_(email) {
  var props = PropertiesService.getScriptProperties();
  var state = readSubmissionRateState_(formatDateOnly_(new Date()));
  var emailKey = hashEmailKey_(canonicalEmailForRateLimit_(email));
  state.count += 1;
  state.perEmail[emailKey] = Number(state.perEmail[emailKey] || 0) + 1;
  props.setProperty('SUBMISSION_RATE_STATE', JSON.stringify(state));
}

function recordVerificationSent_(email) {
  var props = PropertiesService.getScriptProperties();
  var now = new Date();
  var dayKey = formatDateOnly_(now);
  var hourKey = dayKey + '-' + String(now.getHours()).padStart(2, '0');

  var state = {
    dayKey: dayKey,
    dayCount: 0,
    hourKey: hourKey,
    hourCount: 0,
    perEmail: {},
  };

  var stateRaw = props.getProperty('RATE_STATE');
  if (stateRaw) {
    try {
      var parsed = JSON.parse(stateRaw);
      if (parsed && parsed.dayKey === dayKey) {
        state.dayCount = Number(parsed.dayCount || 0);
        state.perEmail = parsed.perEmail || {};
      }
      if (parsed && parsed.hourKey === hourKey) {
        state.hourCount = Number(parsed.hourCount || 0);
      }
    } catch (ignore) {}
  }

  var emailKey = hashEmailKey_(canonicalEmailForRateLimit_(email));
  state.dayCount += 1;
  state.hourCount += 1;
  state.perEmail[emailKey] = Number(state.perEmail[emailKey] || 0) + 1;

  props.setProperty('RATE_STATE', JSON.stringify(state));
}

function hashEmailKey_(canon) {
  var raw = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(canon || ''),
    Utilities.Charset.UTF_8,
  );
  var hex = '';
  for (var i = 0; i < 8; i++) {
    var byteVal = raw[i] < 0 ? raw[i] + 256 : raw[i];
    hex += ('0' + byteVal.toString(16)).slice(-2);
  }
  return hex;
}

function canonicalEmailForRateLimit_(email) {
  var parts = String(email || '').split('@');
  if (parts.length !== 2) return email;
  var local = parts[0];
  var domain = parts[1];
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.split('+')[0].replace(/\./g, '');
    domain = 'gmail.com';
  }
  return local + '@' + domain;
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function emailLayoutHtml_(eyebrow, contentHtml) {
  return (
    '<div style="margin:0;padding:28px 12px;background:#f2f5f5;">' +
    '<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e0e5e5;border-top:4px solid #b8860b;">' +
    '<div style="padding:22px 26px 18px;border-bottom:1px solid #e0e5e5;">' +
    '<p style="margin:0;color:#1d2731;font-family:Georgia,serif;font-size:18px;font-weight:bold;letter-spacing:3px;text-transform:uppercase;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<p style="margin:7px 0 0;color:#68737f;font-family:Arial,sans-serif;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;">' +
    escapeHtml_(eyebrow) +
    '</p></div>' +
    '<div style="padding:26px;font-family:Georgia,serif;font-size:16px;line-height:1.65;color:#1d2731;">' +
    contentHtml +
    '</div>' +
    '<div style="padding:14px 26px;border-top:1px solid #e0e5e5;color:#68737f;font-family:Arial,sans-serif;font-size:12px;line-height:1.5;">' +
    escapeHtml_(PUBLICATION_NAME) +
    ' - Notes, Essays &amp; Poetry</div></div></div>'
  );
}

function emailButtonHtml_(url, label) {
  return (
    '<p style="margin:24px 0;">' +
    '<a href="' +
    escapeHtml_(url) +
    '" style="display:inline-block;padding:12px 20px;background:#0b3c5d;color:#ffffff;text-decoration:none;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;border-radius:3px;">' +
    escapeHtml_(label) +
    '</a></p>'
  );
}

function htmlStatusPage_(heading, message) {
  var html =
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' +
    escapeHtml_(heading) +
    ' — ' +
    escapeHtml_(PUBLICATION_NAME) +
    '</title></head>' +
    '<body style="margin:0;padding:24px;background:#f2f5f5;color:#1d2731;font-family:Georgia,serif;line-height:1.65;">' +
    '<main style="max-width:560px;margin:40px auto;padding:30px;background:#ffffff;border:1px solid #e0e5e5;border-top:4px solid #b8860b;">' +
    '<p style="margin:0 0 24px;font-family:Arial,sans-serif;font-size:12px;font-weight:bold;letter-spacing:0.16em;text-transform:uppercase;color:#1d2731;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<h1 style="margin:0 0 14px;font-size:28px;line-height:1.2;">' +
    escapeHtml_(heading) +
    '</h1>' +
    '<p style="margin:0;font-size:17px;color:#4a5562;">' +
    escapeHtml_(message) +
    '</p>' +
    '<p style="margin:28px 0 0;padding-top:16px;border-top:1px solid #e0e5e5;font-family:Arial,sans-serif;font-size:12px;color:#68737f;">You can close this page now.</p>' +
    '</main></body></html>';

  return HtmlService.createHtmlOutput(html)
    .setTitle(heading)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function htmlConfirmActionPage_(heading, message, confirmUrl, buttonLabel) {
  var html =
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' +
    escapeHtml_(heading) +
    ' — ' +
    escapeHtml_(PUBLICATION_NAME) +
    '</title></head>' +
    '<body style="margin:0;padding:24px;background:#f2f5f5;color:#1d2731;font-family:Georgia,serif;line-height:1.65;">' +
    '<main style="max-width:560px;margin:40px auto;padding:30px;background:#ffffff;border:1px solid #e0e5e5;border-top:4px solid #b8860b;">' +
    '<p style="margin:0 0 24px;font-family:Arial,sans-serif;font-size:12px;font-weight:bold;letter-spacing:0.16em;text-transform:uppercase;color:#1d2731;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<h1 style="margin:0 0 14px;font-size:28px;line-height:1.2;">' +
    escapeHtml_(heading) +
    '</h1>' +
    '<p style="margin:0;font-size:17px;color:#4a5562;">' +
    escapeHtml_(message) +
    '</p>' +
    '<p style="margin:26px 0;">' +
    '<a href="' +
    escapeHtml_(confirmUrl) +
    '" target="_top" style="display:inline-block;padding:12px 20px;background:#0b3c5d;color:#ffffff;border-radius:3px;text-decoration:none;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;">' +
    escapeHtml_(buttonLabel) +
    '</a></p>' +
    '<p style="margin:0;padding-top:16px;border-top:1px solid #e0e5e5;font-family:Arial,sans-serif;font-size:12px;color:#68737f;">If you did not request this, you can close this page without taking action.</p>' +
    '</main></body></html>';

  return HtmlService.createHtmlOutput(html)
    .setTitle(heading)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function normalizeEmail_(val) {
  return String(val || '')
    .replace(/[\r\n\t]/g, '')
    .trim()
    .toLowerCase();
}

function isValidEmail_(email) {
  if (!email || email.length > 254) return false;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email);
}

function isValidUuid_(token) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    token,
  );
}

function sanitizeAllowedSiteUrl_(url) {
  if (!url) return '';
  var s = String(url).trim();
  if (/[\s\u0000-\u001F\u007F\\"'<>]/.test(s)) return '';
  for (var i = 0; i < ALLOWED_SITE_ORIGINS.length; i++) {
    var origin = ALLOWED_SITE_ORIGINS[i];
    if (s === origin || s.indexOf(origin + '/') === 0) {
      return s;
    }
  }
  return '';
}

function sanitizeSingleLine_(val, maxLen) {
  return String(val || '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeSheetCell_(val) {
  var s = String(val || '');
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function parseDateOnly_(str) {
  var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) return null;
  var year = Number(match[1]);
  var month = Number(match[2]) - 1;
  var day = Number(match[3]);
  var d = new Date(year, month, day);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

function startOfToday_() {
  var now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatDateOnly_(date) {
  var y = date.getFullYear();
  var m = String(date.getMonth() + 1).padStart(2, '0');
  var d = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

function escapeHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
