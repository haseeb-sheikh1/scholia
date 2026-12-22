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
      error: 'Service is busy. Please wait a few seconds and try again.',
    });
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'Empty request body.' });
    }

    var rawBody = String(e.postData.contents);
    if (rawBody.length > MAX_PAYLOAD_BYTES) {
      return jsonResponse_({ ok: false, error: 'Request payload is too large.' });
    }

    var payload = JSON.parse(rawBody);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse_({ ok: false, error: 'Invalid request payload.' });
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
      return jsonResponse_({ ok: false, error: 'Unsupported action.' });
    }

    var email = normalizeEmail_(payload.email);
    if (!isValidEmail_(email)) {
      return jsonResponse_({ ok: false, error: 'Please provide a valid email address.' });
    }

    if (MailApp.getRemainingDailyQuota() <= MIN_QUOTA_RESERVE) {
      return jsonResponse_({
        ok: false,
        error: 'Daily email limit reached. Please try again tomorrow.',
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
      error: 'Unable to process your request right now. Please try again later.',
    });
  } finally {
    lock.releaseLock();
  }
}

function handleReminderPost_(email, payload) {
  var remindAtStr = String(payload.remindAt || '').trim();
  var remindDate = parseDateOnly_(remindAtStr);
  if (!remindDate) {
    return jsonResponse_({ ok: false, error: 'Invalid reminder date format.' });
  }

  var todayStart = startOfToday_();
  var maxFuture = new Date(todayStart.getTime());
  maxFuture.setDate(maxFuture.getDate() + MAX_REMIND_DAYS_AHEAD);

  if (remindDate.getTime() < todayStart.getTime()) {
    return jsonResponse_({ ok: false, error: 'Reminder date must be today or in the future.' });
  }
  if (remindDate.getTime() > maxFuture.getTime()) {
    return jsonResponse_({
      ok: false,
      error: 'Reminder date must be within the next 12 months.',
    });
  }

  // Strictly validate essayUrl against ALLOWED_SITE_ORIGINS to block phishing links
  var rawEssayUrl = String(payload.essayUrl || '').trim();
  var essayUrl = sanitizeAllowedSiteUrl_(rawEssayUrl);
  if (!essayUrl) {
    return jsonResponse_({
      ok: false,
      error: 'Invalid article URL origin.',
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
        'If eligible, a confirmation email has been sent to ' +
        email +
        '. Please check your inbox (and spam folder) to confirm.',
    });
  }

  if (activeCount >= MAX_ACTIVE_REMINDERS_PER_EMAIL) {
    return jsonResponse_({
      ok: false,
      error:
        'You already have ' +
        MAX_ACTIVE_REMINDERS_PER_EMAIL +
        ' active reminders. Please verify or cancel an existing reminder first.',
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

  var subject = PUBLICATION_NAME + ': confirm your reading reminder';
  var plainBody =
    'Hello,\n\n' +
    'You asked to receive a reading reminder on ' +
    dateStr +
    ' for:\n' +
    essayTitle +
    '\n\n' +
    (note ? 'Your note: ' + note + '\n\n' : '') +
    'Confirm and schedule this reminder:\n' +
    verifyUrl +
    '\n\n' +
    'Cancel or ignore:\n' +
    cancelUrl +
    '\n\n' +
    'If you did not request this reminder, you can safely ignore this email.\n' +
    '— ' +
    PUBLICATION_NAME;

  var htmlBody =
    '<div style="font-family: Georgia, serif; max-width: 560px; margin: 0 auto; color: #1f1f1f; line-height: 1.6;">' +
    '<p style="font-family: sans-serif; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #737373;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<p>You asked to be reminded on <strong>' +
    escapeHtml_(dateStr) +
    '</strong> to revisit <strong>' +
    escapeHtml_(essayTitle) +
    '</strong>.</p>' +
    (note
      ? '<blockquote style="border-left: 2px dotted #b8860b; padding-left: 12px; color: #555; font-style: italic;">' +
        escapeHtml_(note) +
        '</blockquote>'
      : '') +
    '<p><a href="' +
    escapeHtml_(verifyUrl) +
    '">Confirm and schedule this reminder</a></p>' +
    '<p style="font-family: sans-serif; font-size: 12px; color: #737373;">' +
    'Did not request this? <a href="' +
    escapeHtml_(cancelUrl) +
    '">Cancel this reminder</a> or ignore this message.' +
    '</p></div>';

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
      'If eligible, a confirmation email has been sent to ' +
      email +
      '. Please check your inbox (and spam folder) to confirm.',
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
    'If this address is not already confirmed, a confirmation link has been sent to ' +
    email +
    '. Please check your inbox (and spam folder).';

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

  var subject = PUBLICATION_NAME + ': confirm your subscription';
  var plainBody =
    'Hello,\n\n' +
    'Please confirm you would like to receive an email when new essays, poems, or notes are published on ' +
    PUBLICATION_NAME +
    '.\n\n' +
    'Confirm subscription:\n' +
    verifyUrl +
    '\n\n' +
    'Ignore or unsubscribe:\n' +
    unsubUrl +
    '\n\n— ' +
    PUBLICATION_NAME;

  var htmlBody =
    '<div style="font-family: Georgia, serif; max-width: 560px; margin: 0 auto; color: #1f1f1f; line-height: 1.6;">' +
    '<p style="font-family: sans-serif; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #737373;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<p>Please confirm you would like to hear when new essays, poems, and notes are posted on ' +
    escapeHtml_(PUBLICATION_NAME) +
    '.</p>' +
    '<p><a href="' +
    escapeHtml_(verifyUrl) +
    '">Confirm subscription</a></p>' +
    '<p style="font-family: sans-serif; font-size: 12px; color: #737373;">' +
    'Did not sign up? <a href="' +
    escapeHtml_(unsubUrl) +
    '">Cancel</a> or ignore this message.' +
    '</p></div>';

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
      'Temporarily Busy',
      'Please wait a few seconds and refresh this link.',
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
            message: 'This confirmation link is no longer active.',
          };
        }
        var createdMs = Date.parse(String(remRows[i][7] || ''));
        if (!isNaN(createdMs) && createdMs < ttlCutoffMs) {
          remSheet.getRange(rowIndex, 7).setValue('EXPIRED');
          return {
            ok: false,
            heading: 'Link Expired',
            message:
              'This confirmation link has expired. Please submit a new reminder on ' +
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
            '" is confirmed for ' +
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
            message: 'Your reminder for "' + title + '" has been cancelled.',
          };
        }
        return {
          ok: true,
          heading: 'Already Updated',
          message: 'This reminder is already ' + currentStatus.toLowerCase() + '.',
        };
      }

      if (action === 'snooze') {
        if (currentStatus !== 'SCHEDULED' && currentStatus !== 'SENT') {
          return {
            ok: false,
            heading: 'Cannot Snooze',
            message: 'Only confirmed reminders can be snoozed.',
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
              'This reminder was sent over 30 days ago. Please schedule a fresh reminder on ' +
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
          message: 'We will remind you about "' + title + '" on ' + snoozeStr + '.',
        };
      }
    }
    return {
      ok: false,
      heading: 'Link Not Found',
      message: 'This reminder link could not be found or has expired.',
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
            message: 'Your email is already confirmed for ' + PUBLICATION_NAME + '.',
          };
        }
        if (subStatus !== 'PENDING_VERIFY') {
          return {
            ok: false,
            heading: 'Link Expired',
            message: 'This confirmation link is no longer active.',
          };
        }
        var subCreatedMs = Date.parse(String(subRows[j][3] || ''));
        if (!isNaN(subCreatedMs) && subCreatedMs < ttlCutoffMs) {
          subSheet.getRange(subRowIndex, 3).setValue('EXPIRED');
          return {
            ok: false,
            heading: 'Link Expired',
            message:
              'This confirmation link has expired. Please subscribe again on ' +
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
            'Thank you! You are now subscribed to new posts from ' +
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
          message: 'You have been removed from ' + PUBLICATION_NAME + ' email alerts.',
        };
      }
    }
    return {
      ok: false,
      heading: 'Link Not Found',
      message: 'This subscription link could not be found.',
    };
  }

  return {
    ok: false,
    heading: 'Unknown Action',
    message: 'Unsupported request action.',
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

      var subject = PUBLICATION_NAME + ' reminder: ' + essayTitle;
      var plainBody =
        'Here is your scheduled reading reminder from ' +
        PUBLICATION_NAME +
        ':\n\n' +
        essayTitle +
        (essayUrl ? '\nRead online: ' + essayUrl : '') +
        (note ? '\n\nYour reading note:\n"' + note + '"' : '') +
        '\n\nSnooze 7 days: ' +
        snoozeUrl +
        '\nCancel future reminders for this item: ' +
        cancelUrl +
        '\n\n— ' +
        PUBLICATION_NAME;

      var htmlBody =
        '<div style="font-family: Georgia, serif; max-width: 560px; margin: 0 auto; color: #1f1f1f; line-height: 1.65;">' +
        '<p style="font-family: sans-serif; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #737373;">' +
        escapeHtml_(PUBLICATION_NAME) +
        ' — Reading Reminder</p>' +
        '<h2 style="margin: 8px 0 12px;">' +
        escapeHtml_(essayTitle) +
        '</h2>' +
        (note
          ? '<p style="font-family: sans-serif; font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: #737373; margin-bottom: 4px;">Your Personal Note</p>' +
            '<blockquote style="border-left: 2px dotted #b8860b; padding-left: 12px; color: #333; font-style: italic; margin: 0 0 18px;">' +
            escapeHtml_(note) +
            '</blockquote>'
          : '') +
        (essayUrl
          ? '<p style="margin: 20px 0;"><a href="' +
            escapeHtml_(essayUrl) +
            '">Open "' +
            escapeHtml_(essayTitle) +
            '"</a></p>'
          : '') +
        '<hr style="border: 0; border-top: 1px dotted #b8860b; margin: 22px 0;" />' +
        '<p style="font-family: sans-serif; font-size: 12px; color: #737373;">' +
        '<a href="' +
        escapeHtml_(snoozeUrl) +
        '">Snooze 7 days</a> · <a href="' +
        escapeHtml_(cancelUrl) +
        '">Cancel</a>' +
        '</p></div>';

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

      var subject = PUBLICATION_NAME + ': ' + cleanTitle;
      var plainBody =
        'New writing on ' +
        PUBLICATION_NAME +
        ':\n\n' +
        cleanTitle +
        '\n' +
        (cleanSummary ? cleanSummary + '\n\n' : '\n') +
        (safeUrl ? 'Read online: ' + safeUrl + '\n\n' : '') +
        'Unsubscribe: ' +
        unsubUrl;

      var htmlBody =
        '<div style="font-family: Georgia, serif; max-width: 560px; margin: 0 auto; color: #1f1f1f; line-height: 1.65;">' +
        '<p style="font-family: sans-serif; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #737373;">' +
        escapeHtml_(PUBLICATION_NAME) +
        '</p>' +
        '<h2 style="margin: 8px 0 12px;">' +
        escapeHtml_(cleanTitle) +
        '</h2>' +
        (cleanSummary ? '<p style="color: #444;">' + escapeHtml_(cleanSummary) + '</p>' : '') +
        (safeUrl
          ? '<p style="margin: 20px 0;"><a href="' +
            escapeHtml_(safeUrl) +
            '">Read on ' +
            escapeHtml_(PUBLICATION_NAME) +
            '</a></p>'
          : '') +
        '<hr style="border: 0; border-top: 1px dotted #b8860b; margin: 22px 0;" />' +
        '<p style="font-family: sans-serif; font-size: 12px; color: #737373;"><a href="' +
        escapeHtml_(unsubUrl) +
        '">Unsubscribe</a></p></div>';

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
      reason: 'Too many requests right now. Please try again later.',
    };
  }

  var emailKey = hashEmailKey_(canonicalEmailForRateLimit_(email));
  var emailCount = Number(state.perEmail[emailKey] || 0);
  if (emailCount >= MAX_VERIFY_PER_EMAIL_PER_DAY) {
    return {
      allowed: false,
      reason: 'Daily confirmation limit reached for this email address. Please try again tomorrow.',
    };
  }

  return { allowed: true };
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

function htmlStatusPage_(heading, message) {
  var html =
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' +
    escapeHtml_(heading) +
    ' — ' +
    escapeHtml_(PUBLICATION_NAME) +
    '</title></head>' +
    '<body style="font-family: Georgia, serif; background: #ffffff; color: #1f1f1f; max-width: 600px; margin: 64px auto; padding: 24px; line-height: 1.65;">' +
    '<p style="font-family: sans-serif; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: #b8860b;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<h1 style="margin: 8px 0 14px; font-size: 28px;">' +
    escapeHtml_(heading) +
    '</h1>' +
    '<p style="font-size: 18px; color: #444;">' +
    escapeHtml_(message) +
    '</p>' +
    '<hr style="border: 0; border-top: 1px dotted #b8860b; margin: 28px 0;" />' +
    '<p style="font-family: sans-serif; font-size: 13px; color: #737373;">You may close this tab now.</p>' +
    '</body></html>';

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
    '<body style="font-family: Georgia, serif; background: #ffffff; color: #1f1f1f; max-width: 600px; margin: 64px auto; padding: 24px; line-height: 1.65;">' +
    '<p style="font-family: sans-serif; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: #b8860b;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<h1 style="margin: 8px 0 14px; font-size: 28px;">' +
    escapeHtml_(heading) +
    '</h1>' +
    '<p style="font-size: 18px; color: #444;">' +
    escapeHtml_(message) +
    '</p>' +
    '<p style="margin: 26px 0;">' +
    '<a href="' +
    escapeHtml_(confirmUrl) +
    '" target="_top" style="display: inline-block; background: #1a2b49; color: #ffffff; padding: 11px 22px; border-radius: 999px; text-decoration: none; font-family: sans-serif; font-size: 13px; font-weight: bold;">' +
    escapeHtml_(buttonLabel) +
    '</a></p>' +
    '<hr style="border: 0; border-top: 1px dotted #b8860b; margin: 28px 0;" />' +
    '<p style="font-family: sans-serif; font-size: 13px; color: #737373;">If you did not click this link yourself, simply close this tab.</p>' +
    '</body></html>';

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
